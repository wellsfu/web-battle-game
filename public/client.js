// 客戶端：只負責收集輸入、送給伺服器，並把伺服器送來的狀態畫出來。
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const board = document.getElementById('board');
const logEl = document.getElementById('log');

let ws = null, myId = null, world = null, walls = [], radius = 16, maxHp = 100;
let target = null;          // 伺服器最新狀態
let targetAt = 0;           // 收到最新狀態的時間
let bulletCfg = { radius: 5, maxBounces: 2 };
let pickupTypes = {}, pickupRadius = 12; // 道具說明（名稱、字、顏色、持續時間），由伺服器送來
let lastFrame = performance.now();
const shown = new Map();    // id -> 畫面上目前顯示的位置（做平滑插值）
const input = { up: false, down: false, left: false, right: false, fire: false, angle: 0 };
let mouse = null;            // 滑鼠在畫布上的位置（畫準星用）
const logs = [];
const fxList = [];           // 命中動畫：火花、飄字
const flashUntil = new Map(); // 被打中的玩家閃白到什麼時候
let hitMarkUntil = 0, shakeUntil = 0, hurtUntil = 0;

document.getElementById('join').addEventListener('submit', (e) => {
  e.preventDefault();
  if (ws) { ws.onclose = null; ws.close(); }
  const name = document.getElementById('name').value.trim();
  const room = document.getElementById('room').value.trim() || 'lobby';
  ws = new WebSocket(serverUrl());
  let joined = false;
  addLog('連線中…（雲端伺服器若在休眠，第一次約需 1 分鐘喚醒）');
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', name, room }));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.t === 'welcome') { joined = true; myId = msg.id; world = msg.world; walls = msg.walls; radius = msg.playerRadius; maxHp = msg.maxHp; if (msg.bullet) bulletCfg = msg.bullet; if (msg.pickupTypes) { pickupTypes = msg.pickupTypes; pickupRadius = msg.pickupRadius || 12; } addLog(`已加入房間「${msg.room}」`); }
    else if (msg.t === 'state') { target = msg; targetAt = performance.now(); onHits(msg.hits || [], msg.players); }
    else if (msg.t === 'event' || msg.t === 'error') addLog(msg.text);
  };
  ws.onclose = () => addLog(joined ? '連線中斷，請重新按「加入」' : '連不上伺服器，請稍後再按一次「加入」');
  canvas.focus();
});

// 伺服器網址：?server= 參數優先，其次 config.js，最後用網頁所在的主機
function serverUrl() {
  const fromQuery = new URLSearchParams(location.search).get('server');
  const isLocal = ['localhost', '127.0.0.1', ''].includes(location.hostname);
  let url = fromQuery || (!isLocal && window.GAME_CONFIG && window.GAME_CONFIG.serverUrl) || '';
  if (!url) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  url = url.replace(/^http/, 'ws').replace(/\/+$/, '');
  return /\/ws$/.test(url) ? url : url + '/ws';
}

function addLog(text) {
  logs.push({ text, at: performance.now() });
  if (logs.length > 5) logs.shift();
  drawLog();
}

// ---------- 輸入 ----------
const KEYS = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
function setKey(e, v) {
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  const k = KEYS[e.code];
  if (k) { input[k] = v; e.preventDefault(); sendInput(); }
}
addEventListener('keydown', (e) => setKey(e, true));
addEventListener('keyup', (e) => setKey(e, false));
addEventListener('blur', () => { Object.assign(input, { up: false, down: false, left: false, right: false, fire: false }); sendInput(); });
canvas.addEventListener('mousemove', (e) => {
  const me = target && target.players.find(p => p.id === myId);
  if (!me) return;
  const r = canvas.getBoundingClientRect();
  const mx = (e.clientX - r.left) * canvas.width / r.width;
  const my = (e.clientY - r.top) * canvas.height / r.height;
  mouse = { x: mx, y: my };
  input.angle = Math.atan2(my - me.y, mx - me.x);
});
canvas.addEventListener('mousedown', (e) => { if (e.button === 0) { input.fire = true; sendInput(); } });
addEventListener('mouseup', (e) => { if (e.button === 0) { input.fire = false; sendInput(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function sendInput() {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'input', ...input }));
}
setInterval(sendInput, 50); // 也定時送，讓瞄準角度持續更新
let lastSentAngle = 0, lastAngleSend = 0;
// 滑鼠方向一變就盡快送出（最多每 16 毫秒一次），伺服器的砲台方向才跟得上
function sendAngleIfChanged(now) {
  if (Math.abs(input.angle - lastSentAngle) > 0.005 && now - lastAngleSend >= 16) {
    lastSentAngle = input.angle; lastAngleSend = now; sendInput();
  }
}

// ---------- 繪圖 ----------
function draw() {
  requestAnimationFrame(draw);
  const now = performance.now();
  const frameDt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (now < shakeUntil) { // 自己被打中時畫面輕微晃動
    const k = (shakeUntil - now) / 220 * 5;
    ctx.translate((Math.random() - 0.5) * k * 2, (Math.random() - 0.5) * k * 2);
  }
  ctx.fillStyle = '#3a3f4d';
  for (const w of walls) ctx.fillRect(w.x, w.y, w.w, w.h);
  if (!target) {
    ctx.fillStyle = '#889'; ctx.font = '18px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('輸入名字和房間後按「加入」', canvas.width / 2, canvas.height / 2);
    return drawLog();
  }
  // 道具：彩色圓角方塊加一個字，輕微脈動
  const pulse = 1 + Math.sin(now / 200) * 0.08;
  for (const k of target.pickups || []) {
    const info = pickupTypes[k.type] || { label: '?', color: '#fff' };
    const r = pickupRadius * pulse;
    ctx.fillStyle = info.color; ctx.globalAlpha = 0.25;
    ctx.beginPath(); ctx.arc(k.x, k.y, r + 6, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    roundRect(k.x - r, k.y - r, r * 2, r * 2, 5); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#111'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(info.label, k.x, k.y + 1);
    ctx.textBaseline = 'alphabetic';
  }
  // 子彈：用伺服器給的位置和速度，算出「此刻」應該在哪（含反彈），每一幀都畫，不會一格一格跳
  const since = Math.min((now - targetAt) / 1000, 0.15);
  const colorOf = new Map(target.players.map(p => [p.id, p.color]));
  for (const b of target.bullets) {
    const p = { x: b.x, y: b.y, vx: b.vx || 0, vy: b.vy || 0, bounces: b.bounces || 0 };
    if (window.Physics && since > 0 && !Physics.stepBullet(p, since, world, walls, bulletCfg.radius, bulletCfg.maxBounces)) continue;
    ctx.fillStyle = colorOf.get(b.owner) || '#ffd34d'; // 子彈顏色跟射擊的玩家一樣
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
    if (b.pw) { // 強力子彈：外圍加黃色光暈
      ctx.save(); ctx.fillStyle = 'rgba(255,235,59,.45)';
      ctx.beginPath(); ctx.arc(p.x, p.y, bulletCfg.radius + 3, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, bulletCfg.radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  const follow = 1 - Math.exp(-frameDt * 18); // 不論螢幕更新率，跟上伺服器位置的速度都一樣

  const ids = new Set();
  for (const p of target.players) {
    ids.add(p.id);
    let s = shown.get(p.id);
    if (!s || !p.alive) { s = { x: p.x, y: p.y, a: p.angle }; shown.set(p.id, s); }
    s.x += (p.x - s.x) * follow; s.y += (p.y - s.y) * follow; // 平滑跟上伺服器位置
    s.a += Physics.angleDiff(s.a, p.angle) * follow;          // 砲台角度也平滑跟上
    if (!p.alive) continue;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(s.x, s.y, radius, 0, Math.PI * 2); ctx.fill();
    if (p.id === myId) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
    if ((flashUntil.get(p.id) || 0) > now) { // 被打中閃白
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.beginPath(); ctx.arc(s.x, s.y, radius, 0, Math.PI * 2); ctx.fill();
    }
    if (p.bot) { // NPC 用虛線外框區分
      ctx.setLineDash([4, 3]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, radius + 3, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    const a = p.id === myId && mouse ? input.angle : s.a; // 自己的砲管直接畫在滑鼠方向，不等伺服器
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + Math.cos(a) * (radius + 10), s.y + Math.sin(a) * (radius + 10)); ctx.stroke();
    ctx.fillStyle = '#300'; ctx.fillRect(s.x - 20, s.y - radius - 14, 40, 5);
    ctx.fillStyle = '#4caf50'; ctx.fillRect(s.x - 20, s.y - radius - 14, 40 * p.hp / maxHp, 5);
    ctx.fillStyle = '#ddd'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(p.bot ? `${p.name}（電腦）` : p.name, s.x, s.y + radius + 14);
    drawEffects(p, s);
  }
  for (const id of shown.keys()) if (!ids.has(id)) shown.delete(id);

  // 角色移動時滑鼠沒動也要更新瞄準方向
  const mine = shown.get(myId);
  if (mouse && mine) input.angle = Math.atan2(mouse.y - mine.y, mouse.x - mine.x);
  sendAngleIfChanged(now);

  drawHitFx(now);

  // 準星：顯示滑鼠瞄準的位置，砲台會慢慢轉過去
  if (mouse) {
    if (now < hitMarkUntil) { // 自己的子彈打中人：準星外圍出現 X
      ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        ctx.moveTo(mouse.x + sx * 9, mouse.y + sy * 9); ctx.lineTo(mouse.x + sx * 16, mouse.y + sy * 16);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 7, 0, Math.PI * 2);
    ctx.moveTo(mouse.x - 11, mouse.y); ctx.lineTo(mouse.x - 4, mouse.y);
    ctx.moveTo(mouse.x + 4, mouse.y); ctx.lineTo(mouse.x + 11, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 11); ctx.lineTo(mouse.x, mouse.y - 4);
    ctx.moveTo(mouse.x, mouse.y + 4); ctx.lineTo(mouse.x, mouse.y + 11);
    ctx.stroke();
  }

  const me = target.players.find(p => p.id === myId);
  if (me && me.alive) drawMyEffects(me);
  if (now < hurtUntil) { // 自己被打中：畫面邊緣閃紅
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.height * 0.35, canvas.width / 2, canvas.height / 2, canvas.width * 0.65);
    g.addColorStop(0, 'rgba(255,0,0,0)'); g.addColorStop(1, `rgba(255,0,0,${0.35 * (hurtUntil - now) / 300})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (me && !me.alive) {
    ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff'; ctx.font = '28px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('你被擊倒了，即將重生…', canvas.width / 2, canvas.height / 2);
  }
  board.innerHTML = '<b>總分</b>（射中 +5・打倒 +30）<br>' + [...target.players]
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .map(p => `<span style="color:${p.color}">●</span> ${escapeHtml(p.name)}${p.bot ? '（電腦）' : ''}：<b>${p.score || 0}</b> 分`).join('<br>');
  drawLog();
}

// 收到命中事件：產生火花和飄字
function onHits(hits, players) {
  const now = performance.now();
  const colorOf = new Map(players.map(p => [p.id, p.color]));
  for (const h of hits) {
    const color = colorOf.get(h.shooter) || '#ffd34d';
    const sparks = [];
    for (let i = 0; i < (h.kill ? 16 : 8); i++) {
      const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * (h.kill ? 180 : 110);
      sparks.push({ vx: Math.cos(a) * v, vy: Math.sin(a) * v });
    }
    fxList.push({ kind: 'spark', x: h.x, y: h.y, color: h.blocked ? '#9fa8ff' : color, sparks, at: now, life: h.kill ? 550 : 350 });
    const victim = shown.get(h.target) || { x: h.x, y: h.y };
    fxList.push({ kind: 'text', x: victim.x, y: victim.y - radius - 18, text: h.blocked ? '擋下' : `-${h.dmg}`, color: h.blocked ? '#9fa8ff' : (h.dmg > 20 ? '#ffeb3b' : '#ff5252'), size: h.dmg > 20 ? 20 : 16, at: now, life: 700 });
    if (!h.blocked) flashUntil.set(h.target, now + 120);
    if (h.shooter === myId) {
      hitMarkUntil = now + 180;
      if (h.score > 0) {
        const mine = shown.get(myId) || victim;
        fxList.push({ kind: 'text', x: mine.x, y: mine.y - radius - 30, text: h.kill ? `擊倒！+${h.score}` : `+${h.score}`, color: '#ffd740', size: h.kill ? 22 : 16, at: now, life: h.kill ? 1100 : 750 });
      }
    }
    if (h.target === myId && !h.blocked) { shakeUntil = now + 220; hurtUntil = now + 300; }
  }
  if (fxList.length > 200) fxList.splice(0, fxList.length - 200);
}

function drawHitFx(now) {
  for (let i = fxList.length - 1; i >= 0; i--) {
    const f = fxList[i], t = (now - f.at) / f.life;
    if (t >= 1) { fxList.splice(i, 1); continue; }
    const sec = (now - f.at) / 1000;
    ctx.globalAlpha = 1 - t;
    if (f.kind === 'spark') {
      ctx.fillStyle = f.color;
      for (const sp of f.sparks) {
        ctx.beginPath(); ctx.arc(f.x + sp.vx * sec, f.y + sp.vy * sec, 2.2 * (1 - t) + 0.6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; // 中心擴散的白圈
      ctx.beginPath(); ctx.arc(f.x, f.y, 4 + t * 14, 0, Math.PI * 2); ctx.stroke();
    } else {
      const scale = t < 0.15 ? 1 + (0.15 - t) * 3 : 1; // 剛出現時放大一下
      ctx.font = `bold ${Math.round(f.size * scale)}px sans-serif`; ctx.textAlign = 'center';
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.6)';
      const y = f.y - t * 30;
      ctx.strokeText(f.text, f.x, y); ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, y);
    }
  }
  ctx.globalAlpha = 1;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// 玩家身上的效果：護盾畫成泡泡，其他效果在名字下方用小方塊加剩餘秒數表示
function drawEffects(p, s) {
  const fx = Object.entries(p.fx || {});
  if (!fx.length) return;
  if (p.fx.shield) {
    ctx.strokeStyle = 'rgba(159,168,255,.9)'; ctx.fillStyle = 'rgba(159,168,255,.18)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(s.x, s.y, radius + 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  if (p.fx.speed) { // 加速：身後畫兩道速度線
    ctx.strokeStyle = 'rgba(0,188,212,.7)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(s.x, s.y, radius + 4, Math.PI * 0.6, Math.PI * 1.4); ctx.stroke();
  }
  const w = 30, gap = 3, total = fx.length * w + (fx.length - 1) * gap;
  let x = s.x - total / 2;
  const y = s.y + radius + 20;
  ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
  for (const [type, left] of fx) {
    const info = pickupTypes[type] || { label: '?', color: '#fff' };
    ctx.fillStyle = info.color; roundRect(x, y, w, 13, 3); ctx.fill();
    ctx.fillStyle = '#111'; ctx.fillText(`${info.label} ${Math.ceil(left)}s`, x + w / 2, y + 10);
    x += w + gap;
  }
}

// 左上角：自己身上的效果，附倒數進度條
function drawMyEffects(me) {
  let y = 14;
  for (const [type, left] of Object.entries(me.fx || {})) {
    const info = pickupTypes[type] || { name: type, color: '#fff', durMs: 1 };
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(10, y, 150, 20);
    ctx.fillStyle = info.color; ctx.fillRect(10, y, 150 * Math.min(1, left * 1000 / (info.durMs || 1)), 4);
    ctx.fillStyle = '#fff'; ctx.font = '12px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(`${info.name}　剩 ${left.toFixed(1)} 秒`, 16, y + 16);
    y += 24;
  }
}

function drawLog() {
  const now = performance.now();
  logEl.innerHTML = logs.filter(l => now - l.at < 6000).map(l => escapeHtml(l.text)).join('<br>');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

draw();

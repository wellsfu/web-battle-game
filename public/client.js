// 客戶端：只負責收集輸入、送給伺服器，並把伺服器送來的狀態畫出來。
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const board = document.getElementById('board');
const logEl = document.getElementById('log');

let ws = null, myId = null, world = null, walls = [], radius = 16, maxHp = 100;
let target = null;          // 伺服器最新狀態
let targetAt = 0;           // 收到最新狀態的時間
let bulletCfg = { radius: 5, maxBounces: 2 };
let lastFrame = performance.now();
const shown = new Map();    // id -> 畫面上目前顯示的位置（做平滑插值）
const input = { up: false, down: false, left: false, right: false, fire: false, angle: 0 };
let mouse = null;            // 滑鼠在畫布上的位置（畫準星用）
const logs = [];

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
    if (msg.t === 'welcome') { joined = true; myId = msg.id; world = msg.world; walls = msg.walls; radius = msg.playerRadius; maxHp = msg.maxHp; if (msg.bullet) bulletCfg = msg.bullet; addLog(`已加入房間「${msg.room}」`); }
    else if (msg.t === 'state') { target = msg; targetAt = performance.now(); }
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

// ---------- 繪圖 ----------
function draw() {
  requestAnimationFrame(draw);
  const now = performance.now();
  const frameDt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#3a3f4d';
  for (const w of walls) ctx.fillRect(w.x, w.y, w.w, w.h);
  if (!target) {
    ctx.fillStyle = '#889'; ctx.font = '18px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('輸入名字和房間後按「加入」', canvas.width / 2, canvas.height / 2);
    return drawLog();
  }
  // 子彈：用伺服器給的位置和速度，算出「此刻」應該在哪（含反彈），每一幀都畫，不會一格一格跳
  const since = Math.min((now - targetAt) / 1000, 0.15);
  const colorOf = new Map(target.players.map(p => [p.id, p.color]));
  for (const b of target.bullets) {
    const p = { x: b.x, y: b.y, vx: b.vx || 0, vy: b.vy || 0, bounces: b.bounces || 0 };
    if (window.Physics && since > 0 && !Physics.stepBullet(p, since, world, walls, bulletCfg.radius, bulletCfg.maxBounces)) continue;
    ctx.fillStyle = colorOf.get(b.owner) || '#ffd34d'; // 子彈顏色跟射擊的玩家一樣
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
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
    if (p.bot) { // NPC 用虛線外框區分
      ctx.setLineDash([4, 3]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, radius + 3, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    const a = s.a; // 砲台方向由伺服器決定（有轉動速度）
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + Math.cos(a) * (radius + 10), s.y + Math.sin(a) * (radius + 10)); ctx.stroke();
    ctx.fillStyle = '#300'; ctx.fillRect(s.x - 20, s.y - radius - 14, 40, 5);
    ctx.fillStyle = '#4caf50'; ctx.fillRect(s.x - 20, s.y - radius - 14, 40 * p.hp / maxHp, 5);
    ctx.fillStyle = '#ddd'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(p.bot ? `${p.name}（電腦）` : p.name, s.x, s.y + radius + 14);
  }
  for (const id of shown.keys()) if (!ids.has(id)) shown.delete(id);

  // 角色移動時滑鼠沒動也要更新瞄準方向
  const mine = shown.get(myId);
  if (mouse && mine) input.angle = Math.atan2(mouse.y - mine.y, mouse.x - mine.x);

  // 準星：顯示滑鼠瞄準的位置，砲台會慢慢轉過去
  if (mouse) {
    ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 7, 0, Math.PI * 2);
    ctx.moveTo(mouse.x - 11, mouse.y); ctx.lineTo(mouse.x - 4, mouse.y);
    ctx.moveTo(mouse.x + 4, mouse.y); ctx.lineTo(mouse.x + 11, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 11); ctx.lineTo(mouse.x, mouse.y - 4);
    ctx.moveTo(mouse.x, mouse.y + 4); ctx.lineTo(mouse.x, mouse.y + 11);
    ctx.stroke();
  }

  const me = target.players.find(p => p.id === myId);
  if (me && !me.alive) {
    ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff'; ctx.font = '28px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('你被擊倒了，即將重生…', canvas.width / 2, canvas.height / 2);
  }
  board.innerHTML = '<b>擊倒 / 倒下</b><br>' + [...target.players]
    .sort((a, b) => b.kills - a.kills)
    .map(p => `<span style="color:${p.color}">●</span> ${escapeHtml(p.name)}${p.bot ? '（電腦）' : ''}：${p.kills} / ${p.deaths}`).join('<br>');
  drawLog();
}

function drawLog() {
  const now = performance.now();
  logEl.innerHTML = logs.filter(l => now - l.at < 6000).map(l => escapeHtml(l.text)).join('<br>');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

draw();

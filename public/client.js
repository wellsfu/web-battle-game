// 客戶端：只負責收集輸入、送給伺服器，並把伺服器送來的狀態畫出來。
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const board = document.getElementById('board');
const logEl = document.getElementById('log');

let ws = null, myId = null, world = null, walls = [], radius = 16, maxHp = 100;
let playerR = 16;            // 玩家半徑（電腦另外由伺服器送來，比較胖）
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
let zoneDps = 10;
const beamList = [];         // 雷射光束（顯示 0.25 秒）
const boomList = [];         // 爆炸圈（飛彈、牆碎掉、牆重生）

// 移動手感：自己的坦克在本機先動（Predict），其他玩家在收到的位置之間等速內插
const pred = Predict.createPredictor();
let predSnapAt = 0;          // 上次拿來校正的伺服器狀態
let rtt = 100;               // 和伺服器來回一趟的時間（毫秒），每秒量一次
let moveSpeed = 286, speedMult = 1.6;
const posHist = new Map();   // 其他玩家：id -> 最近收到的位置 [{t, x, y}]
const INTERP_MS = 60;        // 其他玩家畫在 60 毫秒前的位置，前後都有資料可以內插
const seenBullets = new Set(); // 已經出過射擊聲的子彈
let soundPrimed = false;     // 剛加入時畫面上原本就有的子彈不出聲

// 音效：第一次點擊或按鍵後才能出聲；M 鍵或 🔊 按鈕切換靜音
const muteBtn = document.getElementById('mute');
function showMute() { if (muteBtn) muteBtn.textContent = window.Sfx && Sfx.isMuted() ? '🔇' : '🔊'; }
function toggleMute() { if (!window.Sfx) return; Sfx.setMuted(!Sfx.isMuted()); Sfx.unlock(); showMute(); }
if (muteBtn) muteBtn.addEventListener('click', toggleMute);
showMute();
['keydown', 'mousedown', 'touchstart'].forEach(ev => addEventListener(ev, () => window.Sfx && Sfx.unlock(), { capture: true }));
addEventListener('keydown', (e) => {
  if (e.code === 'KeyM' && !(document.activeElement && document.activeElement.tagName === 'INPUT')) toggleMute();
});

// 名字：記在瀏覽器裡，下次打開自動填上；第一次來就給一個隨機名字，可以自己改或按 🎲 換一個
const NAME_KEY = 'battle.name';
const nameInput = document.getElementById('name');
function loadName() { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } }
function saveName(n) { try { localStorage.setItem(NAME_KEY, n); } catch { /* 無痕模式等情況存不了，就不記 */ } }
const newName = () => (window.Names ? Names.randomName() : '玩家' + Math.floor(Math.random() * 1000));
nameInput.value = loadName() || newName();
const reroll = document.getElementById('reroll');
if (reroll) reroll.addEventListener('click', () => { nameInput.value = newName(); });

document.getElementById('join').addEventListener('submit', (e) => {
  e.preventDefault();
  if (ws) { ws.onclose = null; ws.close(); }
  if (!nameInput.value.trim()) nameInput.value = newName();
  const name = nameInput.value.trim().slice(0, 12);
  saveName(name);
  const room = document.getElementById('room').value.trim() || 'lobby';
  ws = new WebSocket(serverUrl());
  let joined = false;
  addLog('連線中…（雲端伺服器若在休眠，第一次約需 1 分鐘喚醒）');
  ws.onopen = () => { ws.send(JSON.stringify({ t: 'join', name, room })); ping(); };
  pred.x = null; posHist.clear(); seenBullets.clear(); soundPrimed = false;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.t === 'welcome') { joined = true; myId = msg.id; world = msg.world; walls = msg.walls; radius = msg.playerRadius; playerR = msg.playerRadius; maxHp = msg.maxHp; if (msg.bullet) bulletCfg = msg.bullet; if (msg.pickupTypes) { pickupTypes = msg.pickupTypes; pickupRadius = msg.pickupRadius || 12; } if (msg.zoneDps) zoneDps = msg.zoneDps; if (msg.moveSpeed) moveSpeed = msg.moveSpeed; if (msg.speedMult) speedMult = msg.speedMult; addLog(`已加入房間「${msg.room}」`); }
    else if (msg.t === 'state') { target = msg; targetAt = performance.now(); if (msg.walls) walls = msg.walls; rememberPositions(msg.players, targetAt); playShotSounds(msg); onHits(msg.hits || [], msg.players); onBlasts(msg.beams || [], msg.booms || []); }
    else if (msg.t === 'pong') { const sample = performance.now() - msg.ct; rtt = rtt * 0.7 + sample * 0.3; }
    else if (msg.t === 'event' || msg.t === 'error') addLog(msg.text);
  };
  ws.onclose = () => addLog(joined ? '連線中斷，請重新按「加入」' : '連不上伺服器，請稍後再按一次「加入」');
  canvas.focus();
});

// 量網路延遲：每秒送一次 ping
function ping() { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'ping', ct: performance.now() })); }
setInterval(ping, 1000);

// 記下其他玩家每次收到的位置，畫的時候在兩筆之間內插
function rememberPositions(players, at) {
  const ids = new Set();
  for (const p of players) {
    ids.add(p.id);
    let h = posHist.get(p.id);
    if (!h || !p.alive) { h = []; posHist.set(p.id, h); }
    h.push({ t: at, x: p.x, y: p.y });
    if (h.length > 30) h.shift();
  }
  for (const id of posHist.keys()) if (!ids.has(id)) posHist.delete(id);
}

// 新出現的子彈和雷射：播射擊聲。自己的最大聲，別人的依距離變小
function playShotSounds(msg) {
  const me = shown.get(myId) || (msg.players.find(p => p.id === myId)) || { x: 480, y: 300 };
  const volFor = (owner, x, y) => owner === myId ? 1 : Math.max(0.12, 0.45 * (1 - Math.hypot(x - me.x, y - me.y) / 1000));
  const ids = new Set();
  for (const b of msg.bullets) {
    ids.add(b.id);
    if (seenBullets.has(b.id)) continue;
    seenBullets.add(b.id);
    if (soundPrimed && window.Sfx) Sfx.fire(b.k || 'b', b.owner, volFor(b.owner, b.x, b.y));
  }
  for (const id of seenBullets) if (!ids.has(id)) seenBullets.delete(id);
  if (soundPrimed && window.Sfx) {
    for (const b of msg.beams || []) Sfx.fire('laser', b.owner, volFor(b.owner, b.x1, b.y1));
    for (const b of msg.booms || []) if (!b.wall || b.wall === 1) Sfx.boom(b.wall ? 'wall' : 'missile', volFor(null, b.x, b.y) * 1.6);
  }
  soundPrimed = true;
}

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
  const me = shown.get(myId) || (target && target.players.find(p => p.id === myId));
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
  drawWalls();
  if (!target) {
    ctx.fillStyle = '#889'; ctx.font = '18px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('確認名字和房間後按「加入」', canvas.width / 2, canvas.height / 2);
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
  drawZone(now);
  // 子彈：用伺服器給的位置和速度，算出「此刻」應該在哪（含反彈），每一幀都畫，不會一格一格跳
  const since = Math.min((now - targetAt) / 1000, 0.15);
  const colorOf = new Map(target.players.map(p => [p.id, p.color]));
  for (const b of target.bullets) {
    const p = { x: b.x, y: b.y, vx: b.vx || 0, vy: b.vy || 0, bounces: b.bounces || 0 };
    const br = b.r || bulletCfg.radius;
    if (window.Physics && since > 0 && !Physics.stepBullet(p, since, world, walls, br, b.mb ?? bulletCfg.maxBounces)) continue;
    if (b.k === 'm') { drawMissile(p, colorOf.get(b.owner)); continue; }
    if (b.k === 'f') { drawFlame(p, br, now, b.id); continue; }
    ctx.fillStyle = colorOf.get(b.owner) || '#ffd34d'; // 子彈顏色跟射擊的玩家一樣
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
    if (b.pw) { // 強力子彈：外圍加黃色光暈
      ctx.save(); ctx.fillStyle = 'rgba(255,235,59,.45)';
      ctx.beginPath(); ctx.arc(p.x, p.y, br + 3, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, br, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  const follow = 1 - Math.exp(-frameDt * 18); // 其他玩家的砲管角度平滑跟上（不論螢幕更新率）
  stepMyTank(now, frameDt);

  const ids = new Set();
  for (const p of target.players) {
    ids.add(p.id);
    let s = shown.get(p.id);
    if (!s || !p.alive) { s = { x: p.x, y: p.y, a: p.angle }; shown.set(p.id, s); }
    if (p.id === myId && pred.x !== null) { s.x = pred.x; s.y = pred.y; } // 自己：本機先算好的位置，按鍵立刻反應
    else { // 別人：畫 60 毫秒前的位置，在收到的兩筆之間等速內插，停下就停住
      const at = Predict.sampleAt(posHist.get(p.id) || [], now - INTERP_MS);
      if (at) { s.x = at.x; s.y = at.y; }
    }
    s.a += Physics.angleDiff(s.a, p.angle) * follow;          // 砲台角度平滑跟上
    if (!p.alive) continue;
    const radius = p.r || playerR; // 電腦比玩家胖 40%
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.color || '#888';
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

  drawBlasts(now);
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
  const round = target.round;
  if (round) drawRoundHud(round, me, now);
  if (now < hurtUntil) { // 自己被打中：畫面邊緣閃紅
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.height * 0.35, canvas.width / 2, canvas.height / 2, canvas.width * 0.65);
    g.addColorStop(0, 'rgba(255,0,0,0)'); g.addColorStop(1, `rgba(255,0,0,${0.35 * (hurtUntil - now) / 300})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (round && round.phase === 'results') drawResults(round);
  else if (me && !me.alive) {
    ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff'; ctx.font = '28px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('你被擊倒了，即將重生…', canvas.width / 2, canvas.height / 2);
  }
  board.innerHTML = (round ? `<b>第 ${round.n} 局</b>　` : '') + '<b>總分</b>（射中 +5・打倒 +30）<br>' + [...target.players]
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .map(p => `<span style="color:${p.color}">●</span> ${escapeHtml(p.name)}${p.bot ? '（電腦）' : ''}：<b>${p.score || 0}</b> 分`).join('<br>');
  drawLog();
}

// 自己的坦克：先跟最新的伺服器位置校正，再依照按鍵往前走這一幀
function stepMyTank(now, frameDt) {
  const me = target.players.find(p => p.id === myId);
  const frozen = target.round && target.round.phase === 'results'; // 結算時大家停住
  if (!me || !me.alive || frozen || !world) { pred.x = null; return; }
  if (pred.x === null) { Predict.reset(pred, me.x, me.y); predSnapAt = targetAt; }
  if (predSnapAt !== targetAt) {
    predSnapAt = targetAt;
    Predict.reconcile(pred, me.x, me.y, targetAt, rtt + 20, world, walls, radius);
  }
  const boosted = me.fx && me.fx.speed > (now - targetAt) / 1000; // 加速道具還有效
  Predict.step(pred, input, frameDt, moveSpeed * (boosted ? speedMult : 1), world, walls, radius, now);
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
    if (window.Sfx) { // 打中別人和被打中是不同的聲音
      if (h.shooter === myId && h.target !== myId) Sfx.hitDealt(h.kill);
      else if (h.target === myId) Sfx.hitTaken(h.kill, h.blocked);
    }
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
  const radius = p.r || playerR;
  const fx = Object.entries(p.fx || {});
  if (p.wp) fx.unshift([p.wp.type, p.wp.ammo, true]); // 手上的武器排第一個，數字是剩餘彈藥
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
  for (const [type, left, isWeapon] of fx) {
    const info = pickupTypes[type] || { label: '?', color: '#fff' };
    ctx.fillStyle = info.color; roundRect(x, y, w, 13, 3); ctx.fill();
    ctx.fillStyle = '#111'; ctx.fillText(isWeapon ? `${info.label}×${left}` : `${info.label} ${Math.ceil(left)}s`, x + w / 2, y + 10);
    x += w + gap;
  }
}

// 左上角：自己身上的效果，附倒數進度條
function drawMyEffects(me) {
  let y = 14;
  if (me.wp) { // 手上的武器和剩餘彈藥
    const info = pickupTypes[me.wp.type] || { name: me.wp.type, color: '#fff', ammo: 1 };
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(10, y, 150, 20);
    ctx.fillStyle = info.color; ctx.fillRect(10, y, 150 * Math.min(1, me.wp.ammo / (info.ammo || 1)), 4);
    ctx.fillStyle = '#fff'; ctx.font = '12px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(`武器：${info.name}　剩 ${me.wp.ammo} 發`, 16, y + 16);
    y += 24;
  }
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

// ---------- 牆、安全區、火焰、雷射、爆炸 ----------
function drawWalls() {
  for (const g of (target && target.broken) || []) { // 被打碎的牆：虛線框加重生倒數
    ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(200,160,120,.45)'; ctx.lineWidth = 1.5;
    ctx.strokeRect(g.x + 1, g.y + 1, g.w - 2, g.h - 2); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(230,200,170,.7)'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${g.left}s`, g.x + g.w / 2, g.y + g.h / 2); ctx.textBaseline = 'alphabetic';
  }
  for (const w of walls) {
    if (!w.b && !w.breakable) { ctx.fillStyle = '#3a3f4d'; ctx.fillRect(w.x, w.y, w.w, w.h); continue; }
    const max = w.max || w.maxHp || 1, k = Math.max(0, Math.min(1, w.hp / max));
    const crate = w.w === w.h; // 正方形的是木箱，長條的是磚牆
    ctx.fillStyle = crate ? '#8d6e4a' : '#7a5a4a';
    ctx.fillRect(w.x, w.y, w.w, w.h);
    ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = 2; ctx.strokeRect(w.x + 1, w.y + 1, w.w - 2, w.h - 2);
    ctx.beginPath();
    if (crate) { ctx.moveTo(w.x + 3, w.y + 3); ctx.lineTo(w.x + w.w - 3, w.y + w.h - 3); ctx.moveTo(w.x + w.w - 3, w.y + 3); ctx.lineTo(w.x + 3, w.y + w.h - 3); }
    else for (let x = w.x + 20; x < w.x + w.w; x += 20) { ctx.moveTo(x, w.y); ctx.lineTo(x, w.y + w.h); }
    ctx.stroke();
    if (k < 1) { // 受損：畫裂痕，越破越多
      ctx.strokeStyle = 'rgba(20,10,5,.8)'; ctx.lineWidth = 1.5; ctx.beginPath();
      const n = Math.ceil((1 - k) * 4);
      for (let i = 0; i < n; i++) {
        const sx = w.x + w.w * (0.2 + 0.6 * ((i * 37 + w.id * 13) % 10) / 10), sy = w.y + w.h * (0.15 + 0.7 * ((i * 53 + w.id * 7) % 10) / 10);
        ctx.moveTo(sx, sy); ctx.lineTo(sx + 7, sy + 5); ctx.lineTo(sx + 3, sy + 11);
      }
      ctx.stroke();
      ctx.fillStyle = '#300'; ctx.fillRect(w.x, w.y - 6, w.w, 3);
      ctx.fillStyle = '#ffb74d'; ctx.fillRect(w.x, w.y - 6, w.w * k, 3);
    }
  }
}

function drawZone(now) {
  const z = target.round && target.round.zone;
  if (!z || z.r > 1200) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, world.w, world.h); ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(120,20,160,.28)'; ctx.fill('evenodd'); // 安全區外：紫色毒圈
  ctx.strokeStyle = `rgba(206,147,216,${0.7 + Math.sin(now / 180) * 0.25})`; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2); ctx.stroke();
  if (z.r1 && z.r > z.r1 + 1) { // 最後會縮到的範圍：虛線
    ctx.setLineDash([6, 6]); ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r1, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.restore();
}

// 火焰：橘黃色的火團，外圈半透明，會閃爍
function drawFlame(p, r, now, id) {
  const flick = 1 + Math.sin(now / 40 + id) * 0.2;
  ctx.globalAlpha = 0.35; ctx.fillStyle = '#ff3d00';
  ctx.beginPath(); ctx.arc(p.x, p.y, r * 1.8 * flick, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 0.85; ctx.fillStyle = '#ff9100';
  ctx.beginPath(); ctx.arc(p.x, p.y, r * flick, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffea00';
  ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.45, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
}

function drawMissile(p, color) {
  const a = Math.atan2(p.vy, p.vx);
  ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a);
  ctx.fillStyle = 'rgba(255,160,60,.7)'; ctx.beginPath(); ctx.moveTo(-6, -2.5); ctx.lineTo(-14 - Math.random() * 5, 0); ctx.lineTo(-6, 2.5); ctx.fill(); // 尾焰
  ctx.fillStyle = color || '#b388ff'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-6, -4.5); ctx.lineTo(-6, 4.5); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function onBlasts(beams, booms) {
  const now = performance.now();
  for (const b of beams) beamList.push({ ...b, at: now });
  for (const b of booms) boomList.push({ ...b, at: now });
  if (beamList.length > 40) beamList.splice(0, beamList.length - 40);
  if (boomList.length > 40) boomList.splice(0, boomList.length - 40);
}

function drawBlasts(now) {
  for (let i = beamList.length - 1; i >= 0; i--) {
    const b = beamList[i], t = (now - b.at) / 250;
    if (t >= 1) { beamList.splice(i, 1); continue; }
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = b.color || '#ff1744'; ctx.lineWidth = 9 * (1 - t) + 2;
    ctx.beginPath(); ctx.moveTo(b.x1, b.y1); ctx.lineTo(b.x2, b.y2); ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(b.x1, b.y1); ctx.lineTo(b.x2, b.y2); ctx.stroke();
  }
  for (let i = boomList.length - 1; i >= 0; i--) {
    const b = boomList[i], t = (now - b.at) / 450;
    if (t >= 1) { boomList.splice(i, 1); continue; }
    ctx.globalAlpha = (1 - t) * 0.8;
    if (b.wall === 2) { // 牆重生：從外往內收的白框
      ctx.strokeStyle = '#ffe0b2'; ctx.lineWidth = 3;
      const s = b.r * (1.4 - t);
      ctx.strokeRect(b.x - s, b.y - s, s * 2, s * 2); continue;
    }
    ctx.fillStyle = b.wall ? '#a1887f' : '#ff9100';
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r * (0.4 + 0.6 * t), 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffe082'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r * (0.5 + 0.5 * t), 0, Math.PI * 2); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// 右上角：第幾局、剩餘時間、安全區狀態；在圈外時中間顯示警告
function drawRoundHud(round, me, now) {
  const mm = Math.floor(round.left / 60), ss = String(Math.floor(round.left % 60)).padStart(2, '0');
  const line1 = round.phase === 'results' ? `第 ${round.n} 局結算　${Math.ceil(round.left)} 秒後下一局` : `第 ${round.n} 局　剩 ${mm}:${ss}`;
  const line2 = round.phase === 'results' ? '' : round.shrinkIn > 0 ? `安全區 ${round.shrinkIn} 秒後開始縮小` : round.zone.r > round.zone.r1 + 1 ? '安全區縮小中' : '安全區已縮到最小';
  ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(canvas.width - 210, 10, 200, line2 ? 42 : 24);
  ctx.fillStyle = round.left < 10 && round.phase === 'play' ? '#ff8a80' : '#fff'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'right';
  ctx.fillText(line1, canvas.width - 18, 27);
  if (line2) { ctx.fillStyle = '#ce93d8'; ctx.font = '12px sans-serif'; ctx.fillText(line2, canvas.width - 18, 45); }
  if (round.phase === 'play' && me && me.alive && Math.hypot(me.x - round.zone.x, me.y - round.zone.y) > round.zone.r) {
    ctx.globalAlpha = 0.75 + Math.sin(now / 120) * 0.25;
    ctx.fillStyle = '#ea80fc'; ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(`你在安全區外！每秒 -${zoneDps} 血，快回圈內`, canvas.width / 2, 40);
    ctx.globalAlpha = 1;
  }
}

// 結算畫面：排名和 MVP
function drawResults(round) {
  const res = round.results || { rank: [] };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = 'rgba(0,0,0,.65)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.font = 'bold 30px sans-serif';
  ctx.fillText(`第 ${round.n} 局結束`, canvas.width / 2, 90);
  const mvp = res.rank.find(p => p.id === res.mvp);
  ctx.font = 'bold 22px sans-serif'; ctx.fillStyle = '#ffd740';
  ctx.fillText(mvp ? `★ MVP：${mvp.name}（${mvp.score} 分）` : '這局沒有人得分', canvas.width / 2, 130);
  ctx.font = '16px sans-serif';
  res.rank.slice(0, 8).forEach((p, i) => {
    const y = 180 + i * 30;
    ctx.fillStyle = p.id === myId ? 'rgba(255,255,255,.15)' : 'rgba(255,255,255,.05)';
    ctx.fillRect(canvas.width / 2 - 220, y - 20, 440, 26);
    ctx.fillStyle = p.color; ctx.textAlign = 'left';
    ctx.fillText(`${i + 1}. ● ${p.name}${p.bot ? '（電腦）' : ''}${p.id === myId ? '（你）' : ''}`, canvas.width / 2 - 205, y);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'right';
    ctx.fillText(`${p.score} 分　擊倒 ${p.kills}　倒下 ${p.deaths}`, canvas.width / 2 + 205, y);
  });
  ctx.textAlign = 'center'; ctx.fillStyle = '#bbb'; ctx.font = '14px sans-serif';
  ctx.fillText(`${Math.ceil(round.left)} 秒後自動開始下一局`, canvas.width / 2, canvas.height - 40);
}

draw();

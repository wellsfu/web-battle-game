// 即時多人對戰雛形：伺服器權威（server-authoritative）
// 客戶端只送「輸入」，所有移動、碰撞、傷害都在伺服器計算，再廣播狀態給同房間的玩家。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { circleHitsRect, stepBullet, rotateToward } = require('./public/physics.js');

const PORT = Number(process.env.PORT) || 3000;
// 允許連線的網頁來源，逗號分隔，例如 https://wellsfu.github.io
// 沒設定時不檢查（本機開發用）
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const TICK_RATE = 30;        // 每秒模擬次數
const SEND_RATE = 30;        // 每秒廣播狀態次數
const WORLD = { w: 960, h: 600 };
const PLAYER = { radius: 16, speed: 220, maxHp: 100, respawnMs: 3000, turnSpeed: Math.PI * 4 / 3 }; // 砲台每秒轉 240 度
const BULLET = { radius: 2.5, speed: 260, damage: 20, lifeMs: 4400, cooldownMs: 200, maxBounces: 2 };
const WALLS = [
  { x: 200, y: 140, w: 40, h: 180 },
  { x: 720, y: 280, w: 40, h: 180 },
  { x: 420, y: 80, w: 120, h: 30 },
  { x: 420, y: 490, w: 120, h: 30 },
  { x: 440, y: 270, w: 80, h: 60 },
];
// NPC：每個房間的電腦玩家數量（環境變數 NPC_PER_ROOM 可調，0 = 不要 NPC）
const NPC = {
  perRoom: process.env.NPC_PER_ROOM !== undefined ? Number(process.env.NPC_PER_ROOM) : 1,
  cooldownMs: 600,          // 射擊間隔比玩家慢（玩家 200 毫秒）
  aimError: 0.12,           // 瞄準誤差（弧度，約 ±7 度）
  range: 650,               // 目標在這個距離內才開火
  retargetMs: [3000, 6000], // 每隔 3–6 秒隨機換一個目標
  color: '#b0b0b0',
};
const MAX_HUMANS = 8;
const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45'];

// ---------- 靜態檔案 ----------
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- 遊戲邏輯 ----------
const rooms = new Map(); // roomName -> { players: Map, bullets: [], nextBulletId }
let nextPlayerId = 1;

function getRoom(name) {
  if (!rooms.has(name)) rooms.set(name, { name, players: new Map(), bullets: [], nextBulletId: 1 });
  return rooms.get(name);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function freeSpawn(room) {
  for (let i = 0; i < 50; i++) {
    const x = 40 + Math.random() * (WORLD.w - 80);
    const y = 40 + Math.random() * (WORLD.h - 80);
    if (WALLS.some(w => circleHitsRect(x, y, PLAYER.radius + 4, w))) continue;
    let near = false;
    for (const p of room.players.values()) if (p.alive && Math.hypot(p.x - x, p.y - y) < 120) near = true;
    if (!near) return { x, y };
  }
  return { x: 60, y: 60 };
}

function spawn(room, p) {
  Object.assign(p, freeSpawn(room), { hp: PLAYER.maxHp, alive: true, respawnAt: 0 });
}

function movePlayer(p, dt) {
  let dx = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
  let dy = (p.input.down ? 1 : 0) - (p.input.up ? 1 : 0);
  if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
  // 分軸移動，撞牆時只擋住該軸，可以貼牆滑動
  const nx = clamp(p.x + dx * PLAYER.speed * dt, PLAYER.radius, WORLD.w - PLAYER.radius);
  if (!WALLS.some(w => circleHitsRect(nx, p.y, PLAYER.radius, w))) p.x = nx;
  const ny = clamp(p.y + dy * PLAYER.speed * dt, PLAYER.radius, WORLD.h - PLAYER.radius);
  if (!WALLS.some(w => circleHitsRect(p.x, ny, PLAYER.radius, w))) p.y = ny;
}

const rand = (a, b) => a + Math.random() * (b - a);
const humansIn = (room) => [...room.players.values()].filter(p => !p.isBot);

// 有真人在房間時才放 NPC 進來
function ensureNpcs(room) {
  const bots = [...room.players.values()].filter(p => p.isBot);
  for (let i = bots.length; i < NPC.perRoom; i++) {
    const id = nextPlayerId++;
    const bot = {
      id, isBot: true, name: NPC.perRoom > 1 ? `NPC ${i + 1}` : 'NPC', color: NPC.color,
      input: { up: false, down: false, left: false, right: false, fire: false, angle: 0 },
      lastShot: 0, kills: 0, deaths: 0, turret: 0, cooldownMs: NPC.cooldownMs,
      ai: { targetId: null, retargetAt: 0, moveAt: 0, aimErr: 0 },
    };
    spawn(room, bot);
    room.players.set(id, bot);
    broadcast(room, { t: 'event', text: `${bot.name} 加入了房間` });
  }
}

// NPC 的大腦：只改 input，移動、轉砲台、射擊都跟玩家走同一套規則
function thinkNpc(room, bot, now) {
  const ai = bot.ai, inp = bot.input;
  let target = room.players.get(ai.targetId);
  if (!target || !target.alive || target.id === bot.id || now >= ai.retargetAt) {
    const choices = [...room.players.values()].filter(p => p.alive && p.id !== bot.id);
    target = choices.length ? choices[Math.floor(Math.random() * choices.length)] : null;
    ai.targetId = target ? target.id : null;
    ai.retargetAt = now + rand(...NPC.retargetMs);
  }
  if (now >= ai.moveAt) { // 每 0.6–1.5 秒換一個走動方向，有時候停下來
    const dirs = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
    const [dx, dy] = dirs[Math.floor(Math.random() * dirs.length)];
    inp.right = dx > 0; inp.left = dx < 0; inp.down = dy > 0; inp.up = dy < 0;
    ai.aimErr = rand(-NPC.aimError, NPC.aimError);
    ai.moveAt = now + rand(600, 1500);
  }
  if (!target) { inp.fire = false; return; }
  inp.angle = Math.atan2(target.y - bot.y, target.x - bot.x) + ai.aimErr;
  const aligned = Math.abs(Math.atan2(Math.sin(inp.angle - bot.turret), Math.cos(inp.angle - bot.turret))) < 0.2;
  inp.fire = aligned && Math.hypot(target.x - bot.x, target.y - bot.y) < NPC.range;
}

function tick(room, now, dt) {
  for (const p of room.players.values()) if (p.isBot && p.alive) thinkNpc(room, p, now);
  for (const p of room.players.values()) {
    if (!p.alive) { if (now >= p.respawnAt) spawn(room, p); continue; }
    movePlayer(p, dt);
    // 砲台以固定速度轉向滑鼠方向，不會瞬間對準
    p.turret = rotateToward(p.turret, p.input.angle, PLAYER.turnSpeed * dt);
    if (p.input.fire && now - p.lastShot >= (p.cooldownMs || BULLET.cooldownMs)) {
      p.lastShot = now;
      const a = p.turret; // 子彈沿著砲台目前的方向射出
      room.bullets.push({
        id: room.nextBulletId++, owner: p.id,
        x: p.x + Math.cos(a) * (PLAYER.radius + 6), y: p.y + Math.sin(a) * (PLAYER.radius + 6),
        vx: Math.cos(a) * BULLET.speed, vy: Math.sin(a) * BULLET.speed, dieAt: now + BULLET.lifeMs, bounces: 0,
      });
    }
  }
  room.bullets = room.bullets.filter(b => {
    if (now >= b.dieAt) return false;
    if (!stepBullet(b, dt, WORLD, WALLS, BULLET.radius, BULLET.maxBounces)) return false; // 反彈超過次數就消失
    for (const p of room.players.values()) {
      if (!p.alive || p.id === b.owner) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER.radius + BULLET.radius) {
        p.hp -= BULLET.damage;
        if (p.hp <= 0) {
          p.hp = 0; p.alive = false; p.deaths++; p.respawnAt = now + PLAYER.respawnMs;
          const killer = room.players.get(b.owner);
          if (killer) killer.kills++;
          broadcast(room, { t: 'event', text: `${killer ? killer.name : '某人'} 擊倒了 ${p.name}` });
        }
        return false;
      }
    }
    return true;
  });
}

function snapshot(room) {
  return {
    t: 'state',
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, bot: !!p.isBot, x: Math.round(p.x), y: Math.round(p.y),
      angle: +p.turret.toFixed(3), hp: p.hp, alive: p.alive, kills: p.kills, deaths: p.deaths,
    })),
    // 附上速度和反彈次數，讓瀏覽器能在兩次更新之間自己補算位置
    bullets: room.bullets.map(b => ({
      id: b.id, owner: b.owner, x: +b.x.toFixed(1), y: +b.y.toFixed(1), vx: Math.round(b.vx), vy: Math.round(b.vy), bounces: b.bounces,
    })),
  };
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const p of room.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(data);
}

// ---------- 連線 ----------
function originAllowed(origin) {
  if (ALLOWED_ORIGINS.length === 0) return true;
  return ALLOWED_ORIGINS.includes(String(origin || '').replace(/\/+$/, ''));
}
const wss = new WebSocketServer({
  server, path: '/ws',
  verifyClient: ({ origin }, done) => {
    if (originAllowed(origin)) return done(true);
    console.log(`拒絕來源：${origin}`);
    done(false, 403, 'Origin not allowed');
  },
});
// 定時 ping，讓雲端主機的代理不會把閒置連線切斷，也順便清掉斷線的玩家
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 25000);
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  let player = null, room = null;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'join' && !player) {
      room = getRoom(String(msg.room || 'lobby').slice(0, 24));
      if (humansIn(room).length >= MAX_HUMANS) return ws.send(JSON.stringify({ t: 'error', text: `房間已滿（最多 ${MAX_HUMANS} 人）` }));
      const id = nextPlayerId++;
      player = {
        id, ws, name: String(msg.name || `玩家${id}`).slice(0, 12), color: COLORS[(id - 1) % COLORS.length],
        input: { up: false, down: false, left: false, right: false, fire: false, angle: 0 },
        lastShot: 0, kills: 0, deaths: 0, turret: 0,
      };
      spawn(room, player);
      room.players.set(id, player);
      ws.send(JSON.stringify({ t: 'welcome', id, room: room.name, world: WORLD, walls: WALLS, playerRadius: PLAYER.radius, maxHp: PLAYER.maxHp, bullet: { radius: BULLET.radius, maxBounces: BULLET.maxBounces } }));
      broadcast(room, { t: 'event', text: `${player.name} 加入了房間` });
      ensureNpcs(room);
    } else if (msg.t === 'input' && player) {
      const i = player.input;
      i.up = !!msg.up; i.down = !!msg.down; i.left = !!msg.left; i.right = !!msg.right; i.fire = !!msg.fire;
      if (Number.isFinite(msg.angle)) i.angle = msg.angle;
    }
  });
  ws.on('close', () => {
    if (!player) return;
    room.players.delete(player.id);
    broadcast(room, { t: 'event', text: `${player.name} 離開了房間` });
    if (humansIn(room).length === 0) rooms.delete(room.name); // 沒有真人就連同 NPC 一起關掉房間
  });
});

// ---------- 遊戲迴圈 ----------
let last = Date.now(), sendAcc = 0;
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  for (const room of rooms.values()) tick(room, now, dt);
  sendAcc += dt;
  if (sendAcc >= 1 / SEND_RATE - 0.005) {
    sendAcc = 0;
    for (const room of rooms.values()) broadcast(room, snapshot(room));
  }
}, 1000 / TICK_RATE);

server.listen(PORT, () => {
  console.log(`遊戲伺服器啟動：http://localhost:${PORT}`);
  console.log(ALLOWED_ORIGINS.length ? `只接受來源：${ALLOWED_ORIGINS.join(', ')}` : '未設定 ALLOWED_ORIGINS，接受所有來源（本機開發用）');
});

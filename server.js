// 即時多人對戰雛形：伺服器權威（server-authoritative）
// 客戶端只送「輸入」，所有移動、碰撞、傷害都在伺服器計算，再廣播狀態給同房間的玩家。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { circleHitsRect, stepBullet, rotateToward } = require('./public/physics.js');
const Pk = require('./pickups.js');
const { randomName } = require('./public/names.js');
const { WEAPONS, laserTargets, laserEnd, steerMissile } = require('./weapons.js');
const { makeWalls, damageWall, rectInCircle, RESPAWN_MS: WALL_RESPAWN_MS } = require('./walls.js');
const { ROUND, ZONE, newZone, zoneRadius, ranking } = require('./zone.js');

const PORT = Number(process.env.PORT) || 3000;
// 允許連線的網頁來源，逗號分隔，例如 https://wellsfu.github.io
// 沒設定時不檢查（本機開發用）
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const TICK_RATE = 30;        // 每秒模擬次數
const SEND_RATE = 30;        // 每秒廣播狀態次數
const WORLD = { w: 960, h: 600 };
const PLAYER = { radius: 16, speed: 286, maxHp: 100, respawnMs: 3000, turnSpeed: Math.PI * 4 / 3 }; // turnSpeed 只用在 NPC：每秒轉 240 度；玩家砲台直接對準滑鼠
const BULLET = { radius: 2.5, speed: 299, damage: 20, lifeMs: 7650, cooldownMs: 200, maxBounces: 2 };
// NPC：每個房間的電腦玩家數量（環境變數 NPC_PER_ROOM 可調，0 = 不要 NPC）
const NPC = {
  perRoom: process.env.NPC_PER_ROOM !== undefined ? Number(process.env.NPC_PER_ROOM) : 1,
  cooldownMs: 300,          // 射擊間隔（玩家 200 毫秒）
  aimError: 0.04,           // 瞄準誤差（弧度，約 ±2 度）
  range: 700,               // 目標在這個距離內、而且沒有牆擋住才開火
  retargetMs: [2000, 4000], // 每隔 2–4 秒重新挑目標（優先挑看得到、比較近的）
  keepDist: [180, 420],     // 太近會後退、太遠會靠近，中間就左右繞著走
  dodgeRange: 170,          // 這個距離內有子彈朝自己飛來就橫向閃開
  pickupRange: 320,         // 這個距離內有道具就去撿（滿血不撿補血）
  color: '#b0b0b0',
};
// 道具出現間隔；測試時可用環境變數 PICKUP_INTERVAL_MS 縮短
const PICKUP_INTERVAL = process.env.PICKUP_INTERVAL_MS ? [Number(process.env.PICKUP_INTERVAL_MS), Number(process.env.PICKUP_INTERVAL_MS)] : Pk.PICKUP.intervalMs;
const MAX_HUMANS = 8;
const SCORE = { hit: 5, kill: 30 }; // 射中扣到血 +5，打倒 +30（打倒那一發另外也算射中）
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

// ---------- 小工具 ----------
const rooms = new Map();
let nextPlayerId = 1;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (a, b) => a + Math.random() * (b - a);
const humansIn = (room) => [...room.players.values()].filter(p => !p.isBot);
const blocked = (room, x, y, r) => room.walls.some(w => circleHitsRect(x, y, r, w));

function getRoom(name) {
  if (!rooms.has(name)) {
    const room = {
      name, players: new Map(), bullets: [], nextBulletId: 1, pickups: [], nextPickupId: 1, nextPickupAt: 0,
      hits: [], beams: [], booms: [], mines: [], nextMineId: 1, scored: new Set(), nextShotId: 1,
      walls: makeWalls(), broken: [], walkable: null, round: null,
    };
    startRound(room, Date.now(), 1);
    rooms.set(name, room);
  }
  return rooms.get(name);
}

// ---------- 局制與縮圈 ----------
function startRound(room, now, n) {
  room.round = { n, phase: 'play', startAt: now, endAt: now + ROUND.ms, zone: newZone(WORLD), results: null, resultsUntil: 0 };
  room.walls = makeWalls(); room.broken = []; rebuildGrid(room); // 牆在每局開始復原
  room.bullets = []; room.mines = []; room.pickups = []; room.scored.clear();
  room.nextPickupAt = now + rand(...PICKUP_INTERVAL);
  for (const p of room.players.values()) {
    Object.assign(p, { score: 0, kills: 0, deaths: 0, weapon: null });
    spawn(room, p);
  }
  if (n > 1) broadcast(room, { t: 'event', text: `第 ${n} 局開始！` });
}

function endRound(room, now) {
  const r = room.round;
  const rank = ranking([...room.players.values()]).map(p => ({ id: p.id, name: p.name, color: p.color, bot: !!p.isBot, score: p.score, kills: p.kills, deaths: p.deaths }));
  r.phase = 'results';
  r.results = { rank, mvp: rank.length && rank[0].score > 0 ? rank[0].id : null }; // MVP：總分第一（同分比擊倒多、倒下少）
  r.resultsUntil = now + ROUND.resultsMs;
  room.bullets = []; room.mines = [];
  const mvp = rank.find(x => x.id === r.results.mvp);
  broadcast(room, { t: 'event', text: `第 ${r.n} 局結束${mvp ? `，MVP：${mvp.name}（${mvp.score} 分）` : ''}` });
}

function currentZone(room, now) {
  const r = room.round;
  const elapsed = r.phase === 'play' ? now - r.startAt : ROUND.ms;
  return { x: r.zone.x, y: r.zone.y, r: zoneRadius(r.zone, elapsed, ROUND.ms) };
}

// ---------- 出生 ----------
function freeSpawn(room) {
  const z = room.round ? currentZone(room, Date.now()) : null;
  for (let i = 0; i < 80; i++) {
    let x, y;
    if (z && z.r < 600) { // 安全區縮小後，只在圈內出生
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * Math.max(10, z.r - 30);
      x = clamp(z.x + Math.cos(a) * d, 40, WORLD.w - 40); y = clamp(z.y + Math.sin(a) * d, 40, WORLD.h - 40);
    } else {
      x = 40 + Math.random() * (WORLD.w - 80); y = 40 + Math.random() * (WORLD.h - 80);
    }
    if (blocked(room, x, y, PLAYER.radius + 4)) continue;
    let near = false;
    for (const p of room.players.values()) if (p.alive && Math.hypot(p.x - x, p.y - y) < 120) near = true;
    if (!near || i > 60) return { x, y };
  }
  return { x: z ? z.x : 60, y: z ? z.y : 60 };
}

function spawn(room, p) {
  Object.assign(p, freeSpawn(room), { hp: PLAYER.maxHp, alive: true, respawnAt: 0, effects: {}, weapon: null, vx: 0, vy: 0, zoneAcc: 0 });
}

function movePlayer(room, p, dt, now) {
  const speed = Pk.moveSpeed(p, now, PLAYER.speed), ox = p.x, oy = p.y;
  let dx = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
  let dy = (p.input.down ? 1 : 0) - (p.input.up ? 1 : 0);
  if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
  // 分軸移動，撞牆時只擋住該軸，可以貼牆滑動
  const nx = clamp(p.x + dx * speed * dt, PLAYER.radius, WORLD.w - PLAYER.radius);
  if (!blocked(room, nx, p.y, PLAYER.radius)) p.x = nx;
  const ny = clamp(p.y + dy * speed * dt, PLAYER.radius, WORLD.h - PLAYER.radius);
  if (!blocked(room, p.x, ny, PLAYER.radius)) p.y = ny;
  p.vx = dt > 0 ? (p.x - ox) / dt : 0; p.vy = dt > 0 ? (p.y - oy) / dt : 0; // 實際速度，NPC 用來預判
}

// 兩點之間有沒有牆擋住（子彈直線飛得過去嗎）
function lineClear(room, x1, y1, x2, y2) {
  const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (blocked(room, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, BULLET.radius)) return false;
  }
  return true;
}

// ---------- 尋路格子（牆被打碎時重算） ----------
const CELL = 20, GW = Math.ceil(WORLD.w / CELL), GH = Math.ceil(WORLD.h / CELL);
function rebuildGrid(room) {
  const walkable = [];
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    const x = gx * CELL + CELL / 2, y = gy * CELL + CELL / 2;
    walkable[gy * GW + gx] = x >= PLAYER.radius && y >= PLAYER.radius && x <= WORLD.w - PLAYER.radius && y <= WORLD.h - PLAYER.radius &&
      !blocked(room, x, y, PLAYER.radius + 2);
  }
  room.walkable = walkable;
}
const cellOf = (x, y) => clamp(Math.floor(y / CELL), 0, GH - 1) * GW + clamp(Math.floor(x / CELL), 0, GW - 1);
// 從 (x1,y1) 到 (x2,y2) 的下一個路點（廣度優先搜尋，找不到就回傳目標本身）
function nextWaypoint(room, x1, y1, x2, y2) {
  const walkable = room.walkable;
  const start = cellOf(x1, y1), goal = cellOf(x2, y2);
  const prev = new Int32Array(GW * GH).fill(-1);
  prev[start] = start;
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi];
    if (c === goal) break;
    const cx = c % GW, cy = (c / GW) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
      const n = ny * GW + nx;
      if (prev[n] !== -1 || (!walkable[n] && n !== goal)) continue;
      if (dx && dy && (!walkable[cy * GW + nx] || !walkable[ny * GW + cx])) continue; // 不斜切牆角
      prev[n] = c; queue.push(n);
    }
  }
  if (prev[goal] === -1) return { x: x2, y: y2 };
  const pathCells = [];
  for (let c = goal; c !== start; c = prev[c]) pathCells.push(c);
  pathCells.reverse();
  const c = pathCells[Math.min(1, pathCells.length - 1)] ?? goal; // 走向第二個格子，轉彎比較順
  return { x: (c % GW) * CELL + CELL / 2, y: ((c / GW) | 0) * CELL + CELL / 2 };
}

// ---------- 牆 ----------
function hitWall(room, wall, dmg) {
  if (!wall || !wall.breakable || wall.hp <= 0) return;
  if (damageWall(wall, dmg)) {
    room.walls = room.walls.filter(w => w !== wall);
    room.broken.push({ wall, respawnAt: Date.now() + WALL_RESPAWN_MS }); // 15 秒後在原地重生
    rebuildGrid(room);
    room.booms.push({ x: Math.round(wall.x + wall.w / 2), y: Math.round(wall.y + wall.h / 2), r: Math.round(Math.max(wall.w, wall.h) * 0.7), wall: 1 });
  }
}

// 被打碎的牆時間到就重生（血量回滿）。時間到時原地有玩家（或地雷），這次就不生，
// 再等 15 秒重新檢查一次；重生時位置上的子彈直接消失
function updateBrokenWalls(room, now) {
  let changed = false;
  room.broken = room.broken.filter((entry) => {
    const wall = entry.wall;
    if (now < entry.respawnAt) return true;
    const pad = 2;
    const occupied = [...room.players.values()].some(p => p.alive && circleHitsRect(p.x, p.y, PLAYER.radius + pad, wall)) ||
      room.mines.some(m => circleHitsRect(m.x, m.y, 8, wall));
    if (occupied) { entry.respawnAt = now + WALL_RESPAWN_MS; return true; }
    wall.hp = wall.maxHp;
    room.walls.push(wall);
    room.bullets = room.bullets.filter(b => !circleHitsRect(b.x, b.y, b.r, wall));
    room.booms.push({ x: Math.round(wall.x + wall.w / 2), y: Math.round(wall.y + wall.h / 2), r: Math.round(Math.max(wall.w, wall.h) * 0.7), wall: 2 });
    changed = true;
    return false;
  });
  if (changed) rebuildGrid(room);
}

// ---------- 傷害與計分 ----------
function killPlayer(room, p, now, killer, how) {
  p.hp = 0; p.alive = false; p.deaths++; p.respawnAt = now + PLAYER.respawnMs; p.weapon = null; // 倒下時武器會掉
  broadcast(room, { t: 'event', text: killer ? `${killer.name} ${how} ${p.name}` : `${p.name} ${how}` });
}

// shotKey：同一發散彈的好幾顆彈丸、同一顆地雷打中同一人，只算一次射中分數
function damagePlayer(room, victim, dmg, shooterId, x, y, now, shotKey) {
  if (!victim.alive) return;
  const dealt = Pk.takeDamage(victim, dmg, now); // 護盾期間不扣血
  const shooter = room.players.get(shooterId);
  let gained = 0, kill = false;
  const key = shotKey ? `${shotKey}:${victim.id}` : null;
  if (dealt > 0 && !(key && room.scored.has(key))) {
    gained += SCORE.hit;
    if (key) { room.scored.add(key); if (room.scored.size > 5000) room.scored.clear(); }
  }
  if (victim.hp <= 0) { kill = true; gained += SCORE.kill; if (shooter) shooter.kills++; killPlayer(room, victim, now, shooter, '擊倒了'); }
  if (shooter && shooter !== victim) shooter.score += gained; else gained = 0;
  // 命中事件：畫面用來播火花、扣血數字和得分飄字
  room.hits.push({ x: Math.round(x), y: Math.round(y), target: victim.id, shooter: shooterId, dmg: dealt, blocked: dealt === 0, kill, score: gained });
}

function explode(room, x, y, radius, dmg, ownerId, now, shotKey) {
  room.booms.push({ x: Math.round(x), y: Math.round(y), r: radius });
  for (const p of [...room.players.values()]) {
    if (!p.alive || p.id === ownerId) continue;
    if (Math.hypot(p.x - x, p.y - y) <= radius + PLAYER.radius) damagePlayer(room, p, dmg, ownerId, p.x, p.y, now, shotKey);
  }
  for (const w of [...room.walls]) if (rectInCircle(w, x, y, radius)) hitWall(room, w, dmg);
}

// ---------- 道具 ----------
function spawnPickup(room, now) {
  const z = currentZone(room, now);
  for (let i = 0; i < 40; i++) {
    const x = 40 + Math.random() * (WORLD.w - 80), y = 40 + Math.random() * (WORLD.h - 80);
    if (Math.hypot(x - z.x, y - z.y) > z.r - 20) continue; // 只放在安全區裡
    if (blocked(room, x, y, Pk.PICKUP.radius + 6)) continue;
    if ([...room.players.values()].some(p => p.alive && Math.hypot(p.x - x, p.y - y) < 80)) continue;
    if (room.pickups.some(k => Math.hypot(k.x - x, k.y - y) < 60)) continue;
    room.pickups.push({ id: room.nextPickupId++, type: Pk.randomType(), x, y, dieAt: now + Pk.PICKUP.lifeMs });
    return;
  }
}

function updatePickups(room, now) {
  room.pickups = room.pickups.filter(k => now < k.dieAt);
  if (now >= room.nextPickupAt) {
    if (room.pickups.length < Pk.PICKUP.maxOnMap) spawnPickup(room, now);
    room.nextPickupAt = now + rand(...PICKUP_INTERVAL);
  }
  room.pickups = room.pickups.filter(k => {
    for (const p of room.players.values()) {
      if (!p.alive || Math.hypot(p.x - k.x, p.y - k.y) > PLAYER.radius + Pk.PICKUP.radius) continue;
      Pk.applyPickup(p, k.type, now, PLAYER.maxHp);
      broadcast(room, { t: 'event', text: `${p.name} 撿到了「${Pk.TYPES[k.type].name}」` });
      return false;
    }
    return true;
  });
}

// ---------- 射擊 ----------
function fire(room, p, now) {
  const w = p.weapon ? WEAPONS[p.weapon.type] : null;
  const base = w ? w.cooldownMs : (p.cooldownMs || BULLET.cooldownMs);
  if (now - p.lastShot < Pk.fireCooldown(p, now, base)) return; // 三倍射速對所有武器都有效
  p.lastShot = now;
  const a = p.turret; // 沿著砲管目前的方向射出
  const mx = p.x + Math.cos(a) * (PLAYER.radius + 6), my = p.y + Math.sin(a) * (PLAYER.radius + 6);
  const shot = room.nextShotId++;
  const addBullet = (o) => room.bullets.push({ id: room.nextBulletId++, owner: p.id, shot, bounces: 0, x: mx, y: my, ...o });
  if (!w) {
    const dmg = Pk.bulletDamage(p, now, BULLET.damage);
    for (const ang of Pk.shotAngles(p, now, a)) { // 三向散射只對原本的槍有效
      addBullet({ kind: 'b', r: BULLET.radius, maxBounces: BULLET.maxBounces, dmg, power: dmg > BULLET.damage,
        vx: Math.cos(ang) * BULLET.speed, vy: Math.sin(ang) * BULLET.speed, dieAt: now + BULLET.lifeMs });
    }
    return;
  }
  const dmg = Pk.bulletDamage(p, now, w.dmg); // 強力子彈對所有武器都有效
  if (p.weapon.type === 'shotgun') {
    for (let i = 0; i < w.pellets; i++) {
      const ang = a - w.spread / 2 + w.spread * (i / (w.pellets - 1)) + rand(-0.03, 0.03);
      addBullet({ kind: 'p', r: w.r, maxBounces: 0, dmg, power: dmg > w.dmg, vx: Math.cos(ang) * w.speed, vy: Math.sin(ang) * w.speed, dieAt: now + w.lifeMs });
    }
  } else if (p.weapon.type === 'missile') {
    addBullet({ kind: 'm', r: w.r, maxBounces: 0, dmg, power: dmg > w.dmg, vx: Math.cos(a) * w.speed, vy: Math.sin(a) * w.speed, dieAt: now + w.lifeMs });
  } else if (p.weapon.type === 'laser') {
    const end = laserEnd(mx, my, a, w.length, WORLD);
    const len = Math.hypot(end.x - mx, end.y - my);
    room.beams.push({ x1: Math.round(mx), y1: Math.round(my), x2: Math.round(end.x), y2: Math.round(end.y), color: p.color, owner: p.id });
    for (const t of laserTargets(mx, my, a, len, [...room.players.values()], p.id, PLAYER.radius + w.width / 2)) {
      damagePlayer(room, t, dmg, p.id, t.x, t.y, now);
    }
  } else if (p.weapon.type === 'mine') {
    room.mines.push({ id: room.nextMineId++, owner: p.id, x: p.x, y: p.y, dmg, armAt: now + w.armMs, dieAt: now + w.lifeMs });
  }
  if (--p.weapon.ammo <= 0) p.weapon = null; // 彈藥用完換回原本的槍
}

function updateBullets(room, now, dt) {
  room.bullets = room.bullets.filter(b => {
    if (now >= b.dieAt) return false;
    if (b.kind === 'm') { // 追蹤飛彈：轉向最近的敵人
      let best = null, bd = Infinity;
      for (const p of room.players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        const d = Math.hypot(p.x - b.x, p.y - b.y);
        if (d < bd) { bd = d; best = p; }
      }
      steerMissile(b, best, dt, WEAPONS.missile.turnRate);
    }
    // 反彈超過次數就消失；撞到可破壞的牆會讓牆扣血
    if (!stepBullet(b, dt, WORLD, room.walls, b.r, b.maxBounces, (w) => hitWall(room, w, b.dmg))) {
      if (b.kind === 'm') room.booms.push({ x: Math.round(b.x), y: Math.round(b.y), r: 22 });
      return false;
    }
    for (const p of room.players.values()) {
      if (!p.alive || p.id === b.owner) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER.radius + b.r) {
        damagePlayer(room, p, b.dmg, b.owner, b.x, b.y, now, b.kind === 'p' ? `s${b.shot}` : null);
        if (b.kind === 'm') room.booms.push({ x: Math.round(b.x), y: Math.round(b.y), r: 22 });
        return false;
      }
    }
    return true;
  });
}

function updateMines(room, now) {
  const w = WEAPONS.mine;
  room.mines = room.mines.filter(m => {
    if (now >= m.dieAt || !room.players.has(m.owner)) return false;
    if (now < m.armAt) return true;
    for (const p of room.players.values()) {
      if (!p.alive || p.id === m.owner) continue;
      if (Math.hypot(p.x - m.x, p.y - m.y) <= w.trigger + PLAYER.radius) { explode(room, m.x, m.y, w.blast, m.dmg, m.owner, now, `m${m.id}`); return false; }
    }
    return true;
  });
}

// ---------- NPC ----------
// 有真人在房間時才放 NPC 進來
function ensureNpcs(room) {
  const bots = [...room.players.values()].filter(p => p.isBot);
  for (let i = bots.length; i < NPC.perRoom; i++) {
    const id = nextPlayerId++;
    const bot = {
      id, isBot: true, name: NPC.perRoom > 1 ? `NPC ${i + 1}` : 'NPC', color: NPC.color,
      input: { up: false, down: false, left: false, right: false, fire: false, angle: 0 },
      lastShot: 0, kills: 0, deaths: 0, score: 0, turret: 0, cooldownMs: NPC.cooldownMs,
      ai: { targetId: null, retargetAt: 0, moveAt: 0, strafe: 1, aimErr: 0, errAt: 0, escapeUntil: 0, stuckCheckAt: 0, lastX: 0, lastY: 0 },
    };
    spawn(room, bot);
    room.players.set(id, bot);
    broadcast(room, { t: 'event', text: `${bot.name} 加入了房間` });
  }
}

// NPC 的大腦：只改 input，移動、射擊、撿道具都跟玩家走同一套規則
function steer(inp, mx, my) {
  const len = Math.hypot(mx, my);
  const ux = len ? mx / len : 0, uy = len ? my / len : 0;
  inp.right = ux > 0.35; inp.left = ux < -0.35; inp.down = uy > 0.35; inp.up = uy < -0.35;
}

function thinkNpc(room, bot, now) {
  const ai = bot.ai, inp = bot.input;
  let target = room.players.get(ai.targetId);
  if (!target || !target.alive || target.id === bot.id || now >= ai.retargetAt) {
    // 優先挑看得到的，再挑近的
    const choices = [...room.players.values()].filter(p => p.alive && p.id !== bot.id)
      .map(p => ({ p, d: Math.hypot(p.x - bot.x, p.y - bot.y), seen: lineClear(room, bot.x, bot.y, p.x, p.y) }))
      .sort((a, b) => (a.seen === b.seen ? a.d - b.d : a.seen ? -1 : 1));
    target = choices.length ? choices[0].p : null;
    ai.targetId = target ? target.id : null;
    ai.retargetAt = now + rand(...NPC.retargetMs);
  }
  const dx = target ? target.x - bot.x : 0, dy = target ? target.y - bot.y : 0;
  const dist = Math.hypot(dx, dy);
  const visible = target ? lineClear(room, bot.x, bot.y, target.x, target.y) : false;
  const z = currentZone(room, now);

  // 1. 閃子彈：有別人的子彈朝自己飛來、會打中，就往側邊閃
  let mx = 0, my = 0, threat = null, best = Infinity;
  for (const b of room.bullets) {
    if (b.owner === bot.id) continue;
    const rx = bot.x - b.x, ry = bot.y - b.y, d = Math.hypot(rx, ry);
    if (d > NPC.dodgeRange) continue;
    const sp = Math.hypot(b.vx, b.vy) || 1;
    if ((rx * b.vx + ry * b.vy) / sp <= 0) continue;                    // 已經飛走了
    if (Math.abs(rx * b.vy - ry * b.vx) / sp > PLAYER.radius + 10) continue; // 不會打中
    if (d < best) { best = d; threat = { b, rx, ry, sp }; }
  }
  if (threat) {
    let px = -threat.b.vy / threat.sp, py = threat.b.vx / threat.sp;
    if (px * threat.rx + py * threat.ry < 0) { px = -px; py = -py; } // 往離子彈路線遠的那一邊閃
    mx = px; my = py;
  } else if (Math.hypot(bot.x - z.x, bot.y - z.y) > z.r - 40) {
    // 2. 快出安全區了：往圈中心走
    const wp = nextWaypoint(room, bot.x, bot.y, z.x, z.y);
    mx = wp.x - bot.x; my = wp.y - bot.y;
  } else {
    // 3. 撿附近的道具（只撿安全區裡的）
    let pk = null, pd = NPC.pickupRange;
    for (const k of room.pickups) {
      if (k.type === 'heal' && bot.hp >= PLAYER.maxHp) continue;
      if (Math.hypot(k.x - z.x, k.y - z.y) > z.r - 30) continue;
      const d = Math.hypot(k.x - bot.x, k.y - bot.y);
      if (d < pd) { pd = d; pk = k; }
    }
    if (pk) { const wp = nextWaypoint(room, bot.x, bot.y, pk.x, pk.y); mx = wp.x - bot.x; my = wp.y - bot.y; }
    else if (target) {
      // 4. 保持距離：看不到或太遠就靠近，太近就後退，其他時候左右繞著走
      if (!visible || dist > NPC.keepDist[1]) { // 沿著尋路格子繞過牆走過去
        const wp = nextWaypoint(room, bot.x, bot.y, target.x, target.y);
        mx = wp.x - bot.x; my = wp.y - bot.y;
      }
      else if (dist < NPC.keepDist[0]) { mx = -dx; my = -dy; }
      else {
        if (now >= ai.moveAt) { ai.strafe = Math.random() < 0.5 ? 1 : -1; ai.moveAt = now + rand(700, 1600); }
        mx = -dy * ai.strafe; my = dx * ai.strafe;
      }
    }
  }
  // 卡在牆邊走不動時，隨便換個方向走一下
  if (now < ai.escapeUntil) { mx = ai.ex; my = ai.ey; }
  else if (now >= ai.stuckCheckAt) {
    if ((mx || my) && Math.hypot(bot.x - ai.lastX, bot.y - ai.lastY) < 4) {
      const a = Math.random() * Math.PI * 2;
      ai.ex = Math.cos(a); ai.ey = Math.sin(a); ai.escapeUntil = now + 500; mx = ai.ex; my = ai.ey;
    }
    ai.lastX = bot.x; ai.lastY = bot.y; ai.stuckCheckAt = now + 400;
  }
  steer(inp, mx, my);

  if (!target) { inp.fire = false; return; }
  // 預判：瞄準目標「子彈飛到時」會在的位置
  let ax = target.x, ay = target.y;
  for (let i = 0; i < 2; i++) {
    const t = Math.hypot(ax - bot.x, ay - bot.y) / BULLET.speed;
    ax = target.x + (target.vx || 0) * t; ay = target.y + (target.vy || 0) * t;
  }
  if (now >= ai.errAt) { ai.aimErr = rand(-NPC.aimError, NPC.aimError); ai.errAt = now + rand(300, 800); }
  inp.angle = Math.atan2(ay - bot.y, ax - bot.x) + ai.aimErr;
  const aligned = Math.abs(Math.atan2(Math.sin(inp.angle - bot.turret), Math.cos(inp.angle - bot.turret))) < 0.12;
  const wtype = bot.weapon && bot.weapon.type;
  // 地雷只在目標很近時放；散彈槍只在近距離開；雷射可以隔牆打
  const inRange = wtype === 'mine' ? dist < 160 : wtype === 'shotgun' ? dist < 240 : dist < NPC.range;
  inp.fire = aligned && (visible || wtype === 'laser') && inRange;
}

// ---------- 每一幀 ----------
function tick(room, now, dt) {
  const r = room.round;
  if (r.phase === 'results') {
    if (now >= r.resultsUntil) startRound(room, now, r.n + 1);
    return; // 結算時大家停住
  }
  if (now >= r.endAt) { endRound(room, now); return; }

  for (const p of room.players.values()) if (p.isBot && p.alive) thinkNpc(room, p, now);
  const z = currentZone(room, now);
  for (const p of room.players.values()) {
    if (!p.alive) { if (now >= p.respawnAt) spawn(room, p); continue; }
    movePlayer(room, p, dt, now);
    // 玩家砲台直接對準滑鼠方向；NPC 維持每秒 240 度的轉速
    p.turret = p.isBot ? rotateToward(p.turret, p.input.angle, PLAYER.turnSpeed * dt) : p.input.angle;
    if (p.input.fire) fire(room, p, now);
    // 安全區外持續扣血（護盾擋不住）
    if (Math.hypot(p.x - z.x, p.y - z.y) > z.r) {
      p.zoneAcc += ZONE.dps * dt;
      const loss = Math.floor(p.zoneAcc);
      if (loss > 0) {
        p.zoneAcc -= loss; p.hp -= loss;
        if (p.hp <= 0) killPlayer(room, p, now, null, '被安全區外的毒圈吞噬了');
      }
    } else p.zoneAcc = 0;
  }
  updatePickups(room, now);
  updateBullets(room, now, dt);
  updateMines(room, now);
  updateBrokenWalls(room, now);
}

function snapshot(room) {
  const now = Date.now(), r = room.round, z = currentZone(room, now);
  return {
    t: 'state',
    round: {
      n: r.n, phase: r.phase,
      left: Math.max(0, Math.round(((r.phase === 'play' ? r.endAt : r.resultsUntil) - now) / 100) / 10), // 剩餘秒數
      shrinkIn: r.phase === 'play' ? Math.max(0, Math.round((r.startAt + ROUND.ms * ZONE.holdFrac - now) / 1000)) : 0,
      zone: { x: Math.round(z.x), y: Math.round(z.y), r: Math.round(z.r), r1: r.zone.r1 },
      results: r.phase === 'results' ? r.results : null,
    },
    walls: room.walls.map(w => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h, b: w.breakable ? 1 : 0, hp: w.hp, max: w.maxHp })),
    // 被打碎、等著重生的牆：位置和剩餘秒數
    broken: room.broken.map(({ wall, respawnAt }) => ({ id: wall.id, x: wall.x, y: wall.y, w: wall.w, h: wall.h, left: Math.max(0, Math.ceil((respawnAt - now) / 1000)) })),
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, bot: !!p.isBot, x: Math.round(p.x), y: Math.round(p.y),
      angle: +p.turret.toFixed(3), hp: p.hp, alive: p.alive, kills: p.kills, deaths: p.deaths, score: p.score,
      fx: p.alive ? Pk.effectsLeft(p, now) : {}, // 身上的道具效果和剩餘秒數
      wp: p.alive && p.weapon ? { type: p.weapon.type, ammo: p.weapon.ammo } : null, // 手上的武器和彈藥
    })),
    hits: room.hits.splice(0),   // 上次廣播之後發生的命中
    beams: room.beams.splice(0), // 雷射光束
    booms: room.booms.splice(0), // 爆炸（地雷、飛彈、牆碎掉）
    pickups: room.pickups.map(k => ({ id: k.id, type: k.type, x: Math.round(k.x), y: Math.round(k.y) })),
    mines: room.mines.map(m => ({ id: m.id, owner: m.owner, x: Math.round(m.x), y: Math.round(m.y), armed: now >= m.armAt ? 1 : 0 })),
    // 附上速度和反彈次數，讓瀏覽器能在兩次更新之間自己補算位置
    bullets: room.bullets.map(b => ({
      id: b.id, owner: b.owner, k: b.kind, r: b.r, mb: b.maxBounces, x: +b.x.toFixed(1), y: +b.y.toFixed(1), vx: Math.round(b.vx), vy: Math.round(b.vy), bounces: b.bounces, pw: b.power ? 1 : 0,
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
        // 沒填名字就給隨機名字；每位玩家有自己的顏色（子彈也用這個顏色）
        id, ws, name: (String(msg.name || '').trim() || randomName()).slice(0, 12), color: COLORS[(id - 1) % COLORS.length],
        input: { up: false, down: false, left: false, right: false, fire: false, angle: 0 },
        lastShot: 0, kills: 0, deaths: 0, score: 0, turret: 0, effects: {},
      };
      spawn(room, player);
      room.players.set(id, player);
      ws.send(JSON.stringify({
        t: 'welcome', id, room: room.name, world: WORLD, walls: room.walls, playerRadius: PLAYER.radius, maxHp: PLAYER.maxHp,
        bullet: { radius: BULLET.radius, maxBounces: BULLET.maxBounces }, pickupTypes: Pk.clientInfo(), pickupRadius: Pk.PICKUP.radius,
        roundMs: ROUND.ms, zoneDps: ZONE.dps, mineBlast: WEAPONS.mine.blast,
      }));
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

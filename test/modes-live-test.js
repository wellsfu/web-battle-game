// 新玩法連線測試：局制和縮圈、穿牆雷射、可破壞的牆
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ok = true;
const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };

function startServer(port, env) {
  return spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: port, NPC_PER_ROOM: '0', ...env } });
}
function client(port, name, room) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const c = { ws, id: null, state: null, states: [], events: [], beams: [], hits: [] };
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name, room })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') { c.id = m.id; resolve(c); }
      if (m.t === 'state') { c.state = m; c.states.push(m); if (c.states.length > 400) c.states.shift(); c.beams.push(...m.beams); c.hits.push(...m.hits); }
      if (m.t === 'event') c.events.push(m.text);
    });
    ws.on('error', reject);
  });
}
const send = (c, input) => c.ws.send(JSON.stringify({ t: 'input', up: false, down: false, left: false, right: false, fire: false, angle: 0, ...input }));
const me = (c) => c.state.players.find(p => p.id === c.id);
const segHitsRect = (x1, y1, x2, y2, w, pad) => {
  for (let i = 0; i <= 100; i++) {
    const x = x1 + (x2 - x1) * i / 100, y = y1 + (y2 - y1) * i / 100;
    if (x > w.x - pad && x < w.x + w.w + pad && y > w.y - pad && y < w.y + w.h + pad) return true;
  }
  return false;
};

async function roundsTest() {
  // 每局 6 秒、結算 1.5 秒：前 1.2 秒不縮，第 5.4 秒縮到最小
  const port = 3994, srv = startServer(port, { ROUND_MS: '6000', RESULTS_MS: '1500', PICKUP_INTERVAL_MS: '999999' });
  try {
    await sleep(500);
    const a = await client(port, 'Runner', 'round-room'), b = await client(port, 'Stay', 'round-room');
    await sleep(300);
    const anon = await client(port, '', 'round-room');
    await sleep(200);
    const anonName = anon.state.players.find(q => q.id === anon.id).name;
    check(/^[\u4e00-\u9fff]{4}\d{2}$/.test(anonName), `沒填名字的玩家拿到隨機名字（${anonName}）`);
    const cols = anon.state.players.map(q => q.color);
    check(cols.every(c => /^#[0-9a-f]{6}$/i.test(c)) && new Set(cols).size === cols.length, `每位玩家都有自己的顏色（${cols.join(', ')}）`);
    anon.ws.close(); await sleep(100);
    const r0 = a.state.round;
    check(r0 && r0.n === 1 && r0.phase === 'play' && r0.left > 4, `第 1 局進行中（剩 ${r0 && r0.left} 秒）`);
    // A 往離安全區中心最遠的角落跑
    const z = r0.zone;
    const goRight = z.x < 480, goDown = z.y < 300;
    // 卡在牆角走不動時，往別的方向繞幾步再繼續
    let lx = -1, ly = -1, stuck = 0, detour = 0, dir = null;
    for (let i = 0; i < 90; i++) {
      const p = me(a);
      stuck = (Math.abs(p.x - lx) < 1 && Math.abs(p.y - ly) < 1) ? stuck + 1 : 0; lx = p.x; ly = p.y;
      if (stuck >= 3 && !detour) { detour = 8; dir = Math.random() < 0.5 ? { right: goRight, down: !goDown, up: goDown, left: !goRight } : { down: goDown, right: !goRight, left: goRight, up: !goDown }; }
      if (detour) { detour--; send(a, dir); } else send(a, { right: goRight, left: !goRight, down: goDown, up: !goDown });
      await sleep(50);
    }
    const zr = a.state.round.zone.r;
    check(zr < r0.zone.r, `安全區在縮小（${r0.zone.r} → ${zr}）`);
    const pa = me(a);
    const outside = Math.hypot(pa.x - a.state.round.zone.x, pa.y - a.state.round.zone.y) > zr;
    check(outside && pa.hp < 100, `跑到圈外的玩家會扣血（血量 ${pa.hp}，位置 ${pa.x},${pa.y}，圈心 ${a.state.round.zone.x},${a.state.round.zone.y} 半徑 ${zr}，${outside ? '圈外' : '圈內'}）`);
    // 等結算
    let res = null;
    for (let i = 0; i < 80 && !res; i++) { await sleep(50); if (a.state.round.phase === 'results') res = a.state.round; }
    check(res && res.results && res.results.rank.length === 2, `時間到顯示結算排名（${res && res.results.rank.map(p => p.name + ':' + p.score).join(', ')}）`);
    check(a.events.some(t => t.includes('第 1 局結束')), '公告第 1 局結束');
    let next = null;
    for (let i = 0; i < 80 && !next; i++) { await sleep(50); if (a.state.round.n === 2 && a.state.round.phase === 'play') next = a.state; }
    check(next && next.players.every(p => p.score === 0 && p.kills === 0 && p.deaths === 0 && p.hp === 100), '自動開第 2 局，分數歸零、血量回滿');
    a.ws.close(); b.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
}

// 走去撿地圖上的道具，直到手上有武器（最多 20 秒）
async function grabWeapon(a) {
  let wp = null;
  for (let i = 0; i < 400 && !wp; i++) {
    const p = me(a);
    // 先挑中間沒有牆擋住的，再挑近的
    const clear = (k) => a.state.walls.every(w => !segHitsRect(p.x, p.y, k.x, k.y, w, 18));
    const sorted = a.state.pickups.slice().sort((u, v) => (clear(v) - clear(u)) || (Math.hypot(u.x - p.x, u.y - p.y) - Math.hypot(v.x - p.x, v.y - p.y)));
    const k = sorted[Math.floor(i / 40) % Math.max(1, sorted.length)];
    if (k) {
      const wiggle = i % 20 < 4, dx = wiggle ? Math.random() - 0.5 : k.x - p.x, dy = wiggle ? Math.random() - 0.5 : k.y - p.y;
      send(a, { right: dx > (wiggle ? 0 : 3), left: dx < (wiggle ? 0 : -3), down: dy > (wiggle ? 0 : 3), up: dy < (wiggle ? 0 : -3) });
    }
    await sleep(50);
    wp = me(a).wp;
  }
  send(a, {});
  return wp;
}

async function flameTest() {
  // 只出火焰槍道具
  const port = 3990, srv = startServer(port, { PICKUP_ONLY: 'flame', PICKUP_INTERVAL_MS: '300' });
  try {
    await sleep(500);
    const a = await client(port, 'Fire', 'flame-room'), b = await client(port, 'Burn', 'flame-room');
    await sleep(1200);
    const wp = await grabWeapon(a);
    check(wp && wp.type === 'flame' && wp.ammo === 150, `撿到火焰槍，燃料 150（${JSON.stringify(wp)}）`);
    if (!wp) return;
    // 走到目標旁邊（90 以內、中間沒有牆）
    let close = false;
    for (let i = 0; i < 200 && !close; i++) {
      const p = me(a), q = me(b), dx = q.x - p.x, dy = q.y - p.y;
      close = Math.hypot(dx, dy) < 90 && a.state.walls.every(w => !segHitsRect(p.x, p.y, q.x, q.y, w, 6));
      const wiggle = i % 25 < 4;
      send(a, wiggle ? { right: Math.random() < 0.5, left: Math.random() < 0.5, up: Math.random() < 0.5, down: Math.random() < 0.5 } : { right: dx > 3, left: dx < -3, down: dy > 3, up: dy < -3 });
      // 目標也往射手走，比較快碰頭；快靠近時目標先停，免得貼太近、火焰一噴出來同一刻就打中（畫面上看不到火焰）
      send(b, Math.hypot(dx, dy) < 150 ? {} : { right: dx < -3, left: dx > 3, down: dy < -3, up: dy > 3 });
      await sleep(40);
    }
    send(a, {}); send(b, {});
    if (!close) { console.log('ℹ️ 走不到目標旁邊，略過火焰傷害檢查'); a.ws.close(); b.ws.close(); return; }
    await sleep(100);
    const hp0 = me(b).hp, fuel0 = me(a).wp.ammo;
    let sawFlame = false;
    for (let i = 0; i < 25; i++) {
      const p = me(a), q = me(b);
      send(a, { fire: true, angle: Math.atan2(q.y - p.y, q.x - p.x) });
      if (a.state.bullets.some(x => x.k === 'f')) sawFlame = true;
      await sleep(40);
    }
    send(a, {}); await sleep(300);
    const hp1 = me(b).alive ? me(b).hp : 0, fuel1 = me(a).wp ? me(a).wp.ammo : 0;
    check(sawFlame, '按住會連續噴出火焰');
    check(hp1 <= hp0 - 8, `火焰持續燒傷近距離的目標（血量 ${hp0} → ${hp1}）`);
    check(fuel0 - fuel1 >= 8, `燃料隨噴火減少（${fuel0} → ${fuel1}）`);
    a.ws.close(); b.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
}

async function laserTest() {
  // 只出雷射道具，每 0.3 秒一個
  const port = 3993, srv = startServer(port, { PICKUP_ONLY: 'laser', PICKUP_INTERVAL_MS: '300' });
  try {
    await sleep(500);
    const a = await client(port, 'Laser', 'laser-room'), b = await client(port, 'Target', 'laser-room');
    await sleep(1200);
    const wp = await grabWeapon(a);
    check(wp && wp.type === 'laser' && wp.ammo === 12, `撿到穿牆雷射，彈藥 12 發（${JSON.stringify(wp)}）`);
    if (!wp) return;
    await sleep(100);
    const hp0 = me(b).hp, pa = me(a), pb = me(b);
    const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
    send(a, { fire: true, angle: ang }); await sleep(120); send(a, { fire: false, angle: ang }); await sleep(300);
    const hpB = me(b).hp;
    check(a.beams.length >= 1, '畫面收到雷射光束');
    check(hpB <= hp0 - 35, `雷射打中目標（血量 ${hp0} → ${hpB}，隔牆也打得到）`);
    check(me(a).wp && me(a).wp.ammo === 11, `開一槍彈藥少一發（剩 ${me(a).wp && me(a).wp.ammo}）`);
    a.ws.close(); b.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
}

async function wallTest() {
  const port = 3992, srv = startServer(port, { PICKUP_INTERVAL_MS: '999999', WALL_RESPAWN_MS: '1500' });
  try {
    await sleep(500);
    const a = await client(port, 'Breaker', 'wall-room');
    await sleep(300);
    const p = me(a), walls = a.state.walls;
    // 找一面直線打得到的可破壞牆（中間沒有別的牆擋住）
    const target = walls.filter(w => w.b).find(w => {
      const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
      return walls.every(o => o === w || !segHitsRect(p.x, p.y, cx, cy, o, 4));
    });
    if (!target) { console.log('ℹ️ 出生點看不到可破壞的牆，略過這一項'); a.ws.close(); return; }
    const ang = Math.atan2(target.y + target.h / 2 - p.y, target.x + target.w / 2 - p.x);
    send(a, { fire: true, angle: ang });
    let after = null;
    for (let i = 0; i < 100; i++) {
      await sleep(50);
      const w = a.state.walls.find(x => x.id === target.id);
      if (!w || w.hp < target.hp) { after = w || { hp: 0 }; break; }
    }
    send(a, {});
    check(after, `子彈打到可破壞的牆會扣血（${target.hp} → ${after ? after.hp : target.hp}）`);
    // 繼續打到碎
    send(a, { fire: true, angle: ang });
    let gone = false;
    for (let i = 0; i < 200 && !gone; i++) { await sleep(50); gone = !a.state.walls.some(x => x.id === target.id); }
    send(a, {});
    check(gone, '牆被打到血量歸零就碎掉');
    check(a.state.broken && a.state.broken.some(g => g.id === target.id), '碎掉的牆顯示在重生清單上（有倒數）');
    let back = null;
    for (let i = 0; i < 80 && !back; i++) { await sleep(50); back = a.state.walls.find(x => x.id === target.id); }
    check(back && back.hp === target.max, `碎掉的牆時間到在原地重生、血量回滿（${back ? back.hp : '沒有重生'}）`);
    a.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
}

async function occupiedTest() {
  // 牆重生時間到時有玩家站在原地：這次不生，再等一輪
  const port = 3991, srv = startServer(port, { PICKUP_INTERVAL_MS: '999999', WALL_RESPAWN_MS: '6000' });
  try {
    await sleep(500);
    const a = await client(port, 'Sitter', 'sit-room');
    await sleep(300);
    const p = me(a), walls = a.state.walls;
    const target = walls.filter(w => w.b && w.w === w.h).find(w => {
      const cx = w.x + w.w / 2, cy = w.y + w.h / 2;
      return walls.every(o => o === w || !segHitsRect(p.x, p.y, cx, cy, o, 18));
    });
    if (!target) { console.log('ℹ️ 出生點看不到木箱，略過「有人站著不重生」'); a.ws.close(); return; }
    const cx = target.x + target.w / 2, cy = target.y + target.h / 2;
    send(a, { fire: true, angle: Math.atan2(cy - p.y, cx - p.x) });
    for (let i = 0; i < 200 && a.state.walls.some(x => x.id === target.id); i++) await sleep(50);
    const brokeAt = Date.now();
    // 走進木箱原本的位置站著
    let inside = false;
    for (let i = 0; i < 100 && !inside; i++) {
      const q = me(a), dx = cx - q.x, dy = cy - q.y;
      inside = Math.abs(dx) < 6 && Math.abs(dy) < 6;
      send(a, { right: dx > 4, left: dx < -4, down: dy > 4, up: dy < -4 });
      await sleep(40);
    }
    send(a, {});
    if (!inside || Date.now() - brokeAt > 5500) { console.log('ℹ️ 來不及走到木箱位置，略過「有人站著不重生」'); a.ws.close(); return; }
    while (Date.now() - brokeAt < 6800) await sleep(50);
    const g = (a.state.broken || []).find(x => x.id === target.id);
    check(!a.state.walls.some(x => x.id === target.id) && g && g.left >= 4, `有玩家站在原地時這次不重生，重新倒數（剩 ${g && g.left} 秒）`);
    // 走開，等下一輪
    const away = Math.atan2(300 - cy, 480 - cx);
    for (let i = 0; i < 20; i++) { send(a, { right: Math.cos(away) > 0.3, left: Math.cos(away) < -0.3, down: Math.sin(away) > 0.3, up: Math.sin(away) < -0.3 }); await sleep(50); }
    send(a, {});
    let back = null;
    for (let i = 0; i < 160 && !back; i++) { await sleep(50); back = a.state.walls.find(x => x.id === target.id); }
    check(back, '玩家離開後，下一輪時間到就重生');
    a.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
}

(async () => {
  await roundsTest();
  await laserTest();
  await flameTest();
  await wallTest();
  await occupiedTest();
  console.log(ok ? '\n新玩法連線測試全部通過' : '\n新玩法連線測試有失敗');
  process.exit(ok ? 0 : 1);
})();

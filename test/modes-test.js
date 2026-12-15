// 新玩法的單元測試：可破壞的牆、縮圈、局制排名、武器
const W = require('../walls.js');
const Z = require('../zone.js');
const { WEAPONS, laserTargets, laserEnd, steerMissile } = require('../weapons.js');
const Pk = require('../pickups.js');
let ok = true;
const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };

// 牆
const walls = W.makeWalls();
const crate = walls.find(w => w.breakable && w.w === 40);
const fixed = walls.find(w => !w.breakable);
check(walls.filter(w => w.breakable).length === 6 && walls.filter(w => !w.breakable).length === 3, '地圖有 3 面固定牆、6 面可破壞的牆');
check(!W.damageWall(fixed, 999) && fixed.hp === 0, '固定的牆打不壞');
check(!W.damageWall(crate, 20) && crate.hp === 40, '木箱被打一發扣 20 血');
check(!W.damageWall(crate, 20) && W.damageWall(crate, 20) && crate.hp === 0, '木箱 3 發子彈打碎');
check(W.makeWalls().find(w => w.id === crate.id).hp === 60, '新的一局牆會復原');
check(W.rectInCircle({ x: 0, y: 0, w: 10, h: 10 }, 15, 5, 6) && !W.rectInCircle({ x: 0, y: 0, w: 10, h: 10 }, 30, 5, 6), '爆炸範圍判斷碰到牆');

// 縮圈
const world = { w: 960, h: 600 };
const zone = Z.newZone(world, () => 0.5);
const corners = [[0, 0], [960, 0], [0, 600], [960, 600]];
check(corners.every(([x, y]) => Math.hypot(x - zone.x, y - zone.y) < zone.r0), '一開始安全區蓋住整張地圖');
check(Z.zoneRadius(zone, 30000, 180000) === zone.r0, '前 36 秒不縮');
const mid = Z.zoneRadius(zone, 99000, 180000);
check(mid < zone.r0 && mid > zone.r1, `中途慢慢縮小（第 99 秒半徑 ${Math.round(mid)}）`);
check(Z.zoneRadius(zone, 170000, 180000) === Z.ZONE.endR, '最後 18 秒維持最小半徑 110');

// 排名
const rank = Z.ranking([{ id: 1, score: 50, kills: 1, deaths: 0 }, { id: 2, score: 80, kills: 2, deaths: 3 }, { id: 3, score: 50, kills: 2, deaths: 1 }]);
check(rank.map(p => p.id).join() === '2,3,1', '排名：分數高在前，同分比擊倒多');

// 武器
check(['shotgun', 'laser', 'missile', 'flame'].every(k => Pk.TYPES[k] && Pk.TYPES[k].weapon), '四種武器都是道具');
const p = { hp: 100, effects: {} };
Pk.applyPickup(p, 'laser', 0, 100);
check(p.weapon && p.weapon.type === 'laser' && p.weapon.ammo === WEAPONS.laser.ammo, '撿到武器會換武器、彈藥滿');
Pk.applyPickup(p, 'flame', 0, 100);
check(p.weapon.type === 'flame' && p.weapon.ammo === 150, '再撿另一把會換掉');
check(!Pk.TYPES.mine && !WEAPONS.mine, '地雷已經拿掉');
check(WEAPONS.shotgun.ammo === 16 && WEAPONS.laser.ammo === 12 && WEAPONS.missile.ammo === 10, '武器彈藥加倍：散彈 16、雷射 12、飛彈 10');
const players = [{ id: 1, x: 0, y: 0, alive: true }, { id: 2, x: 300, y: 5, alive: true }, { id: 3, x: 100, y: -10, alive: true }, { id: 4, x: 200, y: 80, alive: true }];
const hit = laserTargets(0, 0, 0, 1000, players, 1, 20);
check(hit.map(q => q.id).join() === '3,2', '雷射穿過所有人，由近到遠，偏太遠的不會中');
const end = laserEnd(100, 100, 0, 5000, world);
check(end.x === 960 && end.y === 100, '雷射停在場地邊緣');
const m = { x: 0, y: 0, vx: 100, vy: 0 };
steerMissile(m, { x: 0, y: 100 }, 0.1, 2.6);
check(m.vy > 0 && Math.abs(Math.hypot(m.vx, m.vy) - 100) < 1e-9, '追蹤飛彈轉向目標，速度不變');

check(WEAPONS.missile.speed === 322, '追蹤飛彈速度 322（原本 230 再快 40%）');
check(/cooldownMs: 154\b/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8')), '玩家射擊間隔 154 毫秒（射速 +30%）');

// 變胖的電腦（半徑 22.4）還走得過所有牆縫：可以走的格子全部連在一起，地圖沒有被隔開的地方
{
  const Phys = require('../public/physics.js');
  const ws = W.makeWalls(), R = 16 * 1.4 + 2, C = 10, GW = 96, GH = 60;
  const free = (gx, gy) => { const x = gx * C + C / 2, y = gy * C + C / 2; return x >= R && y >= R && x <= 960 - R && y <= 600 - R && !ws.some(w => Phys.circleHitsRect(x, y, R, w)); };
  const cells = []; for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) if (free(x, y)) cells.push(y * GW + x);
  const seen = new Set([cells[0]]), q = [cells[0]];
  while (q.length) { const c = q.pop(), x = c % GW, y = (c - x) / GW; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy, n = ny * GW + nx; if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && !seen.has(n) && free(nx, ny)) { seen.add(n); q.push(n); } } }
  check(seen.size === cells.length, `變胖的電腦走得到地圖上每個空地（${seen.size}/${cells.length} 格連通）`);
}

// 一般子彈最多反彈 4 次
check(/maxBounces: 4 \}/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8')), '一般子彈最多反彈 4 次，第 5 次撞牆才消失');

// 隨機名字
const { randomName } = require('../public/names.js');
const names = Array.from({ length: 200 }, () => randomName());
check(names.every(n => /^[\u4e00-\u9fff]{4}\d{2}$/.test(n) && n.length <= 12), `隨機名字格式正確（例如 ${names.slice(0, 3).join('、')}）`);
check(new Set(names).size > 150, '隨機名字不容易重複');

console.log(ok ? '\n新玩法單元測試全部通過' : '\n新玩法單元測試有失敗');
process.exit(ok ? 0 : 1);

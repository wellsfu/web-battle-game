// 子彈反彈的單元測試
const assert = require('assert');
const { stepBullet, rotateToward } = require('../public/physics.js');
const world = { w: 400, h: 300 };
const r = 5;
let ok = true;
function check(cond, label) { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; }

// 1. 往右飛，撞右邊界反彈，速度變負
let b = { x: 380, y: 150, vx: 300, vy: 0, bounces: 0 };
check(stepBullet(b, 0.1, world, [], r, 2) && b.vx < 0 && b.bounces === 1, '撞到場地邊緣會反彈');

// 2. 斜著撞牆，只反轉撞到那一面的速度
const wall = { x: 200, y: 0, w: 20, h: 300 };
b = { x: 180, y: 100, vx: 300, vy: 100, bounces: 0 };
stepBullet(b, 0.1, world, [wall], r, 2);
check(b.vx < 0 && b.vy > 0 && b.bounces === 1, '斜撞牆壁時只反轉水平速度');

// 3. 在兩道牆間來回：反彈兩次後第三次撞牆就消失
const walls = [{ x: 100, y: 0, w: 10, h: 300 }, { x: 200, y: 0, w: 10, h: 300 }];
b = { x: 150, y: 150, vx: 500, vy: 0, bounces: 0 };
let alive = true, t = 0;
while (alive && t < 2) { alive = stepBullet(b, 1 / 30, world, walls, r, 2); t += 1 / 30; }
check(!alive && b.bounces === 2, `反彈 2 次後消失（反彈 ${b.bounces} 次）`);

// 4. 子彈永遠不會穿進牆裡
b = { x: 150, y: 150, vx: 2000, vy: 900, bounces: 0 };
let inside = false;
for (let i = 0; i < 60 && stepBullet(b, 1 / 30, world, walls, r, 99); i++) {
  if (walls.some(w => b.x > w.x && b.x < w.x + w.w)) inside = true;
}
check(!inside, '高速子彈不會穿進牆裡');

// 5. 砲台轉動：每步最多轉 maxStep，走最短方向，到了就停
let a = rotateToward(0, Math.PI / 2, 0.1);
check(Math.abs(a - 0.1) < 1e-9, '砲台每次最多轉固定角度');
a = rotateToward(3.0, -3.0, 0.1); // 跨過 ±π，最短方向是正轉
check(a > 3.0 || a < -3.0, '砲台走最短方向轉（跨過 180 度）');
check(rotateToward(1.0, 1.05, 0.1) === 1.05, '差距小於一步時直接對準');

// 6. 撞到牆時會通知是哪一面牆（可破壞的牆用來扣血）；撞到場地邊緣不通知
const hitList = [];
b = { x: 180, y: 100, vx: 300, vy: 0, bounces: 0 };
stepBullet(b, 0.1, world, [wall], r, 2, (w) => hitList.push(w));
check(hitList.length === 1 && hitList[0] === wall, '子彈撞牆時回報撞到的牆');
hitList.length = 0;
b = { x: 380, y: 150, vx: 300, vy: 0, bounces: 0 };
stepBullet(b, 0.1, world, [], r, 2, (w) => hitList.push(w));
check(hitList.length === 0, '撞到場地邊緣不算撞牆');

console.log(ok ? '\n物理測試全部通過' : '\n物理測試有失敗');
process.exit(ok ? 0 : 1);

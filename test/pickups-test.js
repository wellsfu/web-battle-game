// 道具效果的單元測試（不用開伺服器）
const Pk = require('../pickups.js');
let ok = true;
const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };
const now = 100000;

const p = { hp: 50, effects: {} };
Pk.applyPickup(p, 'heal', now, 100);
check(p.hp === 90, '補血：+40 血');
Pk.applyPickup(p, 'heal', now, 100);
check(p.hp === 100, '補血不會超過最大血量');

Pk.applyPickup(p, 'rapid', now, 100);
check(Pk.fireCooldown(p, now + 1000, 200) === 200 / 3, '三倍射速：射擊間隔變成三分之一');
check(Pk.fireCooldown(p, now + 10001, 200) === 200, '三倍射速 10 秒後結束');

Pk.applyPickup(p, 'triple', now, 100);
check(Pk.shotAngles(p, now + 1000, 0).length === 3, '三向散射：一次三發');
check(Pk.shotAngles(p, now + 5001, 0).length === 1, '三向散射 5 秒後結束');

Pk.applyPickup(p, 'speed', now, 100);
check(Math.abs(Pk.moveSpeed(p, now + 1000, 286) - 457.6) < 1e-9, '加速：移動速度 ×1.6');
check(Pk.moveSpeed(p, now + 8001, 286) === 286, '加速 8 秒後結束');

Pk.applyPickup(p, 'power', now, 100);
check(Pk.bulletDamage(p, now + 1000, 20) === 40, '強力子彈：傷害 ×2');

Pk.applyPickup(p, 'shield', now, 100);
const hp0 = p.hp;
check(Pk.takeDamage(p, 20, now + 1000) === 0 && p.hp === hp0, '護盾：期間不扣血');
check(Pk.takeDamage(p, 20, now + 5001) === 20 && p.hp === hp0 - 20, '護盾 5 秒後結束');

Pk.applyPickup(p, 'rapid', now + 9000, 100);
check(Pk.active(p, 'rapid', now + 18000), '重複撿同一種會重新計時');

const left = Pk.effectsLeft(p, now + 9500);
check(left.rapid === 9.5 && left.shield === undefined, '傳給畫面的剩餘秒數正確，已結束的效果不送');

const counts = {};
const N = 20000, totalW = Object.values(Pk.TYPES).reduce((s, t) => s + t.weight, 0);
for (let i = 0; i < N; i++) { const t = Pk.randomType(); counts[t] = (counts[t] || 0) + 1; }
check(Object.entries(Pk.TYPES).every(([k, t]) => counts[k] > N * t.weight / totalW * 0.75), `每種道具都會出現（${JSON.stringify(counts)}）`);

console.log(ok ? '\n道具測試全部通過' : '\n道具測試有失敗');
process.exit(ok ? 0 : 1);

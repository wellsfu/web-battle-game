// 道具：種類、效果和計算。伺服器使用，測試也直接載入這個檔案。
const { WEAPONS } = require('./weapons.js');
const PICKUP = {
  intervalMs: [4000, 6000],   // 大約每 5 秒出現一個（4–6 秒）
  maxOnMap: 4,                // 地圖上同時最多 4 個
  lifeMs: 25000,              // 沒人撿，25 秒後消失
  radius: 12,                 // 撿取範圍（加上玩家半徑）
};

// label：畫面上道具裡的字；durMs：效果持續時間（0 = 立即生效）
const TYPES = {
  heal:   { name: '補血',     label: '血', color: '#4caf50', durMs: 0,     weight: 30, amount: 40 },
  rapid:  { name: '三倍射速', label: '射', color: '#ff9800', durMs: 10000, weight: 15 },
  triple: { name: '三向散射', label: '三', color: '#e91e63', durMs: 5000,  weight: 15, spread: 0.26 },
  speed:  { name: '加速',     label: '速', color: '#00bcd4', durMs: 8000,  weight: 15, mult: 1.6 },
  shield: { name: '護盾',     label: '盾', color: '#9fa8ff', durMs: 5000,  weight: 12 },
  power:  { name: '強力子彈', label: '強', color: '#ffeb3b', durMs: 8000,  weight: 13, mult: 2 },
};
// 武器道具：撿到就換武器（彈藥見 weapons.js）
const WEAPON_WEIGHTS = { shotgun: 10, laser: 8, missile: 8, flame: 8 };
for (const [k, w] of Object.entries(WEAPONS)) {
  TYPES[k] = { name: w.name, label: w.label, color: w.color, durMs: 0, weight: WEAPON_WEIGHTS[k], weapon: true, ammo: w.ammo };
}
// 測試用：環境變數 PICKUP_ONLY 指定只出現某一種道具
const ONLY = process.env.PICKUP_ONLY && TYPES[process.env.PICKUP_ONLY] ? process.env.PICKUP_ONLY : null;

function randomType(rnd = Math.random) {
  if (ONLY) return ONLY;
  const total = Object.values(TYPES).reduce((s, t) => s + t.weight, 0);
  let r = rnd() * total;
  for (const [k, t] of Object.entries(TYPES)) { if ((r -= t.weight) < 0) return k; }
  return 'heal';
}

const active = (p, type, now) => !!(p.effects && p.effects[type] > now);

// 撿到道具；重複撿同一種會把時間重新算滿
function applyPickup(p, type, now, maxHp) {
  const t = TYPES[type];
  if (!t) return;
  if (type === 'heal') { p.hp = Math.min(maxHp, p.hp + t.amount); return; }
  if (t.weapon) { p.weapon = { type, ammo: t.ammo }; return; } // 換成新武器，彈藥補滿
  p.effects = p.effects || {};
  p.effects[type] = now + t.durMs;
}

const fireCooldown = (p, now, base) => active(p, 'rapid', now) ? base / 3 : base;
const moveSpeed = (p, now, base) => active(p, 'speed', now) ? base * TYPES.speed.mult : base;
const bulletDamage = (p, now, base) => active(p, 'power', now) ? base * TYPES.power.mult : base;
// 射擊方向：三向散射時多兩發，左右各偏一點
const shotAngles = (p, now, a) => active(p, 'triple', now) ? [a - TYPES.triple.spread, a, a + TYPES.triple.spread] : [a];
// 受傷：護盾期間不扣血。回傳實際扣了多少
function takeDamage(p, dmg, now) {
  if (active(p, 'shield', now)) return 0;
  p.hp -= dmg;
  return dmg;
}
// 傳給瀏覽器的剩餘秒數
function effectsLeft(p, now) {
  const out = {};
  for (const [k, until] of Object.entries(p.effects || {})) if (until > now) out[k] = +((until - now) / 1000).toFixed(1);
  return out;
}
// 給瀏覽器的道具說明
const clientInfo = () => Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, { name: t.name, label: t.label, color: t.color, durMs: t.durMs, weapon: !!t.weapon, ammo: t.ammo || 0 }]));

module.exports = { PICKUP, TYPES, randomType, active, applyPickup, fireCooldown, moveSpeed, bulletDamage, shotAngles, takeDamage, effectsLeft, clientInfo };

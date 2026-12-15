// 武器：撿到武器道具後，射擊改用這把武器，彈藥用完就換回原本的槍；被打倒時武器會掉。
const WEAPONS = {
  shotgun: { name: '散彈槍', label: '散', color: '#a1887f', ammo: 16, cooldownMs: 550, pellets: 6, spread: 0.5, dmg: 12, speed: 420, lifeMs: 550, r: 2 },
  laser:   { name: '穿牆雷射', label: '雷', color: '#ff1744', ammo: 12, cooldownMs: 700, dmg: 35, length: 1100, width: 8 },
  missile: { name: '追蹤飛彈', label: '飛', color: '#b388ff', ammo: 10, cooldownMs: 800, dmg: 40, speed: 322, turnRate: 2.6, lifeMs: 5000, r: 4 },
  // 火焰槍：按住連續噴火，每 0.08 秒噴一團火（1 格燃料），短距離扇形、撞牆就熄、不反彈
  flame:   { name: '火焰槍', label: '火', color: '#ff6d00', ammo: 150, cooldownMs: 80, dmg: 4, speed: 300, spread: 0.3, lifeMs: 420, r: 6 },
};

// 雷射：從 (x,y) 沿角度 a 射出長度 len 的直線，穿過牆和人，回傳被打中的玩家（由近到遠）
function laserTargets(x, y, a, len, players, selfId, hitR) {
  const dx = Math.cos(a), dy = Math.sin(a);
  const out = [];
  for (const p of players) {
    if (!p.alive || p.id === selfId) continue;
    const t = (p.x - x) * dx + (p.y - y) * dy; // 投影在射線上的位置
    if (t < 0 || t > len) continue;
    const dist = Math.abs((p.x - x) * dy - (p.y - y) * dx); // 到射線的距離
    if (dist <= (typeof hitR === 'function' ? hitR(p) : hitR)) out.push({ p, t }); // hitR 可以是數字，或依玩家給半徑（電腦比較胖）
  }
  return out.sort((u, v) => u.t - v.t).map(o => o.p);
}

// 雷射在場地邊緣停下來的終點
function laserEnd(x, y, a, len, world) {
  const dx = Math.cos(a), dy = Math.sin(a);
  let t = len;
  if (dx > 0) t = Math.min(t, (world.w - x) / dx); else if (dx < 0) t = Math.min(t, -x / dx);
  if (dy > 0) t = Math.min(t, (world.h - y) / dy); else if (dy < 0) t = Math.min(t, -y / dy);
  return { x: x + dx * t, y: y + dy * t };
}

// 追蹤飛彈：把速度方向往目標轉，每秒最多轉 turnRate 弧度，速度大小不變
function steerMissile(m, target, dt, turnRate) {
  if (!target) return;
  const cur = Math.atan2(m.vy, m.vx), want = Math.atan2(target.y - m.y, target.x - m.x);
  let d = (want - cur) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  const a = cur + Math.max(-turnRate * dt, Math.min(turnRate * dt, d));
  const sp = Math.hypot(m.vx, m.vy);
  m.vx = Math.cos(a) * sp; m.vy = Math.sin(a) * sp;
}

module.exports = { WEAPONS, laserTargets, laserEnd, steerMissile };

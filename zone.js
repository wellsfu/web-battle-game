// 局制與縮圈：每局固定時間，安全區先維持一段時間，再慢慢縮到最小，最後一段時間維持最小。
const ROUND = {
  ms: Number(process.env.ROUND_MS) || 120000,       // 每局 2 分鐘
  resultsMs: Number(process.env.RESULTS_MS) || 8000, // 結算畫面 8 秒後開新局
};
const ZONE = {
  holdFrac: 0.2,  // 前 20%（24 秒）不縮
  endFrac: 0.9,   // 縮到 90%（第 108 秒）時到最小
  endR: 110,      // 最小半徑
  dps: 10,        // 圈外每秒扣 10 血（護盾擋不住）
};

// 新的一局：安全區中心在地圖中間一帶隨機挑，起始半徑剛好蓋住整張地圖
function newZone(world, rnd = Math.random) {
  const x = world.w * (0.35 + rnd() * 0.3), y = world.h * (0.35 + rnd() * 0.3);
  const r0 = Math.max(...[[0, 0], [world.w, 0], [0, world.h], [world.w, world.h]].map(([cx, cy]) => Math.hypot(cx - x, cy - y))) + 10;
  return { x, y, r0, r1: ZONE.endR };
}

// 這一局經過 elapsed 毫秒時的安全區半徑
function zoneRadius(zone, elapsed, roundMs = ROUND.ms) {
  const t = elapsed / roundMs;
  if (t <= ZONE.holdFrac) return zone.r0;
  if (t >= ZONE.endFrac) return zone.r1;
  const k = (t - ZONE.holdFrac) / (ZONE.endFrac - ZONE.holdFrac);
  return zone.r0 + (zone.r1 - zone.r0) * k;
}

// 這一局的排名：分數高的在前，同分比擊倒多、倒下少
function ranking(players) {
  return players.slice().sort((a, b) => (b.score - a.score) || (b.kills - a.kills) || (a.deaths - b.deaths));
}

module.exports = { ROUND, ZONE, newZone, zoneRadius, ranking };

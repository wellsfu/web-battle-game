// 地圖上的牆：固定的牆打不壞；可破壞的牆（長條牆、木箱）被打到血量歸零就碎掉，每局開始復原。
// 地圖左右、上下對稱。
const LAYOUT = [
  { x: 200, y: 140, w: 40, h: 180 },                  // 固定
  { x: 720, y: 280, w: 40, h: 180 },                  // 固定
  { x: 440, y: 270, w: 80, h: 60 },                   // 固定（中央掩體）
  { x: 420, y: 80, w: 120, h: 30, hp: 120 },          // 可破壞的長條牆
  { x: 420, y: 490, w: 120, h: 30, hp: 120 },         // 可破壞的長條牆
  { x: 320, y: 300, w: 40, h: 40, hp: 60 },           // 木箱
  { x: 600, y: 260, w: 40, h: 40, hp: 60 },           // 木箱
  { x: 110, y: 470, w: 40, h: 40, hp: 60 },           // 木箱
  { x: 810, y: 90, w: 40, h: 40, hp: 60 },            // 木箱
];

// 每局開始時拿一份新的牆
function makeWalls() {
  return LAYOUT.map((w, i) => ({ id: i, x: w.x, y: w.y, w: w.w, h: w.h, breakable: !!w.hp, hp: w.hp || 0, maxHp: w.hp || 0 }));
}

// 讓牆扣血；回傳 true 代表這次把牆打碎了（呼叫的人要把它從清單移除）
function damageWall(wall, dmg) {
  if (!wall.breakable || wall.hp <= 0) return false;
  wall.hp = Math.max(0, wall.hp - dmg);
  return wall.hp === 0;
}

// 爆炸範圍有沒有碰到這面牆
function rectInCircle(wall, x, y, r) {
  const nx = Math.max(wall.x, Math.min(x, wall.x + wall.w));
  const ny = Math.max(wall.y, Math.min(y, wall.y + wall.h));
  return (x - nx) ** 2 + (y - ny) ** 2 <= r * r;
}

// 被打碎的牆過多久重生（毫秒）；測試時可用環境變數 WALL_RESPAWN_MS 縮短
const RESPAWN_MS = Number(process.env.WALL_RESPAWN_MS) || 15000;

module.exports = { RESPAWN_MS, LAYOUT, makeWalls, damageWall, rectInCircle };

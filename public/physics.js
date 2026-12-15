// 伺服器和瀏覽器共用的物理計算（子彈移動與反彈）。
// 伺服器用它決定子彈真正的位置；瀏覽器用它在兩次伺服器更新之間補畫，讓子彈看起來連續。
(function (root) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function circleHitsRect(cx, cy, r, rect) {
    const nx = clamp(cx, rect.x, rect.x + rect.w);
    const ny = clamp(cy, rect.y, rect.y + rect.h);
    return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
  }

  function hitsWall(x, y, r, world, walls) {
    return x < r || y < r || x > world.w - r || y > world.h - r
      || walls.some(w => circleHitsRect(x, y, r, w));
  }

  // 讓子彈 b（{x, y, vx, vy, bounces}）前進 dt 秒。
  // 撞到牆或場地邊緣時反彈，最多反彈 maxBounces 次；再撞到就回傳 false（子彈消失）。
  function stepBullet(b, dt, world, walls, r, maxBounces) {
    const dist = Math.hypot(b.vx, b.vy) * dt;
    const steps = Math.max(1, Math.ceil(dist / (r * 0.8))); // 切小步，避免穿牆
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const nx = b.x + b.vx * h, ny = b.y + b.vy * h;
      if (!hitsWall(nx, ny, r, world, walls)) { b.x = nx; b.y = ny; continue; }
      if (b.bounces >= maxBounces) return false;
      const hitX = hitsWall(nx, b.y, r, world, walls); // 只沿 x 移動會撞 → 撞到左右面
      const hitY = hitsWall(b.x, ny, r, world, walls); // 只沿 y 移動會撞 → 撞到上下面
      if (hitX) b.vx = -b.vx;
      if (hitY) b.vy = -b.vy;
      if (!hitX && !hitY) { b.vx = -b.vx; b.vy = -b.vy; } // 正好撞到牆角
      b.bounces++;
    }
    return true;
  }

  const api = { circleHitsRect, hitsWall, stepBullet };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Physics = api;
})(this);

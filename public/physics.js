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
  // onHit（可省略）：撞到牆時呼叫 onHit(牆)，伺服器用來讓可破壞的牆扣血；撞到場地邊緣不會呼叫
  function stepBullet(b, dt, world, walls, r, maxBounces, onHit) {
    const dist = Math.hypot(b.vx, b.vy) * dt;
    const steps = Math.max(1, Math.ceil(dist / (r * 0.8))); // 切小步，避免穿牆
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const nx = b.x + b.vx * h, ny = b.y + b.vy * h;
      if (!hitsWall(nx, ny, r, world, walls)) { b.x = nx; b.y = ny; continue; }
      if (onHit) { const w = walls.find(w => circleHitsRect(nx, ny, r, w)); if (w) onHit(w); }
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

  // 角度差，結果在 -π ~ π，代表最短的轉動方向
  function angleDiff(from, to) {
    let d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  // 從 current 往 target 轉，最多轉 maxStep 弧度，走最短的方向
  function rotateToward(current, target, maxStep) {
    const d = angleDiff(current, target);
    if (Math.abs(d) <= maxStep) return target;
    const a = current + Math.sign(d) * maxStep;
    return Math.atan2(Math.sin(a), Math.cos(a)); // 保持在 -π ~ π
  }

  // 坦克移動：往 (dx, dy) 方向走 dist 的距離。分軸移動，撞牆時只擋住該軸，可以貼牆滑動。
  // 伺服器和瀏覽器（自己的坦克先在本機移動）都用這一份，兩邊算出來的位置才會一樣
  function moveTank(p, dx, dy, dist, world, walls, r) {
    const blocked = (x, y) => walls.some(w => circleHitsRect(x, y, r, w));
    // 撞牆時走到剛好貼住牆為止（不管一步走多遠，停下的位置都一樣）
    const slide = (from, to, test) => {
      if (!test(to)) return to;
      if (test(from)) return from;
      let lo = from, hi = to;
      for (let i = 0; i < 10; i++) { const mid = (lo + hi) / 2; if (test(mid)) hi = mid; else lo = mid; }
      return lo;
    };
    p.x = slide(p.x, clamp(p.x + dx * dist, r, world.w - r), x => blocked(x, p.y));
    p.y = slide(p.y, clamp(p.y + dy * dist, r, world.h - r), y => blocked(p.x, y));
  }

  // 方向鍵換成移動方向，斜走時速度不變
  function inputDir(input) {
    let dx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let dy = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
    return { dx, dy };
  }

  const api = { circleHitsRect, hitsWall, stepBullet, angleDiff, rotateToward, moveTank, inputDir };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Physics = api;
})(this);

// 讓移動手感俐落：
// 1. 自己的坦克在瀏覽器先移動（按下就走、放開就停），不用等伺服器回來；
//    收到伺服器位置時，跟「當時」自己算的位置比對，有誤差再慢慢修正。
// 2. 其他玩家用收到的兩筆位置之間等速內插，停下來就停在原地，不會滑行或衝過頭。
(function (root) {
  const Physics = root.Physics || (typeof require === 'function' ? require('./physics.js') : null);
  const SNAP_DIST = 80;   // 誤差超過這個距離（重生、被擋住很久）就直接跳到伺服器位置
  const FIX_RATE = 0.25;  // 每收到一次伺服器位置，修正剩餘誤差的比例
  const DEAD_ZONE = 1.5;  // 小於這個誤差就不修，避免抖動
  const KEEP_MS = 2000;   // 歷史位置保留多久

  function createPredictor() { return { x: null, y: null, hist: [] }; }

  function reset(pr, x, y) { pr.x = x; pr.y = y; pr.hist = []; }

  // 依照按鍵在本機往前走 dt 秒
  function step(pr, input, dt, speed, world, walls, r, now) {
    const { dx, dy } = Physics.inputDir(input);
    Physics.moveTank(pr, dx, dy, speed * dt, world, walls, r);
    pr.hist.push({ t: now, x: pr.x, y: pr.y });
    while (pr.hist.length && pr.hist[0].t < now - KEEP_MS) pr.hist.shift();
  }

  // 一串 {t, x, y} 在時間 t 的位置（兩筆之間等速內插；超出範圍就取最近那筆）
  function sampleAt(hist, t) {
    if (!hist.length) return null;
    if (t <= hist[0].t) return hist[0];
    const last = hist[hist.length - 1];
    if (t >= last.t) return last;
    for (let i = hist.length - 1; i > 0; i--) {
      const a = hist[i - 1], b = hist[i];
      if (t < a.t) continue;
      if (Math.hypot(b.x - a.x, b.y - a.y) > SNAP_DIST) return b; // 中間是瞬移（重生），不要畫成滑過去
      const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return { t, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
    return last;
  }

  // 收到伺服器位置 (sx, sy)：它對應的是自己 lagMs 之前按鍵的結果
  function reconcile(pr, sx, sy, arrivedAt, lagMs, world, walls, r) {
    if (pr.x === null) return reset(pr, sx, sy);
    const then = sampleAt(pr.hist, arrivedAt - lagMs) || pr;
    const ex = sx - then.x, ey = sy - then.y, err = Math.hypot(ex, ey);
    if (err > SNAP_DIST) return reset(pr, sx, sy);
    if (err < DEAD_ZONE) return;
    const cx = ex * FIX_RATE, cy = ey * FIX_RATE;
    const nx = pr.x + cx, ny = pr.y + cy;
    // 修正後會卡進牆裡的話，直接用伺服器位置（一定是合法位置）
    if (Physics.hitsWall(nx, ny, r, world, walls)) return reset(pr, sx, sy);
    pr.x = nx; pr.y = ny;
    for (const h of pr.hist) { h.x += cx; h.y += cy; } // 歷史也一起修，下次比對才不會重複修正
  }

  const api = { createPredictor, reset, step, reconcile, sampleAt, SNAP_DIST };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Predict = api;
})(this);

// 移動手感測試：模擬有網路延遲的情況，自己的坦克要按下就動、放開就停，不能滑行
const Physics = require('../public/physics.js');
const P = require('../public/predict.js');
let ok = true;
const check = (c, m) => { console.log((c ? '✅ ' : '❌ ') + m); if (!c) ok = false; };

const world = { w: 960, h: 600 }, walls = [{ x: 600, y: 0, w: 40, h: 600 }], R = 16, SPEED = 286;

// 伺服器：每 1/30 秒走一步，用的是「延遲後才收到」的按鍵
function simulate({ oneWayMs, pressMs, totalMs, lagGuess }) {
  const pr = P.createPredictor();
  const srv = { x: 100, y: 300 };
  P.reset(pr, srv.x, srv.y);
  const keyAt = (t) => t >= 100 && t < 100 + pressMs; // 100ms 時按下右鍵，pressMs 後放開
  const snaps = []; // 還在路上的伺服器位置 {arrive, x, y}
  let nextTick = 0, log = [];
  for (let t = 0; t <= totalMs; t += 1000 / 60) {
    while (nextTick <= t) { // 伺服器
      const inp = { right: keyAt(nextTick - oneWayMs) };
      const d = Physics.inputDir(inp);
      Physics.moveTank(srv, d.dx, d.dy, SPEED / 30, world, walls, R);
      snaps.push({ arrive: nextTick + oneWayMs, x: Math.round(srv.x), y: Math.round(srv.y) });
      nextTick += 1000 / 30;
    }
    while (snaps.length && snaps[0].arrive <= t) { const s = snaps.shift(); P.reconcile(pr, s.x, s.y, t, lagGuess, world, walls, R); }
    P.step(pr, { right: keyAt(t) }, 1 / 60, SPEED, world, walls, R, t);
    log.push({ t, x: pr.x });
  }
  return { log, srv, pr };
}

for (const oneWayMs of [25, 75, 150]) {
  const lag = oneWayMs * 2 + 20;
  const { log, srv, pr } = simulate({ oneWayMs, pressMs: 500, totalMs: 1500, lagGuess: lag });
  const firstMove = log.find(e => e.x > 100.5);
  check(firstMove && firstMove.t <= 100 + 17, `延遲 ${oneWayMs * 2}ms：按下右鍵的下一個畫面就開始動（${firstMove && firstMove.t.toFixed(0)}ms）`);
  const atRelease = log.find(e => e.t >= 600 + 17).x;
  const after = log.filter(e => e.t >= 600 + 17).map(e => e.x);
  const drift = Math.max(...after.map(x => Math.abs(x - atRelease)));
  check(drift < 4, `延遲 ${oneWayMs * 2}ms：放開後幾乎不滑（最多偏 ${drift.toFixed(1)}）`);
  check(Math.abs(pr.x - srv.x) < 2, `延遲 ${oneWayMs * 2}ms：最後和伺服器位置一致（差 ${Math.abs(pr.x - srv.x).toFixed(1)}）`);
}

// 延遲估得不準（多估 40ms）也不會明顯滑行
{
  const { log, srv, pr } = simulate({ oneWayMs: 60, pressMs: 500, totalMs: 1500, lagGuess: 160 });
  const atRelease = log.find(e => e.t >= 617).x;
  const drift = Math.max(...log.filter(e => e.t >= 617).map(e => Math.abs(e.x - atRelease)));
  check(drift < 14 && Math.abs(pr.x - srv.x) < 2, `延遲估錯 40ms：放開後最多偏 ${drift.toFixed(1)}，最後一致`);
}

// 撞牆：本機和伺服器都停在牆前
{
  const { srv, pr } = simulate({ oneWayMs: 75, pressMs: 3000, totalMs: 3600, lagGuess: 170 });
  check(Math.abs(pr.x - (600 - R)) < 1.5 && Math.abs(srv.x - (600 - R)) < 1.5, '一直往右走會停在牆前，兩邊位置一致');
}

// 大誤差（例如重生）直接跳過去
{
  const pr = P.createPredictor(); P.reset(pr, 100, 100);
  P.step(pr, {}, 1 / 60, SPEED, world, walls, R, 0);
  P.reconcile(pr, 400, 400, 10, 100, world, walls, R);
  check(pr.x === 400 && pr.y === 400, '重生之類的大距離直接跳到伺服器位置');
}

// 其他玩家的內插
{
  const h = [{ t: 0, x: 0, y: 0 }, { t: 100, x: 30, y: 0 }, { t: 200, x: 30, y: 0 }];
  check(P.sampleAt(h, 50).x === 15, '兩筆位置之間等速內插');
  check(P.sampleAt(h, 150).x === 30 && P.sampleAt(h, 999).x === 30, '停下來就停在原地，不會衝過頭');
  const tp = [{ t: 0, x: 0, y: 0 }, { t: 33, x: 500, y: 0 }];
  check(P.sampleAt(tp, 10).x === 500, '瞬移（重生）不會畫成滑過去');
}

console.log(ok ? '\n移動手感測試全部通過' : '\n移動手感測試有失敗');
process.exit(ok ? 0 : 1);

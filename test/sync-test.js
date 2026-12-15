// 自動測試：啟動伺服器，開兩個連線加入同一房間，確認移動與射擊會同步到另一位玩家。
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3999;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function client(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    const c = { ws, id: null, state: null, walls: [], events: [], hits: [], sawBullet: false };
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name, room: 'test-room' })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') { c.id = m.id; c.walls = m.walls; resolve(c); }
      if (m.t === 'state') { c.state = m; c.hits.push(...(m.hits || [])); if (m.bullets.length) { c.sawBullet = true; c.lastBullet = m.bullets[0]; } }
      if (m.t === 'event') c.events.push(m.text);
    });
    ws.on('error', reject);
  });
}
const send = (c, input) => c.ws.send(JSON.stringify({ t: 'input', up: false, down: false, left: false, right: false, fire: false, angle: 0, ...input }));
const find = (c, id) => c.state.players.find(p => p.id === id);
function lineBlocked(a, b, walls) {
  for (let i = 0; i <= 100; i++) {
    const x = a.x + (b.x - a.x) * i / 100, y = a.y + (b.y - a.y) * i / 100;
    if (walls.some(w => x > w.x - 5 && x < w.x + w.w + 5 && y > w.y - 5 && y < w.y + w.h + 5)) return true;
  }
  return false;
}

(async () => {
  // 這段測兩位真人玩家之間的同步，先關掉 NPC 避免干擾
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, NPC_PER_ROOM: '0', PICKUP_INTERVAL_MS: '999999' } });
  srv.stdout.on('data', d => process.stdout.write('[server] ' + d));
  let ok = true;
  const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };
  try {
    await sleep(500);
    const A = await client('Alice');
    const B = await client('Bob');
    await sleep(300);
    check(A.state.players.length === 2 && B.state.players.length === 2, '兩位玩家都在同一房間，彼此看得到');

    // 移動同步：A 依序試四個方向（可能被牆擋住），B 應看到 A 的位置改變
    let moved = 0, before, after;
    for (const dir of [{ right: true }, { left: true }, { down: true }, { up: true }]) {
      const pa = find(B, A.id); before = { x: pa.x, y: pa.y };
      send(A, dir); await sleep(600); send(A, {}); await sleep(200);
      const pb = find(B, A.id); after = { x: pb.x, y: pb.y };
      moved = Math.hypot(after.x - before.x, after.y - before.y);
      if (moved > 50) break;
    }
    check(moved > 50, `B 看到 A 移動（(${before.x},${before.y}) → (${after.x},${after.y})）`);

    // 砲台轉速：要求轉 180 度，0.2 秒後應該還沒轉到（每秒 240 度）
    send(A, { angle: 0 }); await sleep(800);
    send(A, { angle: Math.PI }); await sleep(200);
    const turned = Math.abs(find(B, A.id).angle);
    check(turned > 0.2 && turned < 2.5, `砲台有轉動速度，不會瞬間對準（0.2 秒後角度 ${turned.toFixed(2)}）`);

    // 攻擊同步：A 瞄準 B 射擊
    for (let t = 0; t < 20; t++) {
      const a = find(A, A.id), b = find(A, B.id);
      send(A, { fire: true, angle: Math.atan2(b.y - a.y, b.x - a.x) });
      await sleep(100);
    }
    // 若 A 貼著牆，子彈會立刻消失；再往四個方向各射一次
    for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      if (B.sawBullet) break;
      send(A, { fire: true, angle }); await sleep(400);
    }
    send(A, {}); await sleep(300);
    check(B.sawBullet, 'B 看得到 A 射出的子彈');
    const lb = B.lastBullet || {};
    check(Number.isFinite(lb.vx) && Number.isFinite(lb.vy) && Number.isFinite(lb.bounces), '子彈資料含速度與反彈次數（瀏覽器補畫用）');
    check(lb.owner === A.id, '子彈資料含射擊者（瀏覽器用來上色）');
    // 子彈每秒只飛 299，距離遠時要等它飛到（最多再等 5 秒）
    for (let t = 0; t < 50; t++) { const s = find(B, B.id); if (s.hp < 100 || s.deaths > 0) break; await sleep(100); }
    const bState = find(B, B.id);
    const blocked = lineBlocked(find(A, A.id), bState, A.walls);
    if (blocked) console.log('ℹ️  兩人之間有牆擋住，略過扣血檢查');
    else {
      check(bState.hp < 100 || bState.deaths > 0, `B 被擊中扣血（hp=${bState.hp}，倒下 ${bState.deaths} 次）`);
      const onB = B.hits.filter(h => h.shooter === A.id && h.target === B.id && h.dmg > 0);
      check(onB.length > 0 && Number.isFinite(onB[0].x) && onB[0].score >= 5, `畫面收到命中事件（位置、傷害、得分，共 ${onB.length} 次）`);
      const aScore = find(B, A.id).score, expected = onB.length * 5 + bState.deaths * 30;
      check(aScore === expected, `計分正確：射中 ${onB.length} 次、打倒 ${bState.deaths} 次 → ${expected} 分（伺服器 ${aScore} 分）`);
    }
    console.log('事件訊息：', B.events.join('｜'));

    // 離線同步
    A.ws.close(); await sleep(300);
    check(B.state.players.length === 1, 'A 離開後 B 只剩自己');
    B.ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();

  // 來源檢查：設定 ALLOWED_ORIGINS 後，只有允許的網頁能連線
  const PORT2 = 3997;
  const srv2 = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: PORT2, ALLOWED_ORIGINS: 'https://example.github.io' } });
  await sleep(500);
  const tryOrigin = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${PORT2}/ws`, { origin });
    ws.on('open', () => { ws.close(); resolve(true); });
    ws.on('error', () => resolve(false));
  });
  check(await tryOrigin('https://example.github.io'), '允許的來源可以連線');
  check(!(await tryOrigin('https://evil.example.com')), '不允許的來源會被拒絕');
  const health = await fetch(`http://localhost:${PORT2}/healthz`).then(r => r.text()).catch(() => '');
  check(health === 'ok', '健康檢查 /healthz 回應 ok');
  srv2.kill();

  console.log(ok ? '\n全部通過' : '\n有測試失敗');
  process.exit(ok ? 0 : 1);
})();

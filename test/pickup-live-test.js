// 道具連線測試：伺服器會在地圖上放道具、數量有上限、玩家走過去能撿到
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { circleHitsRect } = require('../public/physics.js');
const PORT = 3995;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ok = true;
const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };

(async () => {
  // 道具每 0.3 秒出現一次、不放 NPC，方便測試
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, NPC_PER_ROOM: '0', PICKUP_INTERVAL_MS: '300' } });
  try {
    await sleep(500);
    const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    let state = null, myId = null, types = null, maxSeen = 0;
    const events = [];
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name: 'Picker', room: 'pk-room' })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') { myId = m.id; types = m.pickupTypes; }
      if (m.t === 'state') { state = m; maxSeen = Math.max(maxSeen, (m.pickups || []).length); }
      if (m.t === 'event') events.push(m.text);
    });
    await sleep(2500);
    check(types && Object.keys(types).length === 10, '伺服器送來 10 種道具的說明（6 種效果 + 4 種武器）');
    check(state && state.pickups.length > 0, `地圖上出現道具（${state && state.pickups.map(k => k.type).join(', ')}）`);
    check(maxSeen <= 4, `同時最多 4 個（看到最多 ${maxSeen} 個）`);

    // 朝道具走過去，最多 12 秒
    let picked = false;
    for (let i = 0; i < 240 && !picked; i++) {
      const me = state.players.find(p => p.id === myId);
      // 每 2 秒輪流換一個目標道具，免得一直卡在同一面牆後面
      // 先挑中間沒有牆擋住的，再挑近的
      const clear = (k) => { for (let t = 0; t <= 1; t += 0.05) { const x = me.x + (k.x - me.x) * t, y = me.y + (k.y - me.y) * t; if (state.walls.some(w => circleHitsRect(x, y, 18, w))) return 0; } return 1; };
      const sorted = state.pickups.slice().sort((a, b) => (clear(b) - clear(a)) || (Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y)));
      const k = sorted[Math.floor(i / 40) % Math.max(1, sorted.length)];
      if (k) {
        const dx = k.x - me.x, dy = k.y - me.y;
        // 偶爾隨機走一下，避免被牆卡住
        const r = i % 20 < 4 ? [Math.random() - 0.5, Math.random() - 0.5] : [dx, dy];
        ws.send(JSON.stringify({ t: 'input', right: r[0] > 3 || (r[0] > 0 && i % 20 < 4), left: r[0] < -3 || (r[0] < 0 && i % 20 < 4), down: r[1] > 3 || (r[1] > 0 && i % 20 < 4), up: r[1] < -3 || (r[1] < 0 && i % 20 < 4), fire: false, angle: 0 }));
      }
      await sleep(50);
      picked = events.some(t => t.includes('撿到了'));
    }
    const me = state.players.find(p => p.id === myId);
    check(picked, `玩家走過去撿到道具（${events.find(t => t.includes('撿到了')) || '沒撿到'}）`);
    check(me && typeof me.fx === 'object', `玩家狀態帶有效果資訊（${JSON.stringify(me && me.fx)}）`);
    ws.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
  console.log(ok ? '\n道具連線測試全部通過' : '\n道具連線測試有失敗');
  process.exit(ok ? 0 : 1);
})();

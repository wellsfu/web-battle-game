// NPC 測試：真人加入後房間出現一個 NPC，它會移動、轉砲台並射擊；真人離開後房間關閉
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const PORT = 3996;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ok = true;
const check = (cond, label) => { console.log(`${cond ? '✅' : '❌'} ${label}`); if (!cond) ok = false; };

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, PICKUP_INTERVAL_MS: '999999' } });
  try {
    await sleep(500);
    const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    let state = null, myId = null, bulletRadius = null;
    const botBulletsSeen = new Set(), botPositions = [];
    let gotHit = false, scoreOk = null, botHits = 0;
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name: 'Tester', room: 'npc-room' })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') { myId = m.id; bulletRadius = m.bullet.radius; }
      if (m.t === 'state') {
        state = m;
        const bot = m.players.find(p => p.bot);
        if (bot) botPositions.push([bot.x, bot.y]);
        const meNow = m.players.find(p => p.id === myId);
        if (bot) {
          botHits += (m.hits || []).filter(h => h.shooter === bot.id && h.target === myId && h.dmg > 0).length;
          scoreOk = bot.score === botHits * 5 + (meNow ? meNow.deaths : 0) * 30;
        }
        if (meNow && (meNow.hp < 100 || meNow.deaths > 0)) gotHit = true;
        for (const b of m.bullets) if (bot && b.owner === bot.id) botBulletsSeen.add(b.id);
      }
    });
    await sleep(6000); // 讓 NPC 有時間轉向、射擊
    const bots = state.players.filter(p => p.bot);
    check(bots.length === 1, `房間裡有 1 個 NPC（${bots.map(b => b.name).join(', ')}）`);
    check(bulletRadius === 2.5, `子彈半徑縮小為 2.5（原本 5）`);
    const moved = botPositions.length > 1 && botPositions.some(([x, y]) => Math.hypot(x - botPositions[0][0], y - botPositions[0][1]) > 30);
    check(moved, 'NPC 會移動');
    check(botBulletsSeen.size > 0, `NPC 有對玩家開火（看到 ${botBulletsSeen.size} 發 NPC 子彈）`);
    check(gotHit, 'NPC 打得中站著不動的玩家');
    check(scoreOk === true, `NPC 的分數 = 射中次數 ×5 + 打倒次數 ×30（射中 ${botHits} 次）`);
    const bot = bots[0], human = state.players.find(p => p.id === myId);
    check(Math.abs(bot.r - 22.4) < 0.01 && human.r === 16, `NPC 比玩家胖 40%（半徑 ${bot.r}，玩家 ${human.r}）`);
    const steps = botPositions.slice(1).map(([x, y], i) => Math.hypot(x - botPositions[i][0], y - botPositions[i][1])).filter(d => d > 0.5).sort((a, b) => a - b);
    const mid = steps[Math.floor(steps.length * 0.5)] || 0; // 每次更新（1/30 秒）走的距離取中位數
    check(steps.length > 10 && mid <= 7.8, `NPC 移動慢 25%（每次更新走 ${mid.toFixed(1)}，玩家是 9.5）`);
    ws.close(); await sleep(300);

    // 重新加入同名房間，應該是新房間，只有 1 個 NPC（舊的已清掉）
    const ws2 = new WebSocket(`ws://localhost:${PORT}/ws`);
    let s2 = null;
    ws2.on('open', () => ws2.send(JSON.stringify({ t: 'join', name: 'Tester2', room: 'npc-room' })));
    ws2.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') s2 = m; });
    await sleep(500);
    check(s2 && s2.players.length === 2 && s2.players.filter(p => p.bot).length === 1, '真人離開後房間關閉，重新進來不會多出 NPC');
    ws2.close();
  } catch (e) { console.error(e); ok = false; }
  srv.kill();
  console.log(ok ? '\nNPC 測試全部通過' : '\nNPC 測試有失敗');
  process.exit(ok ? 0 : 1);
})();

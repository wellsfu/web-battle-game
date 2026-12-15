// 瀏覽器端煙霧測試：本機預測移動、其他玩家內插、音效觸發
const fs = require('fs'), vm = require('vm'), path = require('path');
const dir = process.argv[2] || path.join(__dirname, '..', 'public');
const any = () => new Proxy(function () {}, { get: (t, k) => k === 'then' ? undefined : (k in t ? t[k] : any()), apply: () => any(), set: (t, k, v) => { t[k] = v; return true; } });
const ctx = any();
let submitCb = null, rafCb = null, sock = null, now = 0;
const listeners = {};
const els = {};
const el = id => ({ addEventListener: (ev, cb) => { if (id === 'join' && ev === 'submit') submitCb = cb; (els[id].ls ||= {})[ev] = cb; }, getContext: () => ctx, width: 960, height: 600, value: '', focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 600 }), innerHTML: '', textContent: '' });
const sent = [];
class FakeWS { constructor(url) { this.url = url; this.readyState = 1; sock = this; } send(d) { sent.push(JSON.parse(d)); } close() {} }
let oscCount = 0, ctxState = 'running';
class FakeAC { constructor() { this.state = ctxState; this.currentTime = 0; this.sampleRate = 8000; this.destination = any(); }
  createGain() { return { gain: any(), connect() {}, disconnect() {} }; }
  createOscillator() { oscCount++; return { type: '', frequency: any(), connect() {}, start() {}, stop() {} }; }
  createBufferSource() { oscCount++; return { buffer: null, connect() {}, start() {}, stop() {} }; }
  createBiquadFilter() { return { type: '', Q: {}, frequency: any(), connect() {} }; }
  createBuffer(c, n) { return { getChannelData: () => new Float32Array(n) }; }
  resume() {} }
const store = {};
const win = { document: { getElementById: id => (els[id] ||= el(id)), activeElement: null }, location: { protocol: 'https:', host: 'x', hostname: 'x', search: '' }, performance: { now: () => now },
  requestAnimationFrame: cb => { rafCb = cb; }, addEventListener: (ev, cb) => { (listeners[ev] ||= []).push(cb); }, setInterval() {}, setTimeout: (f) => 0, WebSocket: FakeWS, console, URLSearchParams,
  AudioContext: FakeAC, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } } };
win.window = win; vm.createContext(win);
for (const f of ['physics.js', 'names.js', 'predict.js', 'sound.js', 'client.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), win, { filename: f });
const ev = (type, extra = {}) => (listeners[type] || []).forEach(cb => cb({ preventDefault() {}, ...extra }));
const get = (expr) => vm.runInContext(expr, win);
let ok = true; const check = (c, m) => { console.log((c ? '✅ ' : '❌ ') + m); if (!c) ok = false; };
submitCb({ preventDefault() {} });
sock.onopen && sock.onopen();
check(sent.some(m => m.t === 'ping'), '連上後會送 ping 量延遲');
sock.onmessage({ data: JSON.stringify({ t: 'welcome', id: 1, room: 'lobby', world: { w: 960, h: 600 }, walls: [], playerRadius: 16, maxHp: 100, bullet: { radius: 2.5, maxBounces: 2 }, pickupTypes: {}, pickupRadius: 12, zoneDps: 10, moveSpeed: 286, speedMult: 1.6 }) });
sock.onmessage({ data: JSON.stringify({ t: 'pong', ct: now - 80 }) });
const walls = [{ id: 0, x: 600, y: 0, w: 40, h: 600, b: 0, hp: 0, max: 0 }];
let bid = 1;
const st = (meX, otherX, bullets = [], hits = []) => ({ t: 'state', round: { n: 1, phase: 'play', left: 90, shrinkIn: 0, zone: { x: 480, y: 300, r: 900, r1: 110 }, results: null }, walls, broken: [],
  players: [{ id: 1, name: 'A', color: '#f00', x: meX, y: 300, angle: 0, hp: 100, alive: true, kills: 0, deaths: 0, score: 0, fx: {}, wp: null },
            { id: 2, name: 'B', color: '#0f0', x: otherX, y: 100, angle: 0, hp: 100, alive: true, kills: 0, deaths: 0, score: 0, fx: {}, wp: null }],
  bullets, hits, beams: [], booms: [], pickups: [] });
sock.onmessage({ data: JSON.stringify(st(100, 100, [{ id: 99, owner: 2, k: 'b', r: 2.5, mb: 2, x: 0, y: 0, vx: 1, vy: 0, bounces: 0 }])) });
now += 16; rafCb();
const o0 = oscCount;
check(o0 === 0, '剛加入時畫面上原本就有的子彈不出聲');
ev('keydown'); // 解鎖音效
ev('keydown', { code: 'KeyD' });
now += 16; rafCb();
const x1 = get('pred.x');
check(x1 > 100, `按下 D 的下一個畫面就往右動（${(x1 - 100).toFixed(1)}）`);
for (let i = 0; i < 20; i++) { now += 16; rafCb(); }
ev('keyup', { code: 'KeyD' });
now += 16; rafCb();
const xr = get('pred.x');
for (let i = 0; i < 10; i++) { now += 16; rafCb(); }
check(Math.abs(get('pred.x') - xr) < 0.01, '放開後立刻停住（伺服器還沒回報時也不滑）');
check(get('shown.get(1).x') === get('pred.x'), '畫面上自己的坦克用本機算的位置');
// 其他玩家：兩筆之間內插、停住不衝過頭
sock.onmessage({ data: JSON.stringify(st(100, 130)) });
now += 33; sock.onmessage({ data: JSON.stringify(st(100, 160)) });
now += 33; sock.onmessage({ data: JSON.stringify(st(100, 160)) });
now += 16; rafCb();
const ox = get('shown.get(2).x');
check(ox > 100 && ox <= 160, `其他玩家在收到的位置之間內插（${ox.toFixed(1)}）`);
for (let i = 0; i < 10; i++) { now += 16; rafCb(); }
check(get('shown.get(2).x') === 160, '其他玩家停下就停在 160，不衝過頭');
// 音效
const o1 = oscCount;
sock.onmessage({ data: JSON.stringify(st(100, 160, [{ id: 100, owner: 1, k: 'b', r: 2.5, mb: 2, x: 120, y: 300, vx: 419, vy: 0, bounces: 0 }])) });
check(oscCount > o1, '自己射出新子彈會出聲');
const o2 = oscCount;
sock.onmessage({ data: JSON.stringify(st(100, 160, [{ id: 100, owner: 1, k: 'b', r: 2.5, mb: 2, x: 130, y: 300, vx: 419, vy: 0, bounces: 0 }])) });
check(oscCount === o2, '同一顆子彈不會重複出聲');
const o3 = oscCount;
sock.onmessage({ data: JSON.stringify(st(100, 160, [], [{ x: 160, y: 100, target: 2, shooter: 1, dmg: 20, blocked: false, kill: false, score: 5 }])) });
const dealt = oscCount - o3;
const o4 = oscCount;
sock.onmessage({ data: JSON.stringify(st(100, 160, [], [{ x: 100, y: 300, target: 1, shooter: 2, dmg: 20, blocked: false, kill: false, score: 5 }])) });
const taken = oscCount - o4;
check(dealt > 0 && taken > 0 && dealt !== taken, `打中別人（${dealt} 個音）和被打中（${taken} 個音）都有聲音，而且不一樣`);
listeners.keydown.forEach(cb => cb({ code: 'KeyM', preventDefault() {} }));
check(store['battle.mute'] === '1' && els.mute.textContent === '🔇', '按 M 靜音，按鈕變 🔇，瀏覽器記住');
const o5 = oscCount;
sock.onmessage({ data: JSON.stringify(st(100, 160, [{ id: 101, owner: 1, k: 'p', r: 2, mb: 0, x: 120, y: 300, vx: 419, vy: 0, bounces: 0 }])) });
check(oscCount === o5, '靜音時不出聲');
console.log(ok ? '\n瀏覽器端測試全部通過' : '\n瀏覽器端測試有失敗');
process.exit(ok ? 0 : 1);

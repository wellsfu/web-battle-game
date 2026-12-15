// 音效：全部用瀏覽器的 Web Audio 即時合成，不需要音效檔。
// 自己的聲音比較大聲；別人的射擊比較小聲，離得越遠越小。同一種聲音有最短間隔，連射時不會吵成一團。
(function (root) {
  let ctx = null, master = null, muted = false;
  const lastAt = new Map();
  let voices = 0;
  const MAX_VOICES = 14;
  try { muted = localStorage.getItem('battle.mute') === '1'; } catch { /* 無痕模式等 */ }

  // 瀏覽器規定要等使用者點擊或按鍵後才能出聲
  function unlock() {
    if (!ctx) {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = muted ? 0 : 0.35; master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
  }

  function setMuted(m) {
    muted = m;
    try { localStorage.setItem('battle.mute', m ? '1' : '0'); } catch { /* 忽略 */ }
    if (master) master.gain.value = m ? 0 : 0.35;
  }

  // 同一個 key 在 gapMs 內只響一次
  function allow(key, gapMs) {
    if (!ctx || muted || ctx.state !== 'running' || voices >= MAX_VOICES) return false;
    const now = ctx.currentTime * 1000;
    if (now - (lastAt.get(key) || -1e9) < gapMs) return false;
    lastAt.set(key, now);
    return true;
  }

  function envGain(vol, attack, dur) {
    const g = ctx.createGain(), t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(master);
    voices++; setTimeout(() => { voices--; g.disconnect(); }, dur * 1000 + 50);
    return g;
  }

  // 音調滑音：type 波形，從 f1 滑到 f2
  function tone(type, f1, f2, dur, vol, attack = 0.005) {
    const o = ctx.createOscillator(), t = ctx.currentTime;
    o.type = type;
    o.frequency.setValueAtTime(f1, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
    o.connect(envGain(vol, attack, dur));
    o.start(t); o.stop(t + dur + 0.02);
  }

  let noiseBuf = null;
  // 雜訊，經過濾波器（爆炸、散彈、火焰用）
  function noise(filterType, f1, f2, dur, vol, attack = 0.005, q = 1) {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), t = ctx.currentTime;
    src.buffer = noiseBuf;
    f.type = filterType; f.Q.value = q;
    f.frequency.setValueAtTime(f1, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
    src.connect(f); f.connect(envGain(vol, attack, dur));
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
  }

  // 射擊。kind：b 一般子彈、p 散彈、m 飛彈、f 火焰、laser 雷射。vol：自己 1，別人依距離變小
  function fire(kind, owner, vol) {
    if (!allow(`fire:${kind}:${owner}`, { b: 60, p: 120, m: 150, f: 110, laser: 150 }[kind] || 80)) return;
    if (kind === 'b') { tone('square', 920, 380, 0.07, 0.22 * vol); noise('highpass', 3000, 1500, 0.04, 0.08 * vol); }
    else if (kind === 'p') { noise('lowpass', 2600, 300, 0.16, 0.5 * vol); tone('triangle', 180, 70, 0.12, 0.25 * vol); }
    else if (kind === 'm') { tone('sawtooth', 160, 520, 0.28, 0.16 * vol, 0.03); noise('bandpass', 600, 2200, 0.3, 0.18 * vol, 0.03, 2); }
    else if (kind === 'f') noise('bandpass', 900, 500, 0.13, 0.22 * vol, 0.02, 0.8);
    else if (kind === 'laser') { tone('sawtooth', 1800, 260, 0.22, 0.14 * vol); tone('sine', 2400, 400, 0.22, 0.12 * vol); }
  }

  // 自己打中別人：清脆的「叮」；打倒：往上的兩個音
  function hitDealt(kill) {
    if (!allow(kill ? 'kill' : 'dealt', kill ? 150 : 70)) return;
    if (kill) {
      tone('triangle', 660, 660, 0.12, 0.3);
      setTimeout(() => { if (ctx && !muted) tone('triangle', 990, 990, 0.22, 0.3); }, 90);
    } else tone('triangle', 1500, 1300, 0.07, 0.28);
  }

  // 自己被打中：低沉的「咚」；被打倒：往下沉的聲音；護盾擋下：金屬聲
  function hitTaken(kill, blocked) {
    if (blocked) { if (allow('blocked', 120)) tone('sine', 2200, 1900, 0.18, 0.15); return; }
    if (!allow(kill ? 'died' : 'taken', kill ? 300 : 90)) return;
    if (kill) { tone('sawtooth', 300, 50, 0.6, 0.25, 0.01); noise('lowpass', 900, 100, 0.5, 0.3); }
    else { tone('sine', 170, 60, 0.16, 0.45); noise('lowpass', 1200, 200, 0.1, 0.25); }
  }

  // 爆炸（飛彈）與牆碎掉
  function boom(kind, vol) {
    if (!allow(`boom:${kind}`, 80)) return;
    if (kind === 'wall') noise('lowpass', 1800, 200, 0.3, 0.35 * vol);
    else { noise('lowpass', 1200, 60, 0.45, 0.55 * vol); tone('sine', 110, 40, 0.4, 0.4 * vol); }
  }

  const api = { unlock, setMuted, isMuted: () => muted, fire, hitDealt, hitTaken, boom };
  root.Sfx = api;
})(this);

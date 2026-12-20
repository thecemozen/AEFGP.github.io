/* TikTok Live – "1 mi 2 mi?" quiz oyunu
 * İzleyiciler sohbete 1 / 2 (ya da A / B) yazar, karakterleri seçtikleri tarafa yürür.
 * Süre bitince yanlış tarafın zemini açılır, oradakiler düşer.
 */
(() => {
  'use strict';

  // ---------- Ayarlar ----------
  const params = new URLSearchParams(location.search);
  const CFG = {
    questionTime: +(params.get('sure') || localStorage.getItem('tq_time') || 20),
    revealTime: 6,
    introTime: 2.2,
    inactiveRounds: 6,          // bu kadar tur cevap vermeyen sahneden çıkar
    maxOnStage: 160,
  };

  const W = 1080, H = 1920;
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  // Platform geometrisi (sözde 3B)
  const PLAT = { x: 540, y: 1340, rx: 485, ry: 270, depth: 54 };
  const ZONES = {
    a: { x: 305, y: 1255, rx: 170, ry: 98, color: '#ef2d56', dark: '#a8143a', label: '1' },
    b: { x: 775, y: 1255, rx: 170, ry: 98, color: '#2d5bef', dark: '#1532a8', label: '2' },
  };
  const NEUTRAL = { x: 540, y: 1480, rx: 250, ry: 60 };

  const NAMES_TR = ['Ayşe','Mehmet','Zeynep','Can','Elif','Burak','Deniz','Ece','Emre','Selin','Kerem','Derya','Mert','Özge','Arda','Ceren','Osman','Arzu','Demir','Sarp','Yusuf','Irmak','Kaan','Defne','Efe','Nisa','Onur','Melis','Tuna','Begüm'];
  const SHIRTS = ['#ff595e','#ffca3a','#8ac926','#1982c4','#6a4c93','#ff924c','#52a675','#f15bb5','#00bbf9','#9b5de5','#fee440','#00f5d4'];
  const SKINS = ['#ffdbac','#f1c27d','#e0ac69','#c68642','#8d5524'];
  const HAIRS = ['#2b1d0e','#4a2c10','#a0522d','#e6c35c','#111','#7b3f00','#c0392b'];

  // ---------- Durum ----------
  const state = {
    phase: 'idle',      // idle | intro | question | reveal
    t: 0,               // fazda geçen süre
    paused: false,
    qIndex: 0,
    qNumber: 0,
    order: [],
    q: null,
    players: new Map(), // id -> player
    particles: [],
    toasts: [],
    lastResult: null,
    connected: false,
  };

  // ---------- Yardımcılar ----------
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = arr => arr[(Math.random() * arr.length) | 0];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const hash = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
  function inEllipse(x, y, e, pad = 1) {
    const dx = (x - e.x) / (e.rx * pad), dy = (y - e.y) / (e.ry * pad);
    return dx * dx + dy * dy <= 1;
  }
  function randomPointIn(e, pad = 0.78) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * pad;
    return { x: e.x + Math.cos(a) * e.rx * r, y: e.y + Math.sin(a) * e.ry * r };
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  const imgCache = new Map();
  function getImg(src) {
    if (!src) return null;
    if (!imgCache.has(src)) {
      const im = new Image();
      im.referrerPolicy = 'no-referrer';
      im.src = src;
      imgCache.set(src, im);
    }
    const im = imgCache.get(src);
    return im.complete && im.naturalWidth ? im : null;
  }
  const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  const UI_FONT = '"Baloo 2","Fredoka","Arial Rounded MT Bold","Segoe UI",system-ui,sans-serif';

  // ---------- Ses (WebAudio, dosya gerektirmez) ----------
  let actx = null;
  function beep(freq, dur = 0.12, type = 'sine', vol = 0.15, slide = 0) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = type; o.frequency.value = freq;
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), actx.currentTime + dur);
      g.gain.setValueAtTime(vol, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      o.connect(g).connect(actx.destination);
      o.start(); o.stop(actx.currentTime + dur);
    } catch (e) { /* ses yoksa sorun değil */ }
  }
  const SFX = {
    tick: () => beep(880, 0.06, 'square', 0.06),
    join: () => beep(660, 0.08, 'triangle', 0.05),
    fall: () => beep(500, 0.7, 'sawtooth', 0.08, -420),
    win: () => { beep(523, 0.12, 'triangle'); setTimeout(() => beep(659, 0.12, 'triangle'), 110); setTimeout(() => beep(784, 0.25, 'triangle'), 220); },
    gift: () => { beep(988, 0.1, 'sine', 0.1); setTimeout(() => beep(1319, 0.2, 'sine', 0.1), 90); },
  };

  // ---------- Arka plan (kendi desenimiz: hücreli doku) ----------
  const bg = document.createElement('canvas');
  bg.width = W; bg.height = H;
  (function buildBackground() {
    const b = bg.getContext('2d');
    const cell = 84, cols = Math.ceil(W / cell) + 2, rows = Math.ceil(H / cell) + 2;
    const pts = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++)
      pts.push([(i - 0.5 + Math.random()) * cell, (j - 0.5 + Math.random()) * cell, Math.random()]);
    const img = b.createImageData(W, H), d = img.data;
    for (let y = 0; y < H; y++) {
      const gj = Math.floor(y / cell) + 1;
      for (let x = 0; x < W; x++) {
        const gi = Math.floor(x / cell) + 1;
        let d1 = 1e9, d2 = 1e9, best = null;
        for (let jj = gj - 1; jj <= gj + 1; jj++) for (let ii = gi - 1; ii <= gi + 1; ii++) {
          const p = pts[jj * cols + ii]; if (!p) continue;
          const dx = p[0] - x, dy = p[1] - y, dd = dx * dx + dy * dy;
          if (dd < d1) { d2 = d1; d1 = dd; best = p; } else if (dd < d2) d2 = dd;
        }
        const edge = Math.sqrt(d2) - Math.sqrt(d1);
        const k = (y * W + x) * 4;
        if (edge < 7) { d[k] = 236; d[k + 1] = 250; d[k + 2] = 255; }
        else { const s = best[2] * 18; d[k] = 52 + s; d[k + 1] = 178 + s * 0.6; d[k + 2] = 226 + s * 0.2; }
        d[k + 3] = 255;
      }
    }
    b.putImageData(img, 0, 0);
    const g = b.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(10,30,80,0.25)'); g.addColorStop(0.5, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(10,30,80,0.3)');
    b.fillStyle = g; b.fillRect(0, 0, W, H);
  })();

  // ---------- Oyuncular ----------
  function makePlayer(id, name, avatar) {
    const h = hash(id);
    const p0 = randomPointIn(NEUTRAL, 0.95);
    return {
      id, name: name || id, avatar: avatar || null,
      x: p0.x, y: p0.y - 600, tx: p0.x, ty: p0.y, z: 600, vz: 0, // z: havadan iniş
      shirt: SHIRTS[h % SHIRTS.length], skin: SKINS[(h >> 3) % SKINS.length], hair: HAIRS[(h >> 6) % HAIRS.length],
      answer: null, score: 0, streak: 0, best: 0, shield: 0, gifts: 0,
      falling: false, fallT: 0, fallZone: null, gone: false,
      walk: Math.random() * 10, idleRounds: 0, bubble: null, bubbleT: 0, joinedAt: performance.now(),
    };
  }
  function getPlayer(user) {
    let p = state.players.get(user.id);
    if (!p) {
      p = makePlayer(user.id, user.name, user.avatar);
      p.y = p.ty; // ayak noktası hedefte, z ile havadan düşer
      state.players.set(user.id, p);
      SFX.join();
    } else {
      if (user.name) p.name = user.name;
      if (user.avatar) p.avatar = user.avatar;
    }
    return p;
  }
  function onStageCount() { let n = 0; for (const p of state.players.values()) if (!p.gone) n++; return n; }

  function respawn(p) {
    const pt = randomPointIn(NEUTRAL, 0.95);
    p.falling = false; p.fallT = 0; p.fallZone = null; p.gone = false;
    p.x = p.tx = pt.x; p.y = p.ty = pt.y; p.z = 700; p.vz = 0;
  }

  // ---------- Girdi: sohbet / hediye ----------
  function parseAnswer(text) {
    const t = String(text || '').trim().toLocaleLowerCase('tr');
    if (!t) return null;
    if (/^(1|a|bir|sol|1️⃣)(\b|$|[\s!.?])/u.test(t) || t === '1' || t === 'a') return 'a';
    if (/^(2|b|iki|sağ|sag|2️⃣)(\b|$|[\s!.?])/u.test(t) || t === '2' || t === 'b') return 'b';
    return null;
  }

  function handleChat(user, text) {
    const ans = parseAnswer(text);
    const t = String(text || '').trim().toLocaleLowerCase('tr');
    if (!ans) {
      if (t === 'katıl' || t === 'katil' || t === 'join') {
        const p = getPlayer(user);
        if (p.gone) respawn(p);
        p.idleRounds = 0;
      }
      return;
    }
    const p = getPlayer(user);
    p.idleRounds = 0;
    if (p.gone) respawn(p);
    if (state.phase !== 'question' && state.phase !== 'intro') { p.bubble = '⏳'; p.bubbleT = 1.2; return; }
    if (p.falling) return;
    if (p.answer !== ans) {
      p.answer = ans;
      const pt = randomPointIn(ZONES[ans]);
      p.tx = pt.x; p.ty = pt.y;
    }
    p.bubble = ZONES[ans].label; p.bubbleT = 1.2;
  }

  function handleGift(user, gift) {
    const p = getPlayer(user);
    if (p.gone) respawn(p);
    p.idleRounds = 0;
    const count = Math.max(1, gift.count || 1);
    p.shield = Math.min(9, p.shield + count);
    p.gifts += count;
    toast(`🎁 ${p.name}: ${gift.name || 'hediye'}${count > 1 ? ' x' + count : ''} → 🛡️ kalkan`);
    SFX.gift();
    burst(p.x, p.y - 70 * scaleAt(p.y), ['#ffd166', '#06d6a0', '#ef476f', '#ffffff'], 30);
  }

  function handleLike(user) {
    // İstersen beğenilerle de bir şey yap: şimdilik sadece küçük kalp.
    const p = state.players.get(user.id);
    if (p && !p.gone && !p.falling) { p.bubble = '❤️'; p.bubbleT = 0.8; }
  }

  function toast(text) { state.toasts.push({ text, t: 0 }); if (state.toasts.length > 4) state.toasts.shift(); }

  // ---------- Soru akışı ----------
  function shuffleOrder() {
    state.order = QUESTIONS.map((_, i) => i).sort(() => Math.random() - 0.5);
    state.qIndex = 0;
  }
  function nextQuestion() {
    if (!state.order.length || state.qIndex >= state.order.length) shuffleOrder();
    state.q = QUESTIONS[state.order[state.qIndex++]];
    state.qNumber++;
    state.phase = 'intro'; state.t = 0; state.lastResult = null;
    for (const p of state.players.values()) {
      if (p.falling || p.fallZone) respawn(p);
      if (!p.gone && p.answer === null) p.idleRounds++;
      p.answer = null;
      if (p.idleRounds >= CFG.inactiveRounds) p.gone = true;
    }
    // Sahne çok kalabalıksa en eski pasifleri çıkar
    let n = onStageCount();
    if (n > CFG.maxOnStage) {
      const list = [...state.players.values()].filter(p => !p.gone).sort((a, b) => b.idleRounds - a.idleRounds);
      for (const p of list) { if (n <= CFG.maxOnStage) break; p.gone = true; n--; }
    }
  }
  function startReveal() {
    state.phase = 'reveal'; state.t = 0;
    const correct = state.q.correct, wrong = correct === 'a' ? 'b' : 'a';
    let right = 0, lost = 0, saved = 0;
    for (const p of state.players.values()) {
      if (p.gone) continue;
      if (p.answer === correct) {
        p.streak++; p.best = Math.max(p.best, p.streak);
        p.score += 1 + (p.streak >= 3 ? 1 : 0); // 3+ seride bonus
        right++;
      } else if (p.answer === wrong) {
        if (p.shield > 0) { p.shield--; saved++; p.bubble = '🛡️'; p.bubbleT = 2; }
        else { p.streak = 0; p.falling = true; p.fallT = -rand(0.35, 0.7); p.fallZone = wrong; lost++; }
      }
    }
    state.lastResult = { correct, wrong, right, lost, saved };
    setTimeout(() => { if (lost) SFX.fall(); }, 380);
    setTimeout(() => { SFX.win(); const z = ZONES[correct]; burst(z.x, z.y - 40, ['#ffd166', '#06d6a0', '#ffffff', '#ef476f', '#118ab2'], 70); }, 450);
  }

  // ---------- Parçacıklar ----------
  function burst(x, y, colors, n) {
    for (let i = 0; i < n; i++) state.particles.push({
      x, y, vx: rand(-420, 420), vy: rand(-900, -250), r: rand(5, 11), c: pick(colors), life: rand(1, 1.8), t: 0, rot: rand(0, 6),
    });
  }

  // ---------- Güncelleme ----------
  function update(dt) {
    if (!state.paused) {
      state.t += dt;
      if (state.phase === 'intro' && state.t >= CFG.introTime) { state.phase = 'question'; state.t = 0; }
      else if (state.phase === 'question') {
        const left = CFG.questionTime - state.t;
        const sec = Math.ceil(left);
        if (left <= 5 && sec !== state._lastTick && sec > 0) { state._lastTick = sec; SFX.tick(); }
        if (left <= 0) startReveal();
      } else if (state.phase === 'reveal' && state.t >= CFG.revealTime) nextQuestion();
    }

    for (const p of state.players.values()) {
      if (p.gone) continue;
      if (p.z > 0 || p.vz) { p.vz -= 2600 * dt; p.z = Math.max(0, p.z + p.vz * dt); if (p.z === 0) p.vz = 0; }
      if (p.falling) {
        p.fallT += dt;
        continue;
      }
      const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy);
      const speed = 330;
      if (d > 2) {
        const s = Math.min(d, speed * dt);
        p.x += dx / d * s; p.y += dy / d * s; p.walk += dt * 14;
      } else p.walk = 0;
      if (p.bubbleT > 0) p.bubbleT -= dt;
    }
    state.particles = state.particles.filter(q => {
      q.t += dt; q.vy += 1500 * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.rot += dt * 8;
      return q.t < q.life;
    });
    state.toasts.forEach(t => t.t += dt);
    state.toasts = state.toasts.filter(t => t.t < 5);
  }

  // ---------- Çizim ----------
  function scaleAt(y) { return clamp(0.78 + (y - 1060) / 560 * 0.42, 0.7, 1.25); }

  function drawPlatform(holeK) {
    // yan yüz
    ctx.fillStyle = '#b9cbe6';
    ctx.beginPath();
    ctx.ellipse(PLAT.x, PLAT.y + PLAT.depth, PLAT.rx, PLAT.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(PLAT.x - PLAT.rx, PLAT.y, PLAT.rx * 2, PLAT.depth);
    // üst yüz
    const g = ctx.createRadialGradient(PLAT.x, PLAT.y - 80, 50, PLAT.x, PLAT.y, PLAT.rx);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#e9f0fa');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(PLAT.x, PLAT.y, PLAT.rx, PLAT.ry, 0, 0, Math.PI * 2); ctx.fill();

    for (const key of ['a', 'b']) {
      const z = ZONES[key];
      const isHole = state.phase === 'reveal' && state.lastResult && state.lastResult.wrong === key;
      const k = isHole ? holeK : 0;
      // renkli daire
      ctx.fillStyle = z.color;
      ctx.beginPath(); ctx.ellipse(z.x, z.y, z.rx, z.ry, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.ellipse(z.x, z.y, z.rx - 10, z.ry - 7, 0, 0, Math.PI * 2); ctx.stroke();
      // zemindeki rakam
      ctx.save();
      ctx.translate(z.x, z.y); ctx.scale(1, z.ry / z.rx);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = `900 190px ${UI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(z.label, 0, 10);
      ctx.restore();
      if (k > 0) {
        // açılan delik: içi arka plan + gölge
        ctx.save();
        ctx.beginPath(); ctx.ellipse(z.x, z.y, z.rx * k, z.ry * k, 0, 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(bg, 0, 0);
        const hg = ctx.createLinearGradient(0, z.y - z.ry, 0, z.y + z.ry);
        hg.addColorStop(0, 'rgba(0,0,0,0.65)'); hg.addColorStop(0.45, 'rgba(0,0,0,0.15)'); hg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = hg; ctx.fillRect(z.x - z.rx, z.y - z.ry, z.rx * 2, z.ry * 2);
        ctx.restore();
        // kalan kenar halkası
        ctx.strokeStyle = z.color; ctx.lineWidth = 16 * (1 - k * 0.5);
        ctx.beginPath(); ctx.ellipse(z.x, z.y, z.rx - 6, z.ry - 4, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }

  function drawAvatar(p) {
    const s = scaleAt(p.y);
    const bob = p.walk ? Math.abs(Math.sin(p.walk)) * 6 : 0;
    let fx = 0, fy = 0, alpha = 1, fs = 1;
    if (p.falling && p.fallT > 0) {
      const t = p.fallT;
      fy = 900 * t * t; fs = Math.max(0.2, 1 - t * 0.6); alpha = clamp(1.6 - t, 0, 1);
      fx = Math.sin(t * 20 + p.x) * 4;
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(p.x + fx, p.y + fy - p.z);
    ctx.scale(s * fs, s * fs);
    // gölge
    if (!p.falling) {
      ctx.save(); ctx.translate(0, p.z / (s * fs)); ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.beginPath(); ctx.ellipse(0, 0, 24, 8, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    ctx.translate(0, -bob);
    // bacaklar
    const leg = p.walk ? Math.sin(p.walk) * 6 : 0;
    ctx.fillStyle = '#2d3142';
    roundRect(-13 + leg * 0.3, -18, 10, 18, 4); ctx.fill();
    roundRect(3 - leg * 0.3, -18, 10, 18, 4); ctx.fill();
    // gövde
    ctx.fillStyle = p.shirt;
    roundRect(-20, -50, 40, 36, 12); ctx.fill();
    // kollar
    ctx.fillStyle = p.skin;
    ctx.beginPath(); ctx.ellipse(-22, -32 + leg * 0.4, 6, 9, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(22, -32 - leg * 0.4, 6, 9, 0, 0, Math.PI * 2); ctx.fill();
    // kafa
    const im = getImg(p.avatar);
    ctx.save();
    ctx.beginPath(); ctx.arc(0, -76, 27, 0, Math.PI * 2); ctx.closePath();
    if (im) {
      ctx.clip(); ctx.drawImage(im, -27, -103, 54, 54);
    } else {
      ctx.fillStyle = p.skin; ctx.fill();
      ctx.clip();
      ctx.fillStyle = p.hair;
      ctx.beginPath(); ctx.ellipse(0, -96, 32, 20, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#222';
      ctx.beginPath(); ctx.arc(-9, -74, 3.4, 0, Math.PI * 2); ctx.arc(9, -74, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#7a3b2e'; ctx.lineWidth = 2.5;
      ctx.beginPath();
      if (p.falling) ctx.arc(0, -60, 5, 0, Math.PI * 2); else ctx.arc(0, -66, 6, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, -76, 27, 0, Math.PI * 2); ctx.stroke();
    // kalkan
    if (p.shield > 0) {
      ctx.strokeStyle = 'rgba(80,200,255,0.85)'; ctx.lineWidth = 4;
      ctx.fillStyle = 'rgba(80,200,255,0.12)';
      ctx.beginPath(); ctx.ellipse(0, -52, 40, 62, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // isim etiketi
    const name = p.name.length > 12 ? p.name.slice(0, 11) + '…' : p.name;
    ctx.font = `700 20px ${UI_FONT}`;
    const tw = ctx.measureText(name).width + 18;
    ctx.fillStyle = '#ffe66d'; ctx.strokeStyle = '#e0a800'; ctx.lineWidth = 2;
    roundRect(-tw / 2, -138, tw, 28, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#3a2a00'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(name, 0, -123);
    if (p.crown) { ctx.font = `30px ${EMOJI_FONT}`; ctx.fillText('👑', 0, -158); }
    // konuşma balonu
    if (p.bubbleT > 0 && p.bubble) {
      const a = clamp(p.bubbleT * 2, 0, 1);
      ctx.globalAlpha = alpha * a;
      ctx.fillStyle = '#fff';
      roundRect(24, -150, 46, 40, 12); ctx.fill();
      ctx.beginPath(); ctx.moveTo(30, -112); ctx.lineTo(24, -100); ctx.lineTo(42, -112); ctx.fill();
      ctx.fillStyle = p.bubble === '1' ? ZONES.a.color : p.bubble === '2' ? ZONES.b.color : '#333';
      ctx.font = `900 26px ${UI_FONT}, ${EMOJI_FONT}`;
      ctx.fillText(p.bubble, 47, -129);
    }
    ctx.restore();
  }

  function drawVisual(v, x, y, w, h, zoomK) {
    // zoomK: 0 = tam yakın çekim, 1 = tamamen uzaklaşmış
    ctx.save();
    roundRect(x, y, w, h, 18); ctx.clip();
    ctx.fillStyle = '#f4f7fb'; ctx.fillRect(x, y, w, h);
    const zoom = v.zoom ? v.zoom + (1 - v.zoom) * ease(zoomK) : 1;
    const fx = v.fx ?? 0.5, fy = v.fy ?? 0.5;
    if (v.img) {
      const im = getImg(v.img);
      if (im) {
        const base = Math.max(w / im.naturalWidth, h / im.naturalHeight);
        const sw = im.naturalWidth * base * zoom, sh = im.naturalHeight * base * zoom;
        const off = v.zoom ? (1 - ease(zoomK)) : 0;
        const cx = x + w / 2 - (fx - 0.5) * sw * off;
        const cy = y + h / 2 - (fy - 0.5) * sh * off;
        ctx.drawImage(im, cx - sw / 2, cy - sh / 2, sw, sh);
      }
    } else if (v.emoji) {
      const size = Math.min(w, h) * 0.78 * zoom;
      const off = v.zoom ? (1 - ease(zoomK)) : 0;
      ctx.font = `${size}px ${EMOJI_FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(v.emoji, x + w / 2 - (fx - 0.5) * size * off, y + h / 2 + size * 0.04 - (fy - 0.5) * size * off);
    } else if (v.text) {
      ctx.fillStyle = '#23305e';
      let size = h * 0.42;
      ctx.font = `900 ${size}px ${UI_FONT}, ${EMOJI_FONT}`;
      while (ctx.measureText(v.text).width > w * 0.9 && size > 20) { size -= 6; ctx.font = `900 ${size}px ${UI_FONT}, ${EMOJI_FONT}`; }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(v.text, x + w / 2, y + h / 2);
    }
    ctx.restore();
  }

  function wrapText(text, maxW) {
    const words = text.split(' '); const lines = []; let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line); return lines;
  }

  function outlinedText(text, x, y, fill, stroke, lw) {
    ctx.lineJoin = 'round'; ctx.lineWidth = lw; ctx.strokeStyle = stroke;
    ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y);
  }

  function drawQuestionCard() {
    const q = state.q; if (!q) return;
    const k = state.phase === 'intro' ? ease(state.t / 0.6) : 1;
    ctx.save();
    ctx.translate(0, (1 - k) * -700);
    // ana kart
    const x = 120, y = 230, w = 840, h = 590;
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; roundRect(x + 8, y + 12, w, h, 34); ctx.fill();
    ctx.fillStyle = '#fffdf6'; ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 10;
    roundRect(x, y, w, h, 34); ctx.fill(); ctx.stroke();
    // başlık
    ctx.font = `900 54px ${UI_FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines = wrapText(q.q, w - 70);
    lines.slice(0, 2).forEach((ln, i) => outlinedText(ln, 540, y + 62 + i * 58 - (lines.length > 1 ? 20 : 0), '#ffe600', '#1b1b3a', 11));
    const vy = y + (lines.length > 1 ? 140 : 110);
    const zoomK = state.phase === 'reveal' ? clamp((state.t - 0.6) / 1.4, 0, 1) : 0;
    drawVisual(q.visual || {}, x + 60, vy, w - 120, y + h - 30 - vy, zoomK);
    ctx.restore();

    // seçenek kartları
    ['a', 'b'].forEach((key, i) => {
      const opt = q[key]; const z = ZONES[key];
      const kk = state.phase === 'intro' ? ease((state.t - 0.3 - i * 0.15) / 0.5) : 1;
      const cx = i === 0 ? 235 : 845, cy = 905;
      const isRight = state.phase === 'reveal' && state.t > 0.3 && q.correct === key;
      const isWrong = state.phase === 'reveal' && state.t > 0.3 && q.correct !== key;
      const pulse = isRight ? 1 + Math.sin(state.t * 8) * 0.03 : 1;
      ctx.save();
      ctx.translate(cx, cy + (1 - kk) * 500);
      ctx.rotate((i === 0 ? -4 : 4) * Math.PI / 180);
      ctx.scale(pulse * kk, pulse * kk);
      if (isWrong) ctx.globalAlpha = 0.55;
      const cw = 330, ch = 260;
      ctx.fillStyle = 'rgba(0,0,0,0.2)'; roundRect(-cw / 2 + 6, -ch / 2 + 10, cw, ch, 26); ctx.fill();
      ctx.fillStyle = '#fffaf2'; ctx.strokeStyle = isRight ? '#2ecc71' : z.color; ctx.lineWidth = isRight ? 14 : 9;
      roundRect(-cw / 2, -ch / 2, cw, ch, 26); ctx.fill(); ctx.stroke();
      drawVisual(opt.img ? { img: opt.img } : opt.emoji ? { emoji: opt.emoji } : { text: opt.text }, -cw / 2 + 18, -ch / 2 + 16, cw - 36, ch - 88, 1);
      ctx.font = `800 38px ${UI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      let fsz = 38; while (ctx.measureText(opt.text).width > cw - 40 && fsz > 18) { fsz -= 2; ctx.font = `800 ${fsz}px ${UI_FONT}`; }
      ctx.fillStyle = '#1b1b3a'; ctx.fillText(opt.text, 0, ch / 2 - 38);
      // numara rozeti
      ctx.fillStyle = z.color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(i === 0 ? -cw / 2 + 10 : cw / 2 - 10, -ch / 2 + 6, 40, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `900 50px ${UI_FONT}`;
      ctx.fillText(z.label, i === 0 ? -cw / 2 + 10 : cw / 2 - 10, -ch / 2 + 9);
      if (isRight) { ctx.font = `64px ${EMOJI_FONT}`; ctx.fillText('✅', i === 0 ? cw / 2 - 20 : -cw / 2 + 20, -ch / 2 + 10); }
      ctx.restore();
    });
  }

  function drawTimer() {
    if (state.phase !== 'question' && state.phase !== 'intro') return;
    const total = CFG.questionTime;
    const left = state.phase === 'intro' ? total : Math.max(0, total - state.t);
    const x = 925, y = 250, r = 62;
    const urgent = left <= 5 && state.phase === 'question';
    const sc = urgent ? 1 + Math.sin(state.t * 12) * 0.06 : 1;
    ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc);
    ctx.fillStyle = urgent ? '#ff3b5c' : '#1b1b3a';
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffe600'; ctx.lineWidth = 10; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(0, 0, r - 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (left / total)); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = `900 56px ${UI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.ceil(left)), 0, 4);
    ctx.restore();
  }

  function drawRevealBanners() {
    if (state.phase !== 'reveal' || !state.lastResult) return;
    const t = state.t - 0.35; if (t < 0) return;
    const R = state.lastResult;
    const pop = t < 0.35 ? ease(t / 0.35) * 1.15 : 1.15 - Math.min(0.15, (t - 0.35) * 0.6);
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // yanlış taraf: Başarısız!
    let z = ZONES[R.wrong];
    ctx.save(); ctx.translate(clamp(z.x, 270, W - 270), z.y - 10); ctx.rotate(-7 * Math.PI / 180); ctx.scale(pop, pop);
    ctx.font = `900 96px ${UI_FONT}`;
    outlinedText('Başarısız!', 0, 0, '#ff2a4d', '#ffffff', 22);
    ctx.lineWidth = 4; ctx.strokeStyle = '#7a0019'; ctx.strokeText('Başarısız!', 0, 0);
    ctx.restore();
    // doğru taraf
    z = ZONES[R.correct];
    ctx.save(); ctx.translate(clamp(z.x, 200, W - 200), z.y - 150); ctx.rotate(5 * Math.PI / 180); ctx.scale(pop * 0.8, pop * 0.8);
    ctx.font = `900 96px ${UI_FONT}`;
    outlinedText('Doğru!', 0, 0, '#2ee86b', '#ffffff', 22);
    ctx.lineWidth = 4; ctx.strokeStyle = '#0b5a25'; ctx.strokeText('Doğru!', 0, 0);
    ctx.restore();
    // özet
    const parts = [`✅ ${R.right} kişi bildi`];
    if (R.lost) parts.push(`💥 ${R.lost} düştü`);
    if (R.saved) parts.push(`🛡️ ${R.saved} kurtuldu`);
    const txt = parts.join('   ');
    ctx.font = `800 38px ${UI_FONT}, ${EMOJI_FONT}`;
    const tw = ctx.measureText(txt).width + 50;
    ctx.globalAlpha = clamp(t * 3, 0, 1);
    ctx.fillStyle = 'rgba(20,20,50,0.82)'; roundRect(540 - tw / 2, 1660, tw, 64, 32); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(txt, 540, 1693);
    ctx.restore();
  }

  function drawHud() {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // alt bilgi
    if (state.phase !== 'reveal') {
      const txt = state.phase === 'idle' ? 'Oyun birazdan başlıyor! 💬 1 veya 2 yaz' : '💬 Cevap için sohbete  1  veya  2  yaz!';
      ctx.font = `800 40px ${UI_FONT}, ${EMOJI_FONT}`;
      const tw = ctx.measureText(txt).width + 60;
      ctx.fillStyle = 'rgba(20,20,50,0.78)'; roundRect(540 - tw / 2, 1660, tw, 68, 34); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(txt, 540, 1695);
    }
    ctx.font = `700 30px ${UI_FONT}, ${EMOJI_FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fillText('🎁 Hediye gönder = 🛡️ Kalkan (yanlışta düşmezsin)', 540, 1758);

    // soru no + oyuncu sayısı
    ctx.font = `800 30px ${UI_FONT}, ${EMOJI_FONT}`;
    const info = `Soru ${state.qNumber || '-'}  •  👥 ${onStageCount()}`;
    const iw = ctx.measureText(info).width + 40;
    ctx.fillStyle = 'rgba(20,20,50,0.7)'; roundRect(540 - iw / 2, 175, iw, 46, 23); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(info, 540, 199);

    // liderlik tablosu
    const top = [...state.players.values()].filter(p => p.score > 0).sort((a, b) => b.score - a.score || b.streak - a.streak).slice(0, 5);
    for (const p of state.players.values()) p.crown = false;
    if (top[0]) top[0].crown = true;
    if (top.length) {
      const y = 1800;
      const items = top.map((p, i) => `${['🥇', '🥈', '🥉', '4.', '5.'][i]} ${p.name.slice(0, 10)} ${p.score}${p.streak >= 3 ? ' 🔥' + p.streak : ''}`);
      ctx.font = `800 28px ${UI_FONT}, ${EMOJI_FONT}`;
      const line = items.join('   ');
      const lw = Math.min(W - 40, ctx.measureText(line).width + 40);
      ctx.fillStyle = 'rgba(255,214,10,0.92)'; roundRect(540 - lw / 2, y, lw, 54, 27); ctx.fill();
      ctx.fillStyle = '#2a1f00';
      ctx.save(); ctx.beginPath(); ctx.rect(540 - lw / 2 + 10, y, lw - 20, 54); ctx.clip();
      ctx.fillText(line, 540, y + 28);
      ctx.restore();
    }

    // hediye bildirimleri
    state.toasts.forEach((t, i) => {
      const a = t.t < 0.3 ? t.t / 0.3 : t.t > 4.4 ? (5 - t.t) / 0.6 : 1;
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.font = `800 30px ${UI_FONT}, ${EMOJI_FONT}`;
      const tw = ctx.measureText(t.text).width + 40;
      ctx.fillStyle = 'rgba(120,40,200,0.9)'; roundRect(540 - tw / 2, 1040 - i * 56, tw, 50, 25); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(t.text, 540, 1066 - i * 56);
      ctx.globalAlpha = 1;
    });

    // bağlantı durumu (küçük nokta)
    ctx.fillStyle = state.connected ? '#2ee86b' : '#ff9f1c';
    ctx.beginPath(); ctx.arc(W - 24, H - 24, 8, 0, Math.PI * 2); ctx.fill();

    if (state.paused) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(0, 0, W, H);
      ctx.font = `900 110px ${UI_FONT}`; ctx.fillStyle = '#fff'; ctx.fillText('DURAKLATILDI', 540, 960);
    }
  }

  function render() {
    ctx.drawImage(bg, 0, 0);
    const holeK = state.phase === 'reveal' ? ease((state.t - 0.25) / 0.35) : 0;
    drawPlatform(holeK);

    // derinliğe göre sırala
    const list = [...state.players.values()].filter(p => !p.gone).sort((a, b) => a.y - b.y);
    // önce düşenler (deliğin içinde, kırpılmış)
    for (const p of list) {
      if (!p.falling || p.fallT <= 0) continue;
      const z = ZONES[p.fallZone];
      ctx.save();
      ctx.beginPath();
      ctx.rect(z.x - z.rx - 60, 0, z.rx * 2 + 120, z.y);
      ctx.ellipse(z.x, z.y, z.rx * holeK, z.ry * holeK, 0, 0, Math.PI * 2);
      ctx.clip();
      drawAvatar(p);
      ctx.restore();
    }
    for (const p of list) { if (p.falling && p.fallT > 0) continue; drawAvatar(p); }

    drawQuestionCard();
    drawTimer();
    drawRevealBanners();

    for (const q of state.particles) {
      ctx.save(); ctx.globalAlpha = clamp(1 - q.t / q.life, 0, 1);
      ctx.translate(q.x, q.y); ctx.rotate(q.rot); ctx.fillStyle = q.c;
      ctx.fillRect(-q.r, -q.r / 2, q.r * 2, q.r); ctx.restore();
    }
    drawHud();
  }

  // ---------- Döngü ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    update(dt); render();
    requestAnimationFrame(frame);
  }

  function fit() {
    const s = Math.min(window.innerWidth / W, window.innerHeight / H);
    canvas.style.width = W * s + 'px'; canvas.style.height = H * s + 'px';
  }
  window.addEventListener('resize', fit); fit();

  // ---------- Bot simülasyonu (test için) ----------
  let botN = 0;
  function addBots(n) {
    for (let i = 0; i < n; i++) {
      const name = pick(NAMES_TR) + (Math.random() < 0.5 ? (10 + (botN % 90)) : '');
      const user = { id: 'bot_' + (++botN), name };
      handleChat(user, 'katıl');
      const p = state.players.get(user.id);
      p.bot = true;
    }
  }
  setInterval(() => {
    if (state.phase !== 'question' || state.paused) return;
    for (const p of state.players.values()) {
      if (!p.bot || p.gone) continue;
      if (p.answer === null && Math.random() < 0.18) {
        const ans = Math.random() < 0.62 ? state.q.correct : (state.q.correct === 'a' ? 'b' : 'a');
        handleChat({ id: p.id, name: p.name }, ans === 'a' ? '1' : '2');
      } else if (p.answer && Math.random() < 0.015) {
        handleChat({ id: p.id, name: p.name }, p.answer === 'a' ? '2' : '1'); // fikir değiştir
      }
    }
  }, 400);

  // ---------- Sunucu bağlantısı (TikTok köprüsü) ----------
  let ws = null, wsUrl = params.get('ws') || (location.protocol.startsWith('http') && location.port ? `ws://${location.host}/ws` : 'ws://localhost:8080/ws');
  const ui = {
    panel: document.getElementById('panel'),
    status: document.getElementById('status'),
    user: document.getElementById('tt-user'),
  };
  function setStatus(txt, ok) {
    if (ui.status) { ui.status.textContent = txt; ui.status.style.color = ok ? '#2ee86b' : '#ffcf5c'; }
  }
  function connectWs() {
    try { ws = new WebSocket(wsUrl); } catch (e) { setStatus('Sunucu adresi geçersiz', false); return; }
    ws.onopen = () => {
      setStatus('Sunucuya bağlandı. TikTok kullanıcı adını gir.', false);
      const u = params.get('kullanici') || localStorage.getItem('tq_user');
      if (u) ws.send(JSON.stringify({ type: 'connect', username: u }));
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'chat') handleChat(m.user, m.text);
      else if (m.type === 'gift') handleGift(m.user, m);
      else if (m.type === 'like') handleLike(m.user);
      else if (m.type === 'status') {
        state.connected = m.state === 'connected';
        setStatus(m.message, state.connected);
        if (state.connected) toast('🔴 TikTok Live bağlandı!');
      }
    };
    ws.onclose = () => { state.connected = false; setStatus('Sunucu yok (sadece test modu). Sunucuyu başlatınca otomatik bağlanır.', false); setTimeout(connectWs, 3000); };
  }
  connectWs();

  // ---------- Kontrol paneli ----------
  const $ = id => document.getElementById(id);
  if (params.has('obs')) ui.panel.classList.add('hidden');
  if (ui.user) ui.user.value = params.get('kullanici') || localStorage.getItem('tq_user') || '';
  $('time').value = CFG.questionTime;
  $('btn-connect').onclick = () => {
    const u = ui.user.value.trim().replace(/^@/, '');
    if (!u) return;
    localStorage.setItem('tq_user', u);
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: 'connect', username: u })); setStatus('Bağlanıyor: @' + u, false); }
    else setStatus('Önce sunucuyu başlat: npm start', false);
  };
  $('btn-start').onclick = () => { if (state.phase === 'idle') nextQuestion(); else state.paused = !state.paused; };
  $('btn-next').onclick = () => { if (state.phase === 'question') startReveal(); else nextQuestion(); };
  $('btn-bots').onclick = () => addBots(10);
  $('btn-clear').onclick = () => { for (const [id, p] of state.players) if (p.bot) state.players.delete(id); };
  $('btn-reset').onclick = () => { if (confirm('Tüm puanlar sıfırlansın mı?')) { state.players.clear(); state.qNumber = 0; } };
  $('time').onchange = e => { CFG.questionTime = clamp(+e.target.value || 20, 5, 120); localStorage.setItem('tq_time', CFG.questionTime); };
  $('btn-hide').onclick = () => ui.panel.classList.add('hidden');
  $('test-form').onsubmit = e => {
    e.preventDefault();
    const raw = $('test-msg').value.trim(); if (!raw) return;
    const m = raw.match(/^([^:]+):\s*(.*)$/);
    const name = m ? m[1].trim() : 'Ben', text = m ? m[2] : raw;
    if (/^hediye$/i.test(text)) handleGift({ id: 'test_' + name, name }, { name: 'Gül', count: 1 });
    else handleChat({ id: 'test_' + name, name }, text);
    $('test-msg').value = '';
  };
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'h' || e.key === 'H' || e.key === 'Escape') ui.panel.classList.toggle('hidden');
    else if (e.key === ' ') { e.preventDefault(); $('btn-start').click(); }
    else if (e.key === 'n' || e.key === 'N') $('btn-next').click();
    else if (e.key === 'b' || e.key === 'B') addBots(10);
  });

  // Otomatik başlat (?otomatik=0 ile kapat)
  if (params.get('otomatik') !== '0') setTimeout(() => { if (state.phase === 'idle') nextQuestion(); }, 2500);

  window.quiz = { state, handleChat, handleGift, addBots, nextQuestion, startReveal, CFG };
  requestAnimationFrame(frame);
})();

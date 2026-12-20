// TikTok Live -> oyun köprüsü
// Çalıştır:  npm install   sonra   npm start   (ya da: node server.js kullaniciadi)
// Tarayıcıda / OBS'te aç:  http://localhost:8080
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

const PORT = +(process.env.PORT || 8080);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' };

// --- Statik dosya sunucusu (oyun sayfası) ---
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT) || file.includes('node_modules')) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Bulunamadı'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
});

// --- Oyun sayfalarına WebSocket ---
const wss = new WebSocketServer({ server, path: '/ws' });
let lastStatus = { type: 'status', state: 'idle', message: 'TikTok\'a bağlı değil' };
const broadcast = msg => { const s = JSON.stringify(msg); for (const c of wss.clients) if (c.readyState === 1) c.send(s); };
const status = (state, message) => { lastStatus = { type: 'status', state, message }; broadcast(lastStatus); console.log(`[durum] ${message}`); };

wss.on('connection', ws => {
  ws.send(JSON.stringify(lastStatus));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'connect' && m.username) connectTikTok(String(m.username));
  });
});

// --- TikTok Live bağlantısı ---
let conn = null, currentUser = null, retryTimer = null, retryDelay = 5000;

function userOf(d) {
  const u = d.user || d;
  const pic = u.profilePicture?.url?.[0] || u.profilePictureUrl || u.avatarThumb?.urlList?.[0] || u.avatarThumb?.url?.[0] || null;
  return { id: String(u.uniqueId || u.userId || 'anon'), name: u.nickname || u.uniqueId || 'izleyici', avatar: pic };
}

async function connectTikTok(username) {
  username = username.trim().replace(/^@/, '');
  if (!username) return;
  if (conn && currentUser === username && conn.isConnected) { status('connected', `@${username} yayınına bağlı`); return; }
  clearTimeout(retryTimer);
  if (conn) { try { conn.disconnect(); } catch {} conn = null; }
  currentUser = username;
  status('connecting', `@${username} yayınına bağlanılıyor…`);

  const opts = {};
  if (process.env.EULER_API_KEY) opts.apiKey = process.env.EULER_API_KEY;
  conn = new TikTokLiveConnection(username, opts);

  conn.on(WebcastEvent.CHAT, d => broadcast({ type: 'chat', user: userOf(d), text: d.comment }));

  conn.on(WebcastEvent.GIFT, d => {
    // Seri (streak) hediyelerde yalnızca seri bitince say
    const streakable = d.giftDetails?.giftType === 1 || d.giftType === 1;
    if (streakable && !d.repeatEnd) return;
    broadcast({
      type: 'gift', user: userOf(d),
      name: d.giftDetails?.giftName || d.extendedGiftInfo?.name || d.giftName || 'hediye',
      count: d.repeatCount || 1,
      diamonds: d.giftDetails?.diamondCount || d.diamondCount || 0,
    });
  });

  conn.on(WebcastEvent.LIKE, d => broadcast({ type: 'like', user: userOf(d), count: d.likeCount || 1 }));

  conn.on(WebcastEvent.STREAM_END, () => { status('ended', 'Yayın bitti'); currentUser = null; });
  conn.on(ControlEvent.DISCONNECTED, () => {
    if (!currentUser) return;
    status('reconnecting', 'Bağlantı koptu, tekrar deneniyor…');
    scheduleRetry();
  });

  try {
    const st = await conn.connect();
    retryDelay = 5000;
    status('connected', `@${username} yayınına bağlandı (oda ${st.roomId})`);
  } catch (err) {
    const msg = String(err?.message || err);
    const offline = /offline|not.*live|UserOffline/i.test(msg) || err?.constructor?.name === 'UserOfflineError';
    status('error', offline ? `@${username} şu an yayında değil. Yayını başlatınca tekrar dene.` : `Bağlanılamadı: ${msg.slice(0, 140)}`);
    scheduleRetry();
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  const u = currentUser; if (!u) return;
  retryTimer = setTimeout(() => connectTikTok(u), retryDelay);
  retryDelay = Math.min(60000, retryDelay * 1.6);
}

server.listen(PORT, () => {
  console.log(`\n  Oyun hazır:  http://localhost:${PORT}`);
  console.log(`  OBS / TikTok LIVE Studio için:  http://localhost:${PORT}/?obs=1\n`);
  const u = process.argv[2] || process.env.TIKTOK_USER;
  if (u) connectTikTok(u);
});

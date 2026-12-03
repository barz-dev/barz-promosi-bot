require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { computeCheck } = require('telegram/Password');

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', (e && e.message) || e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', (e && e.message) || e));

const PORT = process.env.PORT || 3000;
const API_ID = parseInt(process.env.API_ID || '0', 10);
const API_HASH = process.env.API_HASH || '';
const ACCESS_KEY = process.env.ACCESS_KEY || '';
const OWNER_USER = (process.env.OWNER_USER || 'barz').toLowerCase();
const OWNER_PASS = process.env.OWNER_PASS || '12345678910';
const TOKEN_TTL = 30 * 86400e3; // token web bertahan 30 hari (sliding) — deploy/restart TIDAK me-logout user
const PEND_TTL = 15 * 60e3;     // sesi OTP/QR Telegram bertahan 15 menit (persist di disk)
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UP = path.join(DATA, 'uploads');
fs.mkdirSync(UP, { recursive: true });

/* ---------- penyimpanan JSON sederhana (persist di volume) ---------- */
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return d; } };
const wr = (f, v) => { try { fs.writeFileSync(path.join(DATA, f), JSON.stringify(v)); } catch (e) { console.error('Gagal simpan', f, e.message); } };
let users = rd('users.json', {});
let accounts = rd('accounts.json', {});
let templates = rd('templates.json', []);
let history = rd('history.json', []);
let schedules = rd('schedules.json', []);
let lastSent = rd('lastsent.json', {});
let ipReg = rd('ipreg.json', {}); // 1 akun per IP untuk register mandiri
const uid = () => crypto.randomBytes(6).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';

/* ---------- password: scrypt + salt per user ---------- */
function hashPass(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(p), salt, 32).toString('hex');
}
function verifyPass(p, stored) {
  try {
    if (typeof stored !== 'string' || !stored) return false;
    if (stored.includes(':')) {
      const [s, hx] = stored.split(':');
      return crypto.timingSafeEqual(crypto.scryptSync(String(p), s, 32), Buffer.from(hx, 'hex'));
    }
    const legacy = crypto.createHash('sha256').update('barz::' + p).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(legacy), Buffer.from(stored));
  } catch { return false; }
}
const isLegacy = (s) => typeof s === 'string' && !!s && !s.includes(':');

/* ---------- akun web (server-side only — kredensial tidak pernah menyentuh frontend) ---------- */
// Owner = kontrol penuh 100%: pakai semua sesi Telegram semua user, lihat chat user lain, kelola akun.
// User biasa = hanya sesi Telegram miliknya sendiri.
if (!users[OWNER_USER]) {
  users[OWNER_USER] = { pass: hashPass(OWNER_PASS), role: 'owner', created: Date.now() };
  wr('users.json', users);
} else if (isLegacy(users[OWNER_USER].pass)) {
  users[OWNER_USER].pass = hashPass(OWNER_PASS);
  wr('users.json', users);
}
let _mig = false;
for (const a of Object.values(accounts)) if (!a.owner) { a.owner = OWNER_USER; _mig = true; }
if (_mig) wr('accounts.json', accounts);

/* ---------- token web: persist di disk, sliding 30 hari ---------- */
let tokens = rd('tokens.json', {});
let lastTokSave = 0;
const saveTokens = (force) => { if (!force && Date.now() - lastTokSave < 30000) return; lastTokSave = Date.now(); wr('tokens.json', tokens); };
const newToken = () => crypto.randomBytes(32).toString('hex');
const loginFails = {}; // user@ip -> { n, t }
const regFails = {};   // ip -> { n, t }
const failHit = (o, k) => { const x = o[k] || (o[k] = { n: 0, t: 0 }); if (Date.now() - x.t > 600000) x.n = 0; x.n++; x.t = Date.now(); return x.n; };
const failCount = (o, k) => { const x = o[k]; return x && Date.now() - x.t <= 600000 ? x.n : 0; };
const failClear = (o, k) => delete o[k];
const RESERVED = ['owner', 'admin', 'root', 'api', 'system', 'support', 'help', 'ubot', 'bot'];

const clients = {};
const pending = {};                      // pid -> { client, phone, phoneCodeHash, t }
let pendSaved = rd('pending.json', {});  // persist: OTP/QR tidak mati saat server restart/redeploy
const jobs = new Map();
const dlgCache = {};

/* ---------- util ---------- */
const ERR = {
  PHONE_NUMBER_INVALID: 'Nomor HP tidak valid (pakai format +628xxx)',
  PHONE_CODE_INVALID: 'Kode OTP salah',
  PHONE_CODE_EXPIRED: 'Kode OTP kedaluwarsa, minta kode baru',
  PASSWORD_HASH_INVALID: 'Password 2 langkah salah',
  PHONE_NUMBER_BANNED: 'Nomor ini dibanned Telegram',
  CHAT_WRITE_FORBIDDEN: 'Akun tidak boleh mengirim pesan di sini',
  USER_BANNED_IN_CHANNEL: 'Akun dibanned di grup ini',
  CHAT_ADMIN_REQUIRED: 'Butuh hak admin',
  CHANNEL_PRIVATE: 'Grup/channel privat atau akun sudah keluar',
  PEER_FLOOD: 'Akun kena limit spam Telegram (PEER_FLOOD)',
  CHAT_SEND_PHOTOS_FORBIDDEN: 'Grup melarang kirim foto',
  CHAT_SEND_MEDIA_FORBIDDEN: 'Grup melarang kirim media',
  CHAT_SEND_PLAIN_FORBIDDEN: 'Grup melarang kirim teks',
  MESSAGE_EMPTY: 'Pesan kosong',
  MSG_ID_INVALID: 'ID pesan sumber tidak valid',
  YOU_BLOCKED_USER: 'Kamu memblokir user ini',
  USER_PRIVACY_RESTRICTED: 'Privasi user membatasi pesan',
  AUTH_KEY_UNREGISTERED: 'Sesi Telegram sudah mati (dilogout dari perangkat). Hapus sesi ini lalu login ulang.',
  AUTH_KEY_INVALID: 'Sesi Telegram rusak. Hapus sesi ini lalu login ulang.',
  AUTH_KEY_DUPLICATED: 'Sesi dipakai di tempat lain dan ditutup Telegram. Login ulang sesi ini.',
};
function reason(e) {
  const m = (e && (e.errorMessage || e.message)) || String(e);
  if (/^SLOWMODE_WAIT/.test(m)) return 'Slowmode aktif, coba lagi nanti (' + (e.seconds || '?') + ' dtk)';
  if (/^FLOOD_WAIT/.test(m)) return 'Kena FLOOD_WAIT ' + (e.seconds || '?') + ' detik';
  return ERR[m] || m;
}
const markDead = (id) => { if (accounts[id] && !accounts[id].dead) { accounts[id].dead = true; wr('accounts.json', accounts); } };
const h = (fn) => (req, res) => fn(req, res).catch((e) => { console.error('[API]', req.path, e.message); res.status(400).json({ error: reason(e) }); });
const cfg = () => { if (!API_ID || !API_HASH) throw new Error('API_ID / API_HASH belum diisi di environment server'); };
const pub = (id) => ({ id, name: accounts[id].name, phone: accounts[id].phone, username: accounts[id].username, owner: accounts[id].owner || OWNER_USER, dead: !!accounts[id].dead });
const peerOf = (s) => (/^-?\d+$/.test(String(s)) ? Number(s) : String(s).replace(/^@/, ''));
const fixUrl = (u) => { u = String(u || '').trim(); return u && !/^(https?:|tg:|mailto:)/i.test(u) ? 'https://' + u : u; };

/* hak akses: owner bisa SEMUA sesi, user hanya sesi miliknya */
const isOwner = (req) => !!(req.web && (req.web.role === 'owner' || req.web.master));
const canAcc = (req, id) => !!accounts[id] && (isOwner(req) || (accounts[id].owner || OWNER_USER) === req.web.user);

function newClient(session) {
  const c = new TelegramClient(new StringSession(session || ''), API_ID, API_HASH, {
    connectionRetries: 5, deviceModel: 'UBOT BARZ', appVersion: '3.0',
  });
  try { c.setLogLevel('error'); } catch {}
  return c;
}
async function getClient(id) {
  cfg();
  const a = accounts[id];
  if (!a) throw new Error('Akun tidak ditemukan');
  let c = clients[id];
  if (!c) { c = newClient(a.session); clients[id] = c; }
  if (!c.connected) {
    try { await c.connect(); }
    catch (e) { if (e && /AUTH_KEY/.test(e.errorMessage || '')) markDead(id); throw new Error('Gagal konek ke Telegram: ' + reason(e)); }
  }
  if (!c._ready) c._ready = c.getDialogs({ limit: 300 }).catch(() => {});
  await c._ready;
  return c;
}

/* ---------- pending login Telegram (persist) ---------- */
function pendStore(pid, p) {
  try {
    pendSaved[pid] = { t: Date.now(), phone: p.phone || '', phoneCodeHash: p.phoneCodeHash || '', session: p.client.session.save() };
    wr('pending.json', pendSaved);
  } catch {}
}
async function getPending(pid) {
  let p = pending[pid];
  if (p) return p;
  const s = pendSaved[pid];
  if (!s) throw new Error('Sesi login habis, ulangi dari awal');
  cfg();
  const c = newClient(s.session);
  await c.connect();
  p = pending[pid] = { client: c, phone: s.phone, phoneCodeHash: s.phoneCodeHash, t: Date.now() };
  s.t = Date.now(); wr('pending.json', pendSaved);
  return p;
}
async function finish(pid, ownerUser) {
  const p = pending[pid];
  const me = await p.client.getMe();
  const id = String(me.id);
  if (clients[id] && clients[id] !== p.client) { try { await clients[id].disconnect(); } catch {} }
  accounts[id] = {
    session: p.client.session.save(),
    name: [me.firstName, me.lastName].filter(Boolean).join(' ') || me.username || id,
    phone: me.phone ? '+' + me.phone : '',
    username: me.username || '',
    owner: ownerUser || (accounts[id] && accounts[id].owner) || OWNER_USER,
    dead: false,
  };
  clients[id] = p.client;
  p.client._ready = null;
  delete pending[pid];
  if (pendSaved[pid]) { delete pendSaved[pid]; wr('pending.json', pendSaved); }
  wr('accounts.json', accounts);
  return pub(id);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, p] of Object.entries(pending)) {
    if (now - p.t > PEND_TTL) {
      try { p.client.disconnect(); } catch {}
      delete pending[k];
      if (pendSaved[k]) { delete pendSaved[k]; wr('pending.json', pendSaved); }
    }
  }
  for (const k of Object.keys(pendSaved)) {
    if (!pending[k] && now - (pendSaved[k].t || 0) > PEND_TTL) { delete pendSaved[k]; wr('pending.json', pendSaved); }
  }
  for (const [k, j] of jobs) if (j.status !== 'berjalan' && now - j.at > 3600e3) jobs.delete(k);
  let tch = false;
  for (const [k, s] of Object.entries(tokens)) if (now - (s.at || 0) > TOKEN_TTL) { delete tokens[k]; tch = true; }
  if (tch) saveTokens(true);
}, 60000);

/* ---------- app ---------- */
const app = express();
app.use(express.json({ limit: '5mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.get('/health', (req, res) => res.send('ok'));

app.use('/api', (req, res, next) => {
  req.web = null;
  if (req.path === '/web/login' || req.path === '/web/register') return next();
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const t = bearer || req.get('x-token') || req.query.t || '';
  if (t && tokens[t]) {
    const s = tokens[t];
    if (Date.now() - (s.at || 0) > TOKEN_TTL) { delete tokens[t]; saveTokens(true); return res.status(401).json({ error: 'Silakan login dulu' }); }
    s.at = Date.now();
    req.web = { user: s.user, role: s.role || 'user', master: !!s.master, tk: t };
    saveTokens();
    return next();
  }
  const k = req.get('x-key') || req.query.k;
  if (ACCESS_KEY && k === ACCESS_KEY) { req.web = { user: OWNER_USER, role: 'owner', master: true }; return next(); }
  return res.status(401).json({ error: 'Silakan login dulu' });
});
const tokOf = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();

/* ---------- login / register web ---------- */
app.post('/api/web/login', h(async (req, res) => {
  const u = String(req.body.u || '').trim().toLowerCase();
  const p = String(req.body.p || '');
  const ip = ipOf(req);
  const key = u + '@' + ip;
  if (failCount(loginFails, key) >= 8) throw new Error('Terlalu banyak percobaan gagal. Coba lagi 10 menit lagi.');
  const rec = users[u];
  if (!rec || !verifyPass(p, rec.pass)) {
    failHit(loginFails, key);
    await sleep(400);
    throw new Error('Username atau password salah');
  }
  if (isLegacy(rec.pass)) { rec.pass = hashPass(p); }
  failClear(loginFails, key);
  rec.lastLogin = Date.now(); rec.ip = ip;
  wr('users.json', users);
  const tk = newToken();
  tokens[tk] = { user: u, role: rec.role || 'user', at: Date.now(), ip };
  saveTokens(true);
  res.json({ token: tk, user: u, role: rec.role || 'user' });
}));

/* Register mandiri — 1 akun per IP, password hanya disimpan sebagai hash scrypt */
app.post('/api/web/register', h(async (req, res) => {
  const u = String(req.body.u || '').trim().toLowerCase();
  const p = String(req.body.p || '');
  const ip = ipOf(req);
  if (failCount(regFails, ip) >= 6) throw new Error('Terlalu banyak percobaan daftar dari jaringan ini. Coba lagi nanti.');
  if (!/^[a-z0-9_.]{3,20}$/.test(u)) throw new Error('Username 3-20 karakter (huruf kecil, angka, titik, underscore)');
  if (p.length < 6) throw new Error('Password minimal 6 karakter');
  if (p.length > 72) throw new Error('Password maksimal 72 karakter');
  if (RESERVED.includes(u) || u === OWNER_USER) throw new Error('Username ini tidak boleh dipakai');
  if (users[u]) throw new Error('Username sudah terdaftar — silakan masuk');
  if (ipReg[ip]) throw new Error('Dari IP/jaringan ini sudah ada akun terdaftar (aturan: 1 akun per IP)');
  users[u] = { pass: hashPass(p), role: 'user', created: Date.now(), ip };
  wr('users.json', users);
  ipReg[ip] = { user: u, at: Date.now() };
  wr('ipreg.json', ipReg);
  failClear(regFails, ip);
  const tk = newToken();
  tokens[tk] = { user: u, role: 'user', at: Date.now(), ip };
  saveTokens(true);
  res.json({ token: tk, user: u, role: 'user' });
}));

app.get('/api/web/me', h(async (req, res) => res.json({ user: req.web.user, role: req.web.role, master: !!req.web.master })));
app.post('/api/web/logout', h(async (req, res) => {
  const t = tokOf(req);
  if (t && tokens[t]) { delete tokens[t]; saveTokens(true); }
  res.json({ ok: true });
}));

/* ---------- kelola user web (khusus owner — full control) ---------- */
app.get('/api/web/users', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  res.json({ users: Object.entries(users).map(([u, r]) => ({ u, role: r.role || 'user', created: r.created || 0, ip: r.ip || '', lastLogin: r.lastLogin || 0, sessions: Object.values(accounts).filter((a) => (a.owner || OWNER_USER) === u).length })) });
}));
app.get('/api/web/stats', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  res.json({
    users: Object.keys(users).length,
    sessions: Object.keys(accounts).length,
    online: Object.values(clients).filter((c) => c.connected).length,
    jobs: history.length,
    sent: history.reduce((n, x) => n + (x.ok || 0), 0),
    schedules: schedules.length,
  });
}));
app.post('/api/web/users', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  const u = String(req.body.u || '').trim().toLowerCase();
  const p = String(req.body.p || '');
  if (!/^[a-z0-9_.]{3,20}$/.test(u)) throw new Error('Username 3-20 karakter (huruf kecil, angka, titik, underscore)');
  if (p.length < 6) throw new Error('Password minimal 6 karakter');
  if (users[u]) throw new Error('Username sudah dipakai');
  users[u] = { pass: hashPass(p), role: req.body.role === 'owner' ? 'owner' : 'user', created: Date.now() };
  wr('users.json', users);
  res.json({ ok: true });
}));
app.post('/api/web/users/:u/reset', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  const u = String(req.params.u).toLowerCase();
  const p = String(req.body.p || '');
  if (!users[u]) throw new Error('User tidak ditemukan');
  if (p.length < 6) throw new Error('Password minimal 6 karakter');
  users[u].pass = hashPass(p);
  wr('users.json', users);
  // akhiri semua sesi login user itu (kecuali sesi owner yang sedang reset sendiri)
  const self = tokOf(req);
  let tk = false;
  for (const [k, s] of Object.entries(tokens)) if (s.user === u && k !== self) { delete tokens[k]; tk = true; }
  if (tk) saveTokens(true);
  res.json({ ok: true });
}));
app.delete('/api/web/users/:u', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  const u = String(req.params.u).toLowerCase();
  if (u === OWNER_USER) throw new Error('Akun owner utama tidak bisa dihapus');
  if (!users[u]) throw new Error('User tidak ditemukan');
  delete users[u];
  wr('users.json', users);
  let tk = false;
  for (const [k, s] of Object.entries(tokens)) if (s.user === u) { delete tokens[k]; tk = true; }
  if (tk) saveTokens(true);
  res.json({ ok: true });
}));

/* ---------- daftar & hapus sesi telegram ---------- */
app.get('/api/accounts', h(async (req, res) => {
  const ids = Object.keys(accounts).filter((id) => canAcc(req, id));
  res.json({ configured: !!(API_ID && API_HASH), accounts: ids.map(pub), role: req.web.role, user: req.web.user });
}));
/* owner: pantau semua sesi user (siapa punya, online apa nggak) */
app.get('/api/live/sessions', h(async (req, res) => {
  if (!isOwner(req)) throw new Error('Khusus owner');
  const sessions = Object.keys(accounts).map((id) => {
    const c = clients[id];
    return { ...pub(id), online: !!(c && c.connected) };
  });
  res.json({ sessions });
}));

app.delete('/api/accounts/:id', h(async (req, res) => {
  const id = req.params.id;
  if (!canAcc(req, id)) throw new Error('Tidak punya akses ke sesi ini');
  try { const c = await getClient(id); await c.invoke(new Api.auth.LogOut()); } catch {}
  try { await clients[id].disconnect(); } catch {}
  delete clients[id]; delete accounts[id]; delete dlgCache[id];
  wr('accounts.json', accounts);
  res.json({ ok: true });
}));

/* ---------- login telegram (nomor / QR) ---------- */
app.post('/api/auth/send-code', h(async (req, res) => {
  cfg();
  const phone = String(req.body.phone || '').replace(/[^\d+]/g, '');
  if (phone.length < 8) throw new Error('Nomor HP tidak valid');
  const client = newClient('');
  await client.connect();
  const r = await client.sendCode({ apiId: API_ID, apiHash: API_HASH }, phone);
  const pid = uid();
  pending[pid] = { client, phone, phoneCodeHash: r.phoneCodeHash, t: Date.now() };
  pendStore(pid, pending[pid]);
  res.json({ pid, viaApp: !!r.isCodeViaApp });
}));

app.post('/api/auth/verify', h(async (req, res) => {
  const p = await getPending(req.body.pid);
  try {
    const r = await p.client.invoke(new Api.auth.SignIn({
      phoneNumber: p.phone, phoneCodeHash: p.phoneCodeHash, phoneCode: String(req.body.code || '').replace(/\D/g, ''),
    }));
    if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('Nomor ini belum terdaftar di Telegram');
  } catch (e) {
    if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return res.json({ need2fa: true });
    throw e;
  }
  res.json({ account: await finish(req.body.pid, req.web.user) });
}));

app.post('/api/auth/password', h(async (req, res) => {
  const p = await getPending(req.body.pid);
  const pwd = await p.client.invoke(new Api.account.GetPassword());
  const srp = await computeCheck(pwd, String(req.body.password || ''));
  await p.client.invoke(new Api.auth.CheckPassword({ password: srp }));
  res.json({ account: await finish(req.body.pid, req.web.user) });
}));

async function qrTick(pid, ownerUser) {
  const p = await getPending(pid);
  try {
    let r = await p.client.invoke(new Api.auth.ExportLoginToken({ apiId: API_ID, apiHash: API_HASH, exceptIds: [] }));
    if (r instanceof Api.auth.LoginTokenMigrateTo) {
      await p.client._switchDC(r.dcId);
      r = await p.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      pendStore(pid, p); // DC berubah — simpan ulang session
    }
    if (r instanceof Api.auth.LoginTokenSuccess) return { status: 'ok', account: await finish(pid, ownerUser) };
    if (r instanceof Api.auth.LoginToken) {
      const url = 'tg://login?token=' + Buffer.from(r.token).toString('base64url');
      if (p.qrUrl !== url) { p.qrUrl = url; p.qrImg = await QRCode.toDataURL(url, { margin: 1, width: 280 }); }
      return { status: 'wait', qr: p.qrImg };
    }
    return { status: 'wait' };
  } catch (e) {
    if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { status: '2fa' };
    throw e;
  }
}
app.post('/api/qr/start', h(async (req, res) => {
  cfg();
  const client = newClient('');
  await client.connect();
  const pid = uid();
  pending[pid] = { client, t: Date.now() };
  pendStore(pid, pending[pid]);
  res.json({ pid, ...(await qrTick(pid, req.web.user)) });
}));
app.get('/api/qr/status', h(async (req, res) => {
  if (!pending[req.query.pid] && !pendSaved[req.query.pid]) throw new Error('Sesi QR habis, ulangi');
  res.json(await qrTick(req.query.pid, req.web.user));
}));

/* ---------- dialog, foto, pesan ---------- */
/* Deteksi pintar: kalau akun tidak punya akses kirim (grup dimute/banned, bukan member,
   channel bukan admin) target ditandai terkunci supaya UI menyembunyikannya (anon). */
function sendPerm(e) {
  try {
    if (!e || !e.className) return { ok: true };
    const admin = e.creator || (e.adminRights && Object.values(e.adminRights).some(Boolean));
    if (e.className === 'Channel' && e.broadcast && !e.megagroup) {
      if (!admin) return { ok: false, lock: 'Bukan admin channel' };
      return { ok: true };
    }
    if (e.className === 'Channel') { // grup super / megagroup
      if (e.kicked || (e.left && !admin)) return { ok: false, lock: 'Bukan member grup' };
      const br = e.bannedRights;
      if (br && (br.sendMessages || br.viewMessages)) return { ok: false, lock: 'Di-mute / dibanned di grup ini' };
      return { ok: true };
    }
    if (e.className === 'Chat') { // grup kecil
      if (e.kicked || (e.left && !admin)) return { ok: false, lock: 'Bukan member grup' };
      const br = e.defaultBannedRights;
      if (br && (br.sendMessages || br.viewMessages)) return { ok: false, lock: 'Grup dimatikan pesannya (readonly)' };
      return { ok: true };
    }
  } catch {}
  return { ok: true };
}

app.get('/api/dialogs', h(async (req, res) => {
  const id = req.query.acc;
  if (!canAcc(req, id)) throw new Error('Tidak punya akses ke sesi ini');
  if (!req.query.refresh && dlgCache[id] && Date.now() - dlgCache[id].t < 60000) return res.json({ dialogs: dlgCache[id].data });
  try {
    const c = await getClient(id);
    const ds = await c.getDialogs({ limit: 500 });
    const data = ds.map((d) => {
      const e = d.entity || {};
      const perm = sendPerm(e);
      return {
        id: String(d.id),
        name: d.title || d.name || 'Tanpa nama',
        type: d.isUser ? 'user' : d.isGroup ? 'group' : 'channel',
        members: e.participantsCount || null,
        username: e.username || null,
        canSend: perm.ok,
        lock: perm.ok ? null : perm.lock,
      };
    });
    dlgCache[id] = { t: Date.now(), data };
    res.json({ dialogs: data });
  } catch (e) {
    if (e && /AUTH_KEY/.test(e.errorMessage || '')) markDead(id);
    throw e;
  }
}));

const photoCache = new Map();
let photoActive = 0;
const photoQueue = [];
function photoLimit(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      photoActive++;
      try { resolve(await fn()); } catch (e) { reject(e); } finally { photoActive--; const n = photoQueue.shift(); if (n) n(); }
    };
    photoActive < 3 ? run() : photoQueue.push(run);
  });
}
app.get('/api/photo/:acc/:id', async (req, res) => {
  if (!canAcc(req, req.params.acc)) return res.status(204).end();
  const key = req.params.acc + ':' + req.params.id;
  try {
    if (!photoCache.has(key)) {
      const buf = await photoLimit(async () => {
        const c = await getClient(req.params.acc);
        const ent = await c.getEntity(peerOf(req.params.id));
        return c.downloadProfilePhoto(ent, { isBig: false });
      });
      photoCache.set(key, buf && buf.length ? buf : null);
    }
    const b = photoCache.get(key);
    if (!b) return res.status(204).end();
    res.set('Cache-Control', 'public,max-age=86400').type('image/jpeg').send(b);
  } catch { res.status(204).end(); }
});

app.get('/api/messages', h(async (req, res) => {
  if (!canAcc(req, req.query.acc)) throw new Error('Tidak punya akses ke sesi ini');
  const c = await getClient(req.query.acc);
  const lim = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100);
  const ms = await c.getMessages(peerOf(req.query.chat), { limit: lim });
  const since = parseInt(req.query.since || '0', 10) || 0;
  let list = ms.map((m) => ({
    id: m.id,
    text: (m.message || '').slice(0, 300),
    media: !!m.media,
    date: m.date * 1000,
    out: !!m.out,
    sender: m.sender ? (m.sender.title || [m.sender.firstName, m.sender.lastName].filter(Boolean).join(' ') || m.sender.username || '') : '',
  }));
  if (since > 0) list = list.filter((x) => Math.floor(x.date / 1000) > since);
  res.json({ messages: list });
}));

/* ---------- upload media ---------- */
const upload = multer({
  storage: multer.diskStorage({
    destination: UP,
    filename: (q, f, cb) => cb(null, uid() + path.extname(f.originalname).toLowerCase().replace(/[^.\w]/g, '')),
  }),
  limits: { fileSize: (parseInt(process.env.MAX_UPLOAD_MB, 10) || 100) * 1048576 },
});
app.post('/api/upload', upload.array('files', 10), (req, res) => {
  res.json({ files: (req.files || []).map((f) => ({ id: f.filename, name: f.originalname, mime: f.mimetype, size: f.size })) });
});
app.get('/api/media/:f', (req, res) => {
  const f = path.basename(req.params.f);
  const full = path.join(UP, f);
  if (!fs.existsSync(full)) return res.status(404).end();
  res.sendFile(full);
});

/* ---------- pengiriman ---------- */
function mkEntities(list) {
  const out = [];
  for (const e of list) {
    const o = { offset: e.offset, length: e.length };
    let x = null;
    switch (e.type) {
      case 'bold': x = new Api.MessageEntityBold(o); break;
      case 'italic': x = new Api.MessageEntityItalic(o); break;
      case 'underline': x = new Api.MessageEntityUnderline(o); break;
      case 'strike': x = new Api.MessageEntityStrike(o); break;
      case 'code': x = new Api.MessageEntityCode(o); break;
      case 'pre': x = new Api.MessageEntityPre({ ...o, language: '' }); break;
      case 'spoiler': x = new Api.MessageEntitySpoiler(o); break;
      case 'quote': if (Api.MessageEntityBlockquote) x = new Api.MessageEntityBlockquote(o); break;
      case 'link': x = new Api.MessageEntityTextUrl({ ...o, url: fixUrl(e.url) }); break;
    }
    if (x) out.push(x);
  }
  return out.sort((a, b) => a.offset - b.offset);
}
// User account tidak bisa mengirim inline keyboard asli, jadi tombol ditulis sebagai link teks di akhir pesan.
function compose(p) {
  let text = p.text || '';
  const ents = (p.entities || []).map((e) => ({ ...e }));
  const rows = (p.buttons || []).map((r) => r.filter((b) => b.text && b.url)).filter((r) => r.length);
  if (rows.length) {
    if (text) text += '\n\n';
    rows.forEach((r, ri) => {
      r.forEach((b, bi) => {
        if (bi) text += '  •  ';
        ents.push({ type: 'link', offset: text.length, length: b.text.length, url: b.url });
        text += b.text;
      });
      if (ri < rows.length - 1) text += '\n';
    });
  }
  return { text, entities: mkEntities(ents) };
}

async function sendOne(c, p, tid) {
  const peer = peerOf(tid);
  const silent = !!p.silent;
  const key = p.account + ':' + tid;
  let note = '';
  if (p.deleteOld && lastSent[key] && lastSent[key].length) {
    try { await c.deleteMessages(peer, lastSent[key], { revoke: true }); note += 'Promo lama dihapus. '; }
    catch { note += '(gagal hapus promo lama) '; }
    delete lastSent[key];
  }
  let sent;
  if (p.mode === 'forward') {
    sent = await c.forwardMessages(peer, { messages: [Number(p.source.msgId)], fromPeer: peerOf(p.source.chat), silent });
  } else if (p.mode === 'copy') {
    const [m] = await c.getMessages(peerOf(p.source.chat), { ids: [Number(p.source.msgId)] });
    if (!m) throw new Error('Pesan sumber tidak ditemukan');
    const pm = { parse: () => [m.message || '', m.entities || []], unparse: (x) => x };
    const hasMedia = m.media && !(m.media instanceof Api.MessageMediaWebPage);
    sent = hasMedia
      ? await c.sendFile(peer, { file: m.media, caption: m.message || '', parseMode: pm, silent })
      : await c.sendMessage(peer, { message: m.message || '', parseMode: pm, silent, linkPreview: false });
  } else {
    const { text, entities } = compose(p);
    const pm = { parse: () => [text, entities], unparse: (x) => x };
    const files = (p.media || []).map((m) => path.join(UP, path.basename(m.id))).filter((f) => fs.existsSync(f));
    if ((p.media || []).length && !files.length) throw new Error('File media hilang di server, upload ulang');
    if (files.length) {
      const capOk = text.length <= 1024;
      sent = await c.sendFile(peer, {
        file: files.length === 1 ? files[0] : files,
        caption: capOk ? text : '', parseMode: capOk ? pm : undefined, silent, supportsStreaming: true,
      });
      if (!capOk && text) {
        const s2 = await c.sendMessage(peer, { message: text, parseMode: pm, silent, linkPreview: !!p.linkPreview });
        sent = [].concat(sent, s2);
      }
    } else {
      sent = await c.sendMessage(peer, { message: text, parseMode: pm, silent, linkPreview: !!p.linkPreview });
    }
  }
  const arr = [].concat(sent).filter(Boolean);
  const ids = arr.map((m) => m.id).filter(Boolean);
  if (ids.length) { lastSent[key] = ids; wr('lastsent.json', lastSent); }
  if (p.pin && ids.length) {
    try { await c.pinMessage(peer, ids[0], { notify: !silent }); note += 'Dipin. '; }
    catch (e) { note += '(gagal pin: ' + reason(e) + ') '; }
  }
  return note.trim();
}
async function withFlood(fn) {
  try { return await fn(); }
  catch (e) {
    const m = e.errorMessage || '';
    if (m.startsWith('FLOOD_WAIT') && e.seconds <= 90) { await sleep((e.seconds + 1) * 1000); return fn(); }
    throw e;
  }
}
async function wait(job, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !job.cancel) await sleep(250);
}
function delayOf(p) {
  if (p.randomDelay) {
    const a = Math.max(0, +p.delayMin || 2), b = Math.max(a, +p.delayMax || 5);
    return (a + Math.random() * (b - a)) * 1000;
  }
  return (+p.delay >= 0 ? +p.delay : 3) * 1000;
}
const titleOf = (p) => (p.mode === 'direct' ? (p.text || '').split('\n')[0].slice(0, 60) || '(hanya media)' : p.mode === 'forward' ? 'Forward pesan' : 'Copy pesan');

function startJob(p) {
  const job = { id: uid(), status: 'berjalan', total: p.targets.length, done: 0, ok: 0, fail: 0, skip: 0, logs: [], cancel: false, at: Date.now(), owner: p.owner || '' };
  jobs.set(job.id, job);
  const hist = { id: job.id, at: job.at, title: titleOf(p), mode: p.mode, account: p.account, owner: p.owner || '', total: job.total, ok: 0, fail: 0, skip: 0, status: 'berjalan', payload: p, logs: [] };
  history.unshift(hist);
  history = history.slice(0, 200);
  wr('history.json', history);
  runJob(job, p, hist).catch((e) => console.error('[job]', e.message));
  return job;
}
/* error ini artinya akun memang tidak punya akses kirim -> dilewati (anon), bukan gagal keras */
const SKIP_ERRS = ['CHAT_WRITE_FORBIDDEN', 'USER_BANNED_IN_CHANNEL', 'CHAT_ADMIN_REQUIRED', 'CHANNEL_PRIVATE', 'CHAT_SEND_PHOTOS_FORBIDDEN', 'CHAT_SEND_MEDIA_FORBIDDEN', 'CHAT_SEND_PLAIN_FORBIDDEN', 'USER_PRIVACY_RESTRICTED', 'YOU_BLOCKED_USER'];
async function runJob(job, p, hist) {
  try {
    const c = await getClient(p.account);
    for (let i = 0; i < p.targets.length; i++) {
      if (job.cancel) break;
      const t = p.targets[i];
      const name = (p.names && p.names[t]) || t;
      try {
        const note = await withFlood(() => sendOne(c, p, t));
        job.ok++; job.logs.push({ name, ok: true, msg: note ? 'Terkirim. ' + note : 'Terkirim' });
      } catch (e) {
        if (SKIP_ERRS.includes(e.errorMessage)) {
          job.skip++; job.logs.push({ name, ok: false, skip: true, msg: 'Tanpa akses kirim — dilewati (anon)' });
        } else {
          job.fail++; job.logs.push({ name, ok: false, msg: reason(e) });
        }
      }
      job.done++;
      if (i < p.targets.length - 1 && !job.cancel) await wait(job, delayOf(p));
    }
  } catch (e) {
    if (e && /AUTH_KEY/.test(e.errorMessage || '')) markDead(p.account);
    job.logs.push({ name: 'Sistem', ok: false, msg: reason(e) });
    job.fail = job.total - job.ok; job.done = job.total;
  }
  job.status = job.cancel ? 'dibatalkan' : 'selesai';
  Object.assign(hist, { ok: job.ok, fail: job.fail, skip: job.skip, status: job.status, logs: job.logs });
  wr('history.json', history);
}

app.post('/api/send', h(async (req, res) => {
  const p = req.body;
  if (!accounts[p.account]) throw new Error('Pilih akun pengirim');
  if (!canAcc(req, p.account)) throw new Error('Tidak punya akses ke sesi pengirim ini');
  if (accounts[p.account].dead) throw new Error('Sesi pengirim sudah mati — hapus lalu login ulang akun itu');
  p.owner = req.web.user;
  p.mode = p.mode || 'direct';
  if (!Array.isArray(p.targets) || !p.targets.length) throw new Error('Pilih minimal 1 target');
  if (p.mode === 'direct' && !(p.text || '').trim() && !(p.media || []).length) throw new Error('Isi teks atau tambahkan media');
  if (p.mode !== 'direct' && !(p.source && p.source.chat && p.source.msgId)) throw new Error('Pilih pesan sumber dulu');
  const sc = p.schedule || { type: 'now' };
  delete p.schedule;
  if (sc.type === 'at') {
    const t = Date.parse(sc.at);
    if (!t || t < Date.now() + 5000) throw new Error('Waktu jadwal harus di masa depan');
    schedules.push({ id: uid(), payload: p, nextRun: t, repeatHours: 0, created: Date.now() });
    wr('schedules.json', schedules);
    return res.json({ scheduled: true });
  }
  if (sc.type === 'repeat') {
    const hrs = Math.max(0.1, parseFloat(sc.hours) || 1);
    schedules.push({ id: uid(), payload: p, nextRun: Date.now() + hrs * 3600e3, repeatHours: hrs, created: Date.now() });
    wr('schedules.json', schedules);
  }
  const job = startJob(JSON.parse(JSON.stringify(p)));
  res.json({ jobId: job.id, repeating: sc.type === 'repeat' });
}));
app.get('/api/jobs/:id', h(async (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) throw new Error('Job tidak ditemukan');
  if (!(isOwner(req) || !j.owner || j.owner === req.web.user)) throw new Error('Tidak punya akses ke job ini');
  res.json({ id: j.id, status: j.status, total: j.total, done: j.done, ok: j.ok, fail: j.fail, skip: j.skip || 0, logs: j.logs });
}));
app.post('/api/jobs/:id/cancel', h(async (req, res) => {
  const j = jobs.get(req.params.id);
  if (j && (isOwner(req) || !j.owner || j.owner === req.web.user)) j.cancel = true;
  res.json({ ok: true });
}));

setInterval(() => {
  const now = Date.now();
  let ch = false;
  for (const s of [...schedules]) {
    if (s.nextRun > now) continue;
    try { if (accounts[s.payload.account]) startJob(JSON.parse(JSON.stringify(s.payload))); } catch (e) { console.error('[jadwal]', e.message); }
    if (s.repeatHours) { while (s.nextRun <= now) s.nextRun += s.repeatHours * 3600e3; }
    else schedules = schedules.filter((x) => x !== s);
    ch = true;
  }
  if (ch) wr('schedules.json', schedules);
}, 15000);

/* ---------- riwayat, jadwal, template ---------- */
app.get('/api/history', h(async (req, res) => {
  const mine = (x) => isOwner(req) || !x.owner || x.owner === req.web.user;
  res.json({ history: history.filter(mine).map(({ payload, ...r }) => ({ ...r, snippet: (payload.text || '').slice(0, 120), targets: payload.targets.length })) });
}));
app.post('/api/history/:id/resend', h(async (req, res) => {
  const hh = history.find((x) => x.id === req.params.id);
  if (!hh) throw new Error('Riwayat tidak ditemukan');
  if (!(isOwner(req) || !hh.owner || hh.owner === req.web.user)) throw new Error('Tidak punya akses');
  if (!accounts[hh.payload.account]) throw new Error('Akun pengirim sudah tidak ada');
  if (!canAcc(req, hh.payload.account)) throw new Error('Tidak punya akses ke sesi pengirim');
  const job = startJob(JSON.parse(JSON.stringify(hh.payload)));
  res.json({ jobId: job.id });
}));
app.delete('/api/history/:id', h(async (req, res) => {
  const hh = history.find((x) => x.id === req.params.id);
  if (hh && !(isOwner(req) || !hh.owner || hh.owner === req.web.user)) throw new Error('Tidak punya akses');
  history = history.filter((x) => x.id !== req.params.id);
  wr('history.json', history);
  res.json({ ok: true });
}));
app.get('/api/schedules', h(async (req, res) => {
  const mine = (s) => isOwner(req) || !s.payload.owner || s.payload.owner === req.web.user;
  res.json({ schedules: schedules.filter(mine).map((s) => ({ id: s.id, nextRun: s.nextRun, repeatHours: s.repeatHours, account: s.payload.account, targets: s.payload.targets.length, snippet: titleOf(s.payload) })) });
}));
app.delete('/api/schedules/:id', h(async (req, res) => {
  const s = schedules.find((x) => x.id === req.params.id);
  if (s && !(isOwner(req) || !s.payload.owner || s.payload.owner === req.web.user)) throw new Error('Tidak punya akses');
  schedules = schedules.filter((x) => x.id !== req.params.id);
  wr('schedules.json', schedules);
  res.json({ ok: true });
}));
app.get('/api/templates', h(async (req, res) => res.json({ templates })));
app.post('/api/templates', h(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) throw new Error('Nama template wajib diisi');
  const t = { id: uid(), name, data: req.body.data || {}, at: Date.now(), owner: req.web.user };
  templates.unshift(t);
  wr('templates.json', templates);
  res.json({ template: t });
}));
app.put('/api/templates/:id', h(async (req, res) => {
  const t = templates.find((x) => x.id === req.params.id);
  if (!t) throw new Error('Template tidak ditemukan');
  if (req.body.name) t.name = String(req.body.name).trim().slice(0, 60);
  if (req.body.data) t.data = req.body.data;
  wr('templates.json', templates);
  res.json({ template: t });
}));
app.delete('/api/templates/:id', h(async (req, res) => {
  templates = templates.filter((x) => x.id !== req.params.id);
  wr('templates.json', templates);
  res.json({ ok: true });
}));

app.use(express.static(path.join(__dirname, 'public')));
app.use((e, req, res, next) => res.status(400).json({ error: e.message || 'Terjadi kesalahan' }));

app.listen(PORT, '0.0.0.0', () => {
  console.log('UBOT BARZ (barz-promosi-bot) jalan di port ' + PORT + ' — ubot.barz.web.id');
  console.log('Akun web: owner diambil dari env, user baru bisa DAFTAR sendiri di halaman login (1 akun per IP).');
  if (!API_ID || !API_HASH) console.warn('PERINGATAN: API_ID / API_HASH belum diisi!');
});

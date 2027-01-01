// CodeConnect API (Netlify Function). Accounts, sessions, and each user's saved workspace.
// Data lives in Netlify Blobs. Passwords are hashed with PBKDF2. Sessions are HMAC-signed tokens.
import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';

const MAX_BODY = 5 * 1024 * 1024;          // a workspace save may be up to 5 MB
const SESSION_HOURS = 24 * 14;
const PBKDF2_ITER = 210000;
const USER_RE = /^[a-z0-9_]{3,20}$/;

/* ---------- storage ---------- */
let memory = null;                          // used only by local tests (CC_MEMORY_STORE=1)
function store() {
  if (process.env.CC_MEMORY_STORE === '1') {
    if (!memory) memory = new Map();
    return {
      async get(k) { return memory.has(k) ? JSON.parse(memory.get(k)) : null; },
      async set(k, v) { memory.set(k, JSON.stringify(v)); },
      async del(k) { memory.delete(k); },
      async setNew(k, v) { if (memory.has(k)) return false; memory.set(k, JSON.stringify(v)); return true; },
    };
  }
  let s;
  try { s = getStore({ name: 'codeconnect', consistency: 'strong' }); }
  catch (err) {
    // Normally Netlify supplies storage automatically. If it does not, use the site ID and an access token
    // from the Netlify environment variables (SITE_ID and NETLIFY_ACCESS_TOKEN).
    const siteID = process.env.SITE_ID || process.env.NETLIFY_SITE_ID;
    const token = process.env.NETLIFY_ACCESS_TOKEN;
    if (!siteID || !token) {
      console.error('[storage] Netlify Blobs unavailable:', err && err.name, err && err.message);
      throw Object.assign(new Error('Storage is not available. Add the NETLIFY_ACCESS_TOKEN environment variable in Netlify (Site configuration > Environment variables), then redeploy.'), { status: 500, public: true, cause: err });
    }
    s = getStore({ name: 'codeconnect', consistency: 'strong', siteID, token });
  }
  return {
    async get(k) { return await s.get(k, { type: 'json' }); },
    async set(k, v) { await s.setJSON(k, v); },
    async del(k) { await s.delete(k); },
    async setNew(k, v) { return (await s.setJSON(k, v, { onlyIfNew: true })).modified; },
  };
}

/* ---------- helpers ---------- */
const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  body: JSON.stringify(body),
});
const fail = (statusCode, error, extra = {}) => json(statusCode, { error, ...extra });

let SECRET = null;
/* The key that signs sign-in tokens. Nothing needs to be configured: a random key is created once and kept in storage.
   SESSION_SECRET, if you set it, takes its place. */
async function secret(db) {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  if (SECRET) return SECRET;
  let key = await db.get('system:session-key');
  if (!key) {
    await db.setNew('system:session-key', { key: crypto.randomBytes(32).toString('base64') });
    key = await db.get('system:session-key');
  }
  SECRET = key.key;
  return SECRET;
}
const b64u = (buf) => Buffer.from(buf).toString('base64url');
async function sign(db, payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', await secret(db)).update(body).digest('base64url');
  return `${body}.${sig}`;
}
async function verify(db, token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const want = crypto.createHmac('sha256', await secret(db)).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!p.exp || p.exp < Date.now()) return null;
  return p;
}
function pbkdf2(password, salt, iter = PBKDF2_ITER) {
  return new Promise((resolve, reject) => crypto.pbkdf2(password, salt, iter, 32, 'sha256', (e, k) => (e ? reject(e) : resolve(k.toString('base64')))));
}
async function hashNew(password) {
  const salt = crypto.randomBytes(16).toString('base64');
  return { salt, hash: await pbkdf2(password, salt), iter: PBKDF2_ITER };
}
async function checkPassword(acc, password) {
  const hash = await pbkdf2(password, acc.salt, acc.iter || PBKDF2_ITER);
  const a = Buffer.from(hash), b = Buffer.from(acc.hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function bearer(event) {
  const h = event.headers || {};
  const auth = h.authorization || h.Authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}
async function currentUser(event, db) {
  const p = await verify(db, bearer(event));
  return p ? p.u : null;
}
function parseBody(event) {
  if (!event.body) return {};
  if ((event.body || '').length > MAX_BODY) throw Object.assign(new Error('Too large'), { status: 413 });
  try { return JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}
const cleanUser = (u) => String(u || '').trim().toLowerCase();

// Simple brute-force protection: 10 failed sign-ins lock the account for 15 minutes.
async function lockedUntil(db, user) {
  const r = await db.get(`lock:${user}`);
  return r && r.until > Date.now() ? r.until : 0;
}
async function noteFailure(db, user) {
  const r = (await db.get(`lock:${user}`)) || { n: 0, until: 0 };
  r.n += 1;
  if (r.n >= 10) { r.until = Date.now() + 15 * 60 * 1000; r.n = 0; }
  await db.set(`lock:${user}`, r);
}

/* ---------- sharing: an invitation is a copy of the chosen items, placed in the recipient's inbox. Nothing is shared until someone sends it. ---------- */
async function shareTo(db, from, body) {
  const to = cleanUser(body.to);
  if (!USER_RE.test(to)) return fail(400, 'Enter a username (3–20 letters, numbers or _)');
  if (to === from) return fail(400, 'You cannot share with yourself');
  if (!(await db.get(`acct:${to}`))) return fail(404, `No account is called "${to}"`);
  const payload = body.payload;
  const isLive = body.kind === 'live';   // a live project's files arrive through the live room, so the list may hold only text files
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.files) || (!payload.files.length && !isLive)) return fail(400, 'Choose something to share');
  const items = (await db.get(`inbox:${to}`)) || [];
  if (items.length >= 200) return fail(429, 'That account has too many pending invitations');
  // a live invitation carries the room's secret token; the server stores only a hash of it
  let kind = body.kind === 'file' ? 'file' : body.kind === 'live' ? 'live' : 'project';
  let perm = body.permission === 'edit' ? 'edit' : 'view';
  if (kind === 'live') {
    const lv = payload.live;
    if (!lv || typeof lv.token !== 'string' || lv.token.length < 16 || lv.token.length > 80 || !/^[a-f0-9]{64}$/.test(String(lv.hash || ''))) return fail(400, 'Live invitation is incomplete');
    perm = 'edit';   // live editing is always edit access
    payload.live = { token: lv.token, hash: lv.hash };
  }
  items.push({
    id: crypto.randomUUID(), from,
    kind,
    perm,
    title: String(body.title || '').slice(0, 80),
    payload, created: Date.now(),
  });
  await db.set(`inbox:${to}`, items);
  return json(201, { ok: true, to });
}
async function respondInbox(db, user, body) {
  const items = (await db.get(`inbox:${user}`)) || [];
  const item = items.find((x) => x.id === String(body.id || ''));
  if (!item) return fail(404, 'That invitation is no longer here');
  await db.set(`inbox:${user}`, items.filter((x) => x !== item));
  return json(200, { item: body.accept ? item : null });
}

/* ---------- live rooms: the stored state of a real-time project (a Yjs update). Only signed-in people can read or write it. ---------- */
const LIVE_MAX = 4_500_000; // base64 characters, about 3 MB of project data including pictures
async function getLive(db, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) return fail(400, 'That live room is not valid');
  const room = await db.get(`live:${hash}`);
  if (!room) return fail(404, 'That live room does not exist yet');
  return json(200, { update: room.update, t: room.t });
}
async function putLive(db, hash, body) {
  if (!/^[a-f0-9]{64}$/.test(hash)) return fail(400, 'That live room is not valid');
  const update = body && body.update;
  if (typeof update !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(update)) return fail(400, 'Live state is not valid');
  if (update.length > LIVE_MAX) return fail(413, 'This project is too large for live editing');
  await db.set(`live:${hash}`, { update, t: Date.now() });
  return json(200, { ok: true });
}


/* ---------- shared room chat and WebRTC signaling ----------
   Netlify Functions are request/response functions, not persistent WebSocket servers.
   These room endpoints provide authenticated, short-interval synchronization instead. */
const ROOM_CHAT_MAX = 400;
const ROOM_ASSET_MAX = 3_500_000; // data URL characters; stays below the function body limit
function validRoom(hash) { return /^[a-f0-9]{64}$/.test(hash); }
async function nextChatTime(db, hash) {
  const [items, removed, clock] = await Promise.all([db.get(`chat:${hash}`), db.get(`chat-deleted:${hash}`), db.get(`chat-clock:${hash}`)]);
  const latest = Math.max(Number(clock) || 0, ...((items || []).flatMap((m) => [Number(m.created) || 0, Number(m.edited) || 0])), ...((removed || []).map((m) => Number(m.deleted) || 0)));
  const next = Math.max(Date.now(), latest + 1); await db.set(`chat-clock:${hash}`, next); return next;
}
async function chatList(db, hash, user, since = 0) {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  const room = await db.get(`live:${hash}`);
  if (!room) return fail(404, 'That live room does not exist');
  const messages = (await db.get(`chat:${hash}`)) || [];
  const deleted = (await db.get(`chat-deleted:${hash}`)) || [];
  return json(200, { items: messages.filter((m) => m.created > since || (m.edited || 0) > since).map((m) => ({ ...m, mine: m.user === user })), deleted: deleted.filter((x) => x.deleted > since) });
}
async function chatAdd(db, hash, user, body) {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  if (!(await db.get(`live:${hash}`))) return fail(404, 'That live room does not exist');
  const kind = ['text', 'file', 'voice'].includes(body.kind) ? body.kind : 'text';
  const text = String(body.body || '');
  const asset = body.asset == null ? null : String(body.asset);
  if (kind === 'text' && (!text.trim() || text.length > 12000)) return fail(400, 'Message must contain 1–12,000 characters');
  if (kind !== 'text' && (!asset || asset.length > ROOM_ASSET_MAX || !/^data:[\w.+-]+\/[\w.+-]+(?:;[\w=+-]+)*,/.test(asset))) return fail(413, 'Attachment is missing or too large. Shared chat attachments are limited to about 2.5 MB.');
  const items = (await db.get(`chat:${hash}`)) || [];
  if (asset && items.reduce((n, m) => n + (m.asset ? m.asset.length : 0), 0) + asset.length > 15_000_000) return fail(413, 'This live room has reached its shared-attachment storage limit');
  const id = String(body.id || crypto.randomUUID()).slice(0, 80);
  if (items.some((m) => m.id === id)) return json(200, { item: items.find((m) => m.id === id) });
  const item = { id, user, kind, body: kind === 'text' ? text : '', name: String(body.name || '').slice(0, 180), size: Math.max(0, Number(body.size) || 0), asset, created: await nextChatTime(db, hash), edited: 0 };
  items.push(item);
  await db.set(`chat:${hash}`, items.slice(-ROOM_CHAT_MAX));
  return json(201, { item: { ...item, mine: true } });
}
async function chatEdit(db, hash, id, user, body) {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  const items = (await db.get(`chat:${hash}`)) || [];
  const item = items.find((m) => m.id === id);
  if (!item) return fail(404, 'Message not found');
  if (item.user !== user) return fail(403, 'You can only edit your own messages');
  if (item.kind !== 'text') return fail(400, 'Only text messages can be edited');
  const text = String(body.body || '');
  if (!text.trim() || text.length > 12000) return fail(400, 'Message must contain 1–12,000 characters');
  item.body = text; item.edited = await nextChatTime(db, hash);
  await db.set(`chat:${hash}`, items);
  return json(200, { item: { ...item, mine: true } });
}
async function chatDelete(db, hash, id, user) {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  const items = (await db.get(`chat:${hash}`)) || [];
  const item = items.find((m) => m.id === id);
  if (!item) return fail(404, 'Message not found');
  if (item.user !== user) return fail(403, 'You can only delete your own messages');
  await db.set(`chat:${hash}`, items.filter((m) => m.id !== id));
  const removed = (await db.get(`chat-deleted:${hash}`)) || []; removed.push({ id, deleted: await nextChatTime(db, hash) });
  await db.set(`chat-deleted:${hash}`, removed.slice(-ROOM_CHAT_MAX));
  return json(200, { ok: true, id });
}
async function signalSend(db, hash, user, body) {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  if (!(await db.get(`live:${hash}`))) return fail(404, 'That live room does not exist');
  const type = String(body.type || '');
  if (!['offer', 'answer', 'candidate', 'hangup', 'busy'].includes(type)) return fail(400, 'Invalid call signal');
  const payload = body.payload == null ? null : body.payload;
  const raw = JSON.stringify(payload);
  if (raw.length > 180000) return fail(413, 'Call signal is too large');
  const items = (await db.get(`signal:${hash}`)) || [];
  const item = { id: `${String(Date.now()).padStart(13, '0')}-${String(items.length).padStart(4, '0')}-${crypto.randomBytes(4).toString('hex')}`, from: user, to: String(body.to || '*').slice(0, 20), type, payload, created: Date.now() };
  items.push(item);
  await db.set(`signal:${hash}`, items.filter((x) => x.created > Date.now() - 5 * 60_000).slice(-250));
  return json(201, { id: item.id });
}
async function signalList(db, hash, user, after = '') {
  if (!validRoom(hash)) return fail(400, 'That live room is not valid');
  const items = (await db.get(`signal:${hash}`)) || [];
  return json(200, { items: items.filter((x) => x.from !== user && (x.to === '*' || x.to === user) && (!after || x.id > after)) });
}

/* ---------- shared feed: posts, statuses and chunked short-video reels ---------- */
const FEED_MAX = 500;
const DAY = 24 * 60 * 60 * 1000;
const REEL_CHUNK_BYTES = 1_500_000; // request size is per chunk; total reel size has no app-level cap
const reelMetaKey = (id) => 'reel-upload:' + id + ':meta';
const reelChunkKey = (id, index) => 'reel-upload:' + id + ':chunk:' + index;
async function cleanReelAsset(db, id, count) {
  const n = Number(count) || 0;
  for (let start = 0; start < n; start += 64) {
    await Promise.all(Array.from({ length: Math.min(64, n - start) }, (_, offset) => db.del(reelChunkKey(id, start + offset))));
  }
  await db.del(reelMetaKey(id));
}
async function activeFeedRecords(db) {
  const now = Date.now(), records = (await db.get('feed')) || [];
  const active = records.filter((x) => now - x.created < 30 * DAY);
  const expired = records.filter((x) => now - x.created >= 30 * DAY);
  if (active.length !== records.length) {
    await db.set('feed', active);
    for (const item of expired) if (item.kind === 'reel' && item.mediaId) await cleanReelAsset(db, item.mediaId, item.chunkCount);
  }
  return active;
}
async function feedList(db, user) {
  return (await activeFeedRecords(db)).map((x) => {
    const { likes, ...item } = x;
    return { ...item, archived: x.kind === 'status' && Date.now() - x.created >= DAY, likeCount: Array.isArray(likes) ? likes.length : 0, liked: Array.isArray(likes) && likes.includes(user) };
  });
}
async function saveFeedRecords(db, items) {
  const keep = items.slice(-FEED_MAX), dropped = items.slice(0, Math.max(0, items.length - FEED_MAX));
  await db.set('feed', keep);
  for (const item of dropped) if (item.kind === 'reel' && item.mediaId) await cleanReelAsset(db, item.mediaId, item.chunkCount);
}
async function feedAdd(db, user, body) {
  const kind = body.kind === 'post' ? 'post' : body.kind === 'status' ? 'status' : null;
  if (!kind) return fail(400, 'Choose a post or a status');
  const text = String(body.text || '').trim();
  if (!text) return fail(400, 'Write something first');
  if (text.length > 1000) return fail(400, 'Keep it under 1000 characters');
  const items = await activeFeedRecords(db);
  items.push({ id: crypto.randomUUID(), author: user, kind, text, created: Date.now() });
  await saveFeedRecords(db, items);
  return json(201, { ok: true });
}
async function beginReelUpload(db, user, body) {
  const size = Number(body.size), mime = String(body.mime || '');
  if (!Number.isSafeInteger(size) || size < 1) return fail(400, 'Choose a video file');
  if (!/^video\/[a-z0-9.+-]+$/i.test(mime)) return fail(400, 'Choose a supported video file');
  const uploadId = crypto.randomUUID(), chunkCount = Math.ceil(size / REEL_CHUNK_BYTES);
  const meta = { uploadId, owner: user, name: String(body.name || 'reel').slice(0, 240), mime, size, chunkBytes: REEL_CHUNK_BYTES, chunkCount, received: [], created: Date.now() };
  await db.set(reelMetaKey(uploadId), meta);
  return json(201, { uploadId, chunkBytes: meta.chunkBytes, chunkCount });
}
async function reelUploadStatus(db, user, uploadId) {
  if (!/^[a-f0-9-]{36}$/i.test(uploadId)) return fail(400, 'That upload is not valid');
  const meta = await db.get(reelMetaKey(uploadId));
  if (!meta || meta.owner !== user) return fail(404, 'That upload was not found');
  return json(200, { uploadId, chunkBytes: meta.chunkBytes, chunkCount: meta.chunkCount, received: meta.received || [] });
}
async function putReelChunk(db, user, uploadId, index, body) {
  if (!/^[a-f0-9-]{36}$/i.test(uploadId)) return fail(400, 'That upload is not valid');
  const meta = await db.get(reelMetaKey(uploadId));
  if (!meta || meta.owner !== user) return fail(404, 'That upload was not found');
  const i = Number(index), data = body && body.data;
  if (!Number.isSafeInteger(i) || i < 0 || i >= meta.chunkCount) return fail(400, 'That video part is not valid');
  if (typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) return fail(400, 'That video part is not valid');
  const bytes = Buffer.from(data, 'base64');
  const expected = i === meta.chunkCount - 1 ? meta.size - i * meta.chunkBytes : meta.chunkBytes;
  if (bytes.length !== expected) return fail(400, 'Video part size does not match the upload');
  await db.set(reelChunkKey(uploadId, i), { data });
  meta.received = [...new Set([...(meta.received || []), i])];
  await db.set(reelMetaKey(uploadId), meta);
  return json(200, { ok: true, index: i });
}
async function finishReelUpload(db, user, uploadId, body) {
  if (!/^[a-f0-9-]{36}$/i.test(uploadId)) return fail(400, 'That upload is not valid');
  const meta = await db.get(reelMetaKey(uploadId));
  if (!meta || meta.owner !== user) return fail(404, 'That upload was not found');
  if ((meta.received || []).length !== meta.chunkCount) return fail(409, 'Some video parts are still uploading');
  const caption = String(body.caption || '').trim();
  if (caption.length > 1000) return fail(400, 'Keep the caption under 1000 characters');
  const items = await activeFeedRecords(db);
  const reel = { id: crypto.randomUUID(), author: user, kind: 'reel', caption, mediaId: uploadId, name: meta.name, mime: meta.mime, size: meta.size, chunkBytes: meta.chunkBytes, chunkCount: meta.chunkCount, likes: [], created: Date.now() };
  items.push(reel);
  await saveFeedRecords(db, items);
  meta.published = true;
  await db.set(reelMetaKey(uploadId), meta);
  return json(201, { ok: true, item: { id: reel.id, author: user, kind: 'reel', caption, name: reel.name, mime: reel.mime, size: reel.size, chunkCount: reel.chunkCount, likeCount: 0, liked: false, created: reel.created } });
}
async function getReelChunk(db, feedId, index) {
  const items = await activeFeedRecords(db), reel = items.find((x) => x.id === feedId && x.kind === 'reel');
  if (!reel) return fail(404, 'That reel is no longer available');
  const i = Number(index);
  if (!Number.isSafeInteger(i) || i < 0 || i >= reel.chunkCount) return fail(400, 'That video part is not valid');
  const part = await db.get(reelChunkKey(reel.mediaId, i));
  if (!part || typeof part.data !== 'string') return fail(404, 'That video part is missing');
  return json(200, { data: part.data, mime: reel.mime, index: i });
}
async function toggleReelLike(db, user, id) {
  const items = await activeFeedRecords(db), reel = items.find((x) => x.id === id && x.kind === 'reel');
  if (!reel) return fail(404, 'That reel is no longer available');
  const likes = new Set(Array.isArray(reel.likes) ? reel.likes : []);
  if (likes.has(user)) likes.delete(user); else likes.add(user);
  reel.likes = [...likes];
  await db.set('feed', items);
  return json(200, { liked: likes.has(user), likeCount: likes.size });
}
async function feedDelete(db, user, id) {
  const items = await activeFeedRecords(db);
  const item = items.find((x) => x.id === id);
  if (!item) return fail(404, 'That item is no longer here');
  if (item.author !== user) return fail(403, 'You can only remove your own items');
  await db.set('feed', items.filter((x) => x.id !== id));
  if (item.kind === 'reel' && item.mediaId) await cleanReelAsset(db, item.mediaId, item.chunkCount);
  return json(200, { ok: true });
}

/* ---------- premium (Paystack). The keys come from the site's environment, never from the code.
   Without them, no payment is offered. A payment is checked with Paystack before Premium is granted,
   and each payment reference can be used once. ---------- */
function billingConfig() {
  const publicKey = process.env.PAYSTACK_PUBLIC_KEY || '';
  const secret = process.env.PAYSTACK_SECRET_KEY || '';
  const amount = Number(process.env.PAYSTACK_AMOUNT_KOBO || 0);
  const currency = process.env.PAYSTACK_CURRENCY || 'NGN';
  const configured = !!(publicKey && secret && Number.isInteger(amount) && amount > 0);
  return { configured, publicKey: configured ? publicKey : '', amount, currency, secret };
}
async function billingStatus(db, user) {
  const cfg = billingConfig();
  const p = await db.get(`premium:${user}`);
  return json(200, { premium: !!p, since: p ? p.since : null, configured: cfg.configured, publicKey: cfg.publicKey, amount: cfg.amount, currency: cfg.currency });
}
async function billingVerify(db, user, body) {
  const cfg = billingConfig();
  if (!cfg.configured) return fail(503, 'Payments are not switched on for this site yet');
  const ref = String(body.reference || '').trim();
  if (!/^[A-Za-z0-9._=-]{4,100}$/.test(ref)) return fail(400, 'That payment reference is not valid');
  if (await db.get(`paid:${ref}`)) return fail(409, 'This payment has already been used');
  let data;
  try {
    const r = await fetch('https://api.paystack.co/transaction/verify/' + encodeURIComponent(ref), { headers: { authorization: 'Bearer ' + cfg.secret } });
    data = await r.json();
    if (!r.ok) throw new Error('HTTP ' + r.status);
  } catch (err) {
    return fail(502, 'Could not check the payment with Paystack. Try again in a moment.');
  }
  const t = data && data.data;
  const matches = t && t.status === 'success' && t.amount === cfg.amount && t.currency === cfg.currency && t.metadata && t.metadata.username === user;
  if (!matches) return fail(402, 'The payment is not complete, or it does not belong to this account');
  await db.set(`paid:${ref}`, { user, t: Date.now() });
  await db.set(`premium:${user}`, { since: Date.now(), ref });
  return json(200, { ok: true, premium: true });
}

/* ---------- routes ---------- */
async function register(db, body) {
  const user = cleanUser(body.username);
  const password = String(body.password || '');
  if (!USER_RE.test(user)) return fail(400, 'Username: 3–20 letters, numbers or _');
  if (password.length < 6) return fail(400, 'Password must be at least 6 characters');
  if (await db.get(`acct:${user}`)) return fail(409, 'That username is taken');
  const acc = { ...(await hashNew(password)), created: Date.now() };
  await db.set(`acct:${user}`, acc);
  await db.set(`doc:${user}`, { version: 1, data: { data: { profile: { name: '', bio: '', avatar: null }, projects: [], notifications: [], plugins: [] }, prefs: {}, blobs: {} } });
  return json(201, { token: await sign(db, { u: user, exp: Date.now() + SESSION_HOURS * 3600e3 }), user });
}
async function login(db, body) {
  const user = cleanUser(body.username);
  const password = String(body.password || '');
  if (!USER_RE.test(user)) return fail(400, 'Wrong username or password');
  const until = await lockedUntil(db, user);
  if (until) return fail(429, 'Too many failed attempts. Try again in 15 minutes.');
  const acc = await db.get(`acct:${user}`);
  if (!acc || !(await checkPassword(acc, password))) {
    await noteFailure(db, user);
    return fail(401, 'Wrong username or password');
  }
  await db.set(`lock:${user}`, { n: 0, until: 0 });
  return json(200, { token: await sign(db, { u: user, exp: Date.now() + SESSION_HOURS * 3600e3 }), user });
}
async function changePassword(db, user, body) {
  const next = String(body.next || '');
  if (next.length < 6) return fail(400, 'The new password must be at least 6 characters');
  const acc = await db.get(`acct:${user}`);
  if (!acc) return fail(404, 'Account not found');
  if (!(await checkPassword(acc, String(body.current || '')))) return fail(403, 'Your current password is wrong');
  await db.set(`acct:${user}`, { ...(await hashNew(next)), created: acc.created, changed: Date.now() });
  return json(200, { ok: true });
}
async function getData(db, user) {
  const doc = (await db.get(`doc:${user}`)) || { version: 0, data: {} };
  return json(200, doc);
}
async function putData(db, user, body) {
  const cur = (await db.get(`doc:${user}`)) || { version: 0, data: {} };
  if (body.baseVersion !== cur.version) return json(409, { error: 'This workspace changed in another tab or device.', version: cur.version, data: cur.data });
  if (!body.data || typeof body.data !== 'object') return fail(400, 'Missing data');
  const next = { version: cur.version + 1, data: body.data, saved: Date.now() };
  await db.set(`doc:${user}`, next);
  return json(200, { version: next.version, saved: next.saved });
}
async function deleteAccount(db, user) {
  await db.del(`acct:${user}`);
  await db.del(`doc:${user}`);
  await db.del(`lock:${user}`);
  return json(200, { ok: true });
}

const handler = async (event) => {
  const method = event.httpMethod || 'GET';
  const route = (event.path || '').replace(/^.*?\/api/, '').replace(/\/+$/, '') || '/';
  try {
    if (method === 'OPTIONS') return { statusCode: 204, headers: {} };
    if (route === '/health') return json(200, { ok: true, time: Date.now() });   // used to warm the function before the user needs it
    const db = store();
    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? parseBody(event) : {};
    if (method === 'POST' && route === '/register') return await register(db, body);
    if (method === 'POST' && route === '/login') return await login(db, body);
    const user = await currentUser(event, db);
    if (!user) return fail(401, 'Please sign in');
    if (method === 'GET' && route === '/me') return json(200, { user });
    if (method === 'POST' && route === '/password') return await changePassword(db, user, body);
    if (method === 'GET' && route === '/data') return await getData(db, user);
    if (method === 'PUT' && route === '/data') return await putData(db, user, body);
    if (method === 'DELETE' && route === '/account') return await deleteAccount(db, user);
    if (method === 'POST' && route === '/share') return await shareTo(db, user, body);
    if (method === 'GET' && route === '/inbox') return json(200, { items: (await db.get(`inbox:${user}`)) || [] });
    if (method === 'POST' && route === '/inbox/respond') return await respondInbox(db, user, body);
    if (method === 'GET' && route === '/billing') return await billingStatus(db, user);
    if (method === 'POST' && route === '/billing/verify') return await billingVerify(db, user, body);
    if (method === 'POST' && route === '/feed/reels/uploads') return await beginReelUpload(db, user, body);
    const uploadStatus = route.match(/^\/feed\/reels\/uploads\/([a-f0-9-]{36})$/i);
    if (method === 'GET' && uploadStatus) return await reelUploadStatus(db, user, uploadStatus[1]);
    const uploadChunk = route.match(/^\/feed\/reels\/uploads\/([a-f0-9-]{36})\/(\d+)$/i);
    if (method === 'PUT' && uploadChunk) return await putReelChunk(db, user, uploadChunk[1], uploadChunk[2], body);
    const uploadFinish = route.match(/^\/feed\/reels\/uploads\/([a-f0-9-]{36})\/finish$/i);
    if (method === 'POST' && uploadFinish) return await finishReelUpload(db, user, uploadFinish[1], body);
    const reelChunk = route.match(/^\/feed\/([a-f0-9-]{36})\/chunks\/(\d+)$/i);
    if (method === 'GET' && reelChunk) return await getReelChunk(db, reelChunk[1], reelChunk[2]);
    const reelLike = route.match(/^\/feed\/([a-f0-9-]{36})\/like$/i);
    if (method === 'POST' && reelLike) return await toggleReelLike(db, user, reelLike[1]);
    if (method === 'GET' && route === '/feed') return json(200, { items: await feedList(db, user) });
    if (method === 'POST' && route === '/feed') return await feedAdd(db, user, body);
    if (method === 'DELETE' && route.startsWith('/feed/')) return await feedDelete(db, user, route.slice('/feed/'.length));
    if (route.startsWith('/chat/')) {
      const parts = route.slice('/chat/'.length).split('/'); const hash = parts[0]; const id = parts[1];
      if (method === 'GET' && !id) return await chatList(db, hash, user, Number(event.queryStringParameters?.since || 0));
      if (method === 'POST' && !id) return await chatAdd(db, hash, user, body);
      if (method === 'PATCH' && id) return await chatEdit(db, hash, id, user, body);
      if (method === 'DELETE' && id) return await chatDelete(db, hash, id, user);
    }
    if (route.startsWith('/signal/')) {
      const hash = route.slice('/signal/'.length);
      if (method === 'GET') return await signalList(db, hash, user, event.queryStringParameters?.after || '');
      if (method === 'POST') return await signalSend(db, hash, user, body);
    }
    if (route.startsWith('/live/')) {
      const hash = route.slice('/live/'.length);
      if (method === 'GET') return await getLive(db, hash);
      if (method === 'PUT') return await putLive(db, hash, body);
    }
    return fail(404, 'Not found');
  } catch (err) {
    // configuration problems are shown as they are; anything else is logged in full and shown generically
    if (err.public || (err.status && err.status < 500)) return fail(err.status || 500, err.message);
    console.error('[codeconnect api]', method, route, err);
    return fail(500, 'Server error. The details are in the Netlify function log (Logs > Functions).');
  }
};

// Netlify's current function format (the same as the working Encapsulated Technologies site).
// Netlify provides Blobs storage automatically to this format.
export default async (request) => {
  const url = new URL(request.url);
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.text();
  const r = await handler({ httpMethod: request.method, path: url.pathname, headers: Object.fromEntries(request.headers.entries()), body, isBase64Encoded: false, queryStringParameters: Object.fromEntries(url.searchParams.entries()) });
  return new Response(r.body === undefined ? null : r.body, { status: r.statusCode, headers: r.headers || {} });
};

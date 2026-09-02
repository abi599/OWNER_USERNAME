// data.js — central in-memory store
// semua state ada di sini, diakses oleh server.js dan bot-manager.js

export const store = {
  // config owner
  owner: {
    username: process.env.OWNER_USERNAME || 'owner',
    password: process.env.OWNER_PASSWORD || 'admin123',
    pin: process.env.OWNER_PIN || '123456',
    telegramId: process.env.OWNER_TELEGRAM_ID || '',
    rules: 'Selamat datang! Berikut peraturan penggunaan bot ini:\n1. Dilarang meminta API key atau credential apapun.\n2. Dilarang mengancam atau spam.\n3. Pelanggaran 3x = ban otomatis.',
  },

  // daftar bot yang terdaftar
  bots: [],

  // daftar penyewa aktif
  rentals: [],

  // workspace per user (key: telegramUserId, value: { botId, sessionId, messages[] })
  workspaces: {},

  // riwayat ban (key: telegramUserId, value: { count, until, history[] })
  bans: {},

  // semua pesan yang masuk (untuk monitor panel)
  messages: [],

  // riwayat broadcast
  broadcasts: [],

  // counter id
  _botId: 1,
  _rentalId: 1,
  _broadcastId: 1,
};

// ─── BOTS ────────────────────────────────────────────────────────────────────

export function addBot(data) {
  const bot = { id: store._botId++, active: true, ...data };
  store.bots.push(bot);
  return bot;
}

export function getBot(id) {
  return store.bots.find(b => b.id === id);
}

export function removeBot(id) {
  store.bots = store.bots.filter(b => b.id !== id);
}

export function toggleBot(id) {
  const b = getBot(id);
  if (b) b.active = !b.active;
  return b;
}

// ─── RENTALS ─────────────────────────────────────────────────────────────────

export function addRental(data) {
  const rental = { id: store._rentalId++, status: 'pending', createdAt: Date.now(), ...data };
  store.rentals.push(rental);
  return rental;
}

export function getRental(id) {
  return store.rentals.find(r => r.id === id);
}

export function getRentalByUser(telegramUserId, botId) {
  return store.rentals.find(r =>
    r.telegramUserId === String(telegramUserId) &&
    r.botId === botId &&
    r.status === 'active'
  );
}

export function getActiveRentalsForBot(botId) {
  return store.rentals.filter(r => r.botId === botId && r.status === 'active' && !isRentalExpired(r));
}

export function approveRental(id) {
  const r = getRental(id);
  if (!r) return null;
  r.status = 'active';
  r.grantedAt = Date.now();
  // buat workspace baru
  createWorkspace(r.telegramUserId, r.botId);
  return r;
}

export function expireRental(id) {
  const r = getRental(id);
  if (!r) return;
  r.status = 'expired';
  deleteWorkspace(r.telegramUserId);
}

export function isRentalExpired(rental) {
  if (!rental.grantedAt || rental.durDays === 0) return false;
  const ms = rental.durDays * 24 * 60 * 60 * 1000;
  return Date.now() > rental.grantedAt + ms;
}

export function checkExpiredRentals() {
  store.rentals.forEach(r => {
    if (r.status === 'active' && isRentalExpired(r)) {
      r.status = 'expired';
      deleteWorkspace(r.telegramUserId);
    }
  });
}

// ─── WORKSPACES ──────────────────────────────────────────────────────────────

export function createWorkspace(telegramUserId, botId) {
  store.workspaces[String(telegramUserId)] = {
    botId,
    sessionId: `ws_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    messages: [], // stateless per request, tapi simpan untuk monitor
    createdAt: Date.now(),
  };
}

export function getWorkspace(telegramUserId) {
  return store.workspaces[String(telegramUserId)];
}

export function deleteWorkspace(telegramUserId) {
  delete store.workspaces[String(telegramUserId)];
}

// ─── BAN ─────────────────────────────────────────────────────────────────────

const BAN_DURATIONS = [1, 3, 7, 30, 999]; // hari

export function getBan(telegramUserId) {
  return store.bans[String(telegramUserId)];
}

export function isUserBanned(telegramUserId) {
  const ban = getBan(telegramUserId);
  if (!ban || !ban.until) return false;
  if (ban.until === -1) return true; // permanent
  return Date.now() < ban.until;
}

export function addViolation(telegramUserId, reason) {
  const uid = String(telegramUserId);
  if (!store.bans[uid]) store.bans[uid] = { count: 0, until: null, history: [] };
  const ban = store.bans[uid];
  ban.count++;
  ban.history.push({ reason, time: Date.now() });

  if (ban.count >= 3) {
    const tier = Math.min(Math.floor((ban.count - 3) / 1), BAN_DURATIONS.length - 1);
    const days = BAN_DURATIONS[tier];
    ban.until = days === 999 ? -1 : Date.now() + days * 24 * 60 * 60 * 1000;
    ban.banCount = (ban.banCount || 0) + 1;
    // expire semua rental user ini
    store.rentals.forEach(r => {
      if (r.telegramUserId === uid && r.status === 'active') {
        r.status = 'expired';
      }
    });
    deleteWorkspace(uid);
    return { banned: true, days: days === 999 ? 'permanent' : days };
  }
  return { banned: false, count: ban.count };
}

export function unbanUser(telegramUserId) {
  const uid = String(telegramUserId);
  if (store.bans[uid]) {
    store.bans[uid].until = null;
    store.bans[uid].count = 0;
  }
}

// ─── MESSAGES ────────────────────────────────────────────────────────────────

export function addMessage(msg) {
  store.messages.push({ id: Date.now() + Math.random(), ...msg, time: Date.now() });
  if (store.messages.length > 500) store.messages = store.messages.slice(-500);
}

// ─── BROADCAST ───────────────────────────────────────────────────────────────

export function addBroadcast(data) {
  const bc = { id: store._broadcastId++, time: Date.now(), ...data };
  store.broadcasts.unshift(bc);
  if (store.broadcasts.length > 100) store.broadcasts = store.broadcasts.slice(0, 100);
  return bc;
}

// ─── VIOLATION DETECTION ─────────────────────────────────────────────────────

const VIOLATION_PATTERNS = [
  /api.?key/i,
  /api.?token/i,
  /secret/i,
  /password/i,
  /credential/i,
  /kasih.*(token|key)/i,
  /beri.*(token|key)/i,
  /minta.*(key|token)/i,
  /ancam/i,
  /bunuh/i,
  /hack/i,
  /saya.*(akan|mau).*(laporkan|report)/i,
];

export function detectViolation(text) {
  for (const p of VIOLATION_PATTERNS) {
    if (p.test(text)) return true;
  }
  return false;
}

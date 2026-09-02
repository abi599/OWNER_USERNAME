// server.js — Express + WebSocket backend
// Node.js 18+

import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import {
  store, addBot, removeBot, toggleBot, getBot,
  addRental, getRental, approveRental, expireRental,
  addBroadcast, checkExpiredRentals, unbanUser,
} from './data.js';
import {
  spawnBot, killBot, spawnAll, setWsBroadcast,
  broadcastToRentedBots, sendToUser,
} from './bot-manager.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// ─── WEBSOCKET ────────────────────────────────────────────────────────────────

const wsClients = new Set();

wss.on('connection', (ws) => {
  wsClients.add(ws);
  ws.on('close', () => wsClients.delete(ws));
});

function wsBroadcast(data) {
  const payload = JSON.stringify(data);
  wsClients.forEach(ws => {
    if (ws.readyState === 1) ws.send(payload);
  });
}

setWsBroadcast(wsBroadcast);

// ─── AUTH MIDDLEWARE ──────────────────────────────────────────────────────────

function auth(req, res, next) {
  const token = req.headers['x-owner-token'];
  if (token !== 'owner-session-token') return res.status(401).json({ error: 'Unauthorized' });
  next();
}

// ─── AUTH ROUTES ─────────────────────────────────────────────────────────────

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === store.owner.username && password === store.owner.password) {
    res.json({ ok: true, token: 'owner-session-token' });
  } else {
    res.status(401).json({ error: 'Username atau password salah' });
  }
});

app.post('/api/change-password', auth, (req, res) => {
  const { newPassword, pin } = req.body;
  if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'Password minimal 6 karakter' });
  if (pin !== store.owner.pin) return res.status(403).json({ error: 'PIN salah' });
  store.owner.password = newPassword;
  res.json({ ok: true });
});

app.post('/api/verify-face', auth, (req, res) => {
  // placeholder — face verification logic di frontend (WebRTC + face-api.js)
  // backend hanya terima hasil verifikasi dari frontend
  const { verified } = req.body;
  if (verified) res.json({ ok: true });
  else res.status(403).json({ error: 'Verifikasi wajah gagal' });
});

// ─── OWNER CONFIG ─────────────────────────────────────────────────────────────

app.get('/api/owner', auth, (req, res) => {
  res.json({
    username: store.owner.username,
    telegramId: store.owner.telegramId,
    rules: store.owner.rules,
  });
});

app.put('/api/owner', auth, (req, res) => {
  const { telegramId, rules } = req.body;
  if (telegramId !== undefined) store.owner.telegramId = String(telegramId);
  if (rules !== undefined) store.owner.rules = rules;
  res.json({ ok: true });
});

// ─── STATS ────────────────────────────────────────────────────────────────────

app.get('/api/stats', auth, (req, res) => {
  checkExpiredRentals();
  res.json({
    totalBots: store.bots.length,
    activeBots: store.bots.filter(b => b.active).length,
    totalRentals: store.rentals.length,
    activeRentals: store.rentals.filter(r => r.status === 'active').length,
    totalMessages: store.messages.length,
    totalBans: Object.keys(store.bans).length,
  });
});

// ─── BOTS ─────────────────────────────────────────────────────────────────────

app.get('/api/bots', auth, (req, res) => {
  res.json(store.bots.map(b => ({ ...b, apikey: b.apikey.slice(0, 8) + '***' })));
});

app.post('/api/bots', auth, (req, res) => {
  const { name, token, url, apikey, model, provider, sysprompt } = req.body;
  if (!name || !token || !url || !apikey || !model) return res.status(400).json({ error: 'Field tidak lengkap' });
  const bot = addBot({ name, token, url, apikey, model, provider: provider || 'Custom', sysprompt });
  spawnBot({ ...bot });
  wsBroadcast({ type: 'bot_added', bot: { ...bot, apikey: apikey.slice(0, 8) + '***' } });
  res.json(bot);
});

app.delete('/api/bots/:id', auth, (req, res) => {
  const id = parseInt(req.params.id);
  killBot(id);
  removeBot(id);
  wsBroadcast({ type: 'bot_removed', botId: id });
  res.json({ ok: true });
});

app.post('/api/bots/:id/toggle', auth, (req, res) => {
  const id = parseInt(req.params.id);
  const bot = toggleBot(id);
  if (!bot) return res.status(404).json({ error: 'Bot tidak ditemukan' });
  if (bot.active) spawnBot(bot); else killBot(id);
  wsBroadcast({ type: 'bot_toggled', botId: id, active: bot.active });
  res.json({ ok: true, active: bot.active });
});

// ─── RENTALS ─────────────────────────────────────────────────────────────────

app.get('/api/rentals', auth, (req, res) => {
  checkExpiredRentals();
  res.json(store.rentals);
});

app.post('/api/rentals', auth, (req, res) => {
  const { telegramUserId, botId, durDays } = req.body;
  if (!telegramUserId || !botId) return res.status(400).json({ error: 'Field tidak lengkap' });
  const rental = addRental({ telegramUserId: String(telegramUserId), botId: parseInt(botId), durDays: parseInt(durDays) || 30 });
  wsBroadcast({ type: 'rental_added', rental });
  res.json(rental);
});

app.post('/api/rentals/:id/approve', auth, (req, res) => {
  const rental = approveRental(parseInt(req.params.id));
  if (!rental) return res.status(404).json({ error: 'Rental tidak ditemukan' });
  wsBroadcast({ type: 'rental_approved', rental });
  res.json({ ok: true, rental });
});

app.post('/api/rentals/:id/expire', auth, (req, res) => {
  expireRental(parseInt(req.params.id));
  wsBroadcast({ type: 'rental_expired', rentalId: parseInt(req.params.id) });
  res.json({ ok: true });
});

// ─── MESSAGES ────────────────────────────────────────────────────────────────

app.get('/api/messages', auth, (req, res) => {
  const { botId, limit } = req.query;
  let msgs = [...store.messages];
  if (botId) msgs = msgs.filter(m => m.botId === parseInt(botId));
  msgs = msgs.slice(-(parseInt(limit) || 100));
  res.json(msgs.reverse());
});

app.post('/api/messages/reply', auth, async (req, res) => {
  const { botId, telegramUserId, text } = req.body;
  if (!botId || !telegramUserId || !text) return res.status(400).json({ error: 'Field tidak lengkap' });
  try {
    await sendToUser(parseInt(botId), telegramUserId, `[Admin] ${text}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── BROADCAST ───────────────────────────────────────────────────────────────

app.post('/api/broadcast', auth, async (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ error: 'Pesan tidak boleh kosong' });
  try {
    const count = await broadcastToRentedBots(text);
    const bc = addBroadcast({ text, sentTo: count });
    wsBroadcast({ type: 'broadcast_sent', broadcast: bc });
    res.json({ ok: true, sentTo: count });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/broadcasts', auth, (req, res) => {
  res.json(store.broadcasts);
});

// ─── BANS ────────────────────────────────────────────────────────────────────

app.get('/api/bans', auth, (req, res) => {
  res.json(store.bans);
});

app.post('/api/bans/:uid/unban', auth, (req, res) => {
  unbanUser(req.params.uid);
  wsBroadcast({ type: 'user_unbanned', userId: req.params.uid });
  res.json({ ok: true });
});

// ─── START ───────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`[SERVER] Running on http://localhost:${PORT}`);
  spawnAll();
  // cek expired rentals tiap 5 menit
  setInterval(checkExpiredRentals, 5 * 60 * 1000);
});

// bot-manager.js — manage semua bot instance
// spawn bot saat ditambah, kill saat dihapus/dimatikan

import { createBotInstance } from './bot-worker.js';
import { store } from './data.js';

const instances = new Map(); // botId -> instance

let _wsBroadcast = () => {};

export function setWsBroadcast(fn) {
  _wsBroadcast = fn;
}

export function spawnBot(botData) {
  if (instances.has(botData.id)) {
    killBot(botData.id);
  }
  if (!botData.active) return;
  try {
    const instance = createBotInstance(botData, _wsBroadcast);
    instances.set(botData.id, instance);
    console.log(`[BOT] Spawned: ${botData.name} (id:${botData.id})`);
  } catch (e) {
    console.error(`[BOT] Failed to spawn ${botData.name}:`, e.message);
  }
}

export function killBot(botId) {
  const inst = instances.get(botId);
  if (inst) {
    try { inst.stop(); } catch (_) {}
    instances.delete(botId);
    console.log(`[BOT] Killed: id=${botId}`);
  }
}

export function spawnAll() {
  store.bots.forEach(b => {
    if (b.active) spawnBot(b);
  });
}

export async function broadcastToRentedBots(text) {
  let total = 0;
  for (const [botId, inst] of instances) {
    try {
      const count = await inst.broadcast(text);
      total += count;
    } catch (_) {}
  }
  return total;
}

export async function sendToUser(botId, telegramUserId, text) {
  const inst = instances.get(botId);
  if (!inst) throw new Error('Bot instance not running');
  await inst.sendToUser(telegramUserId, text);
}

export function getRunningBotIds() {
  return [...instances.keys()];
}

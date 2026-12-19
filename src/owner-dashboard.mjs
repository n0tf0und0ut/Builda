import { ownerHomeText } from './owner-navigation.mjs';
const messageIdOf = (message) => {
  const id = Number(message?.message_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const recoveryPrefix = 'owner-dashboard-resume:';
const resetPrefix = 'owner-dashboard-reset:';
async function retireDashboard(api, chatId, previous, current) {
  if (previous != null && previous !== current && typeof api.deleteMessage === 'function') {
    await api.deleteMessage(chatId, previous).catch(() => {});
  }
}
const recovery = /^owner-dashboard-(resume|reset):([0-9a-f-]{36})$/i;
const pendingText = 'Telegram did not confirm delivery of the owner dashboard. If a dashboard did arrive, use its Resume dashboard button. Otherwise open the menu again after two minutes for recovery options.';

const shopRecovery = /^shop-dashboard-(resume|reset):([0-9a-f-]{36})$/i;
export async function recoverOwnerDashboard({ api, store, ownerId, callback, mainMenu, kind = 'owner' }) {
  const shop=kind==='shop';
  const match = (shop?shopRecovery:recovery).exec(String(callback?.data ?? ''));
  if (!match) return false;
  const [, action, ticket] = match;
  if (action === 'reset') {
    const reset = typeof store.abandonDashboardClaim === 'function' && await store.abandonDashboardClaim(ownerId, ticket);
    await api.answerCallback(callback.id, reset ? shop?'Recovery cleared. Send /recover to recreate the shop screen.':'Recovery cleared. Send /recover to recreate the dashboard.' : 'This recovery request is no longer current.').catch(() => {});
    return true;
  }
  const id = messageIdOf(callback.message);
  const before = typeof store.ownerDashboard === 'function' ? await store.ownerDashboard(ownerId) : null;
  const restored = id !== null && typeof store.finishDashboard === 'function' &&
    await store.finishDashboard(ownerId, ticket, id);
  // The send can have committed even if installing the final keyboard failed.
  // A Resume button on the canonical message can reinstall it without writing.
  const after = !restored && before ? await store.ownerDashboard(ownerId) : null;
  const current = id !== null && after?.messageId === id && !after.pending;
  await api.answerCallback(callback.id, restored || current ? 'Dashboard recovered.' : 'This dashboard recovery is no longer current.').catch(() => {});
  if (restored || current) await api.editMessage(callback.message.chat.id, id,
    shop?'Shop\nChoose where to go.':ownerHomeText, mainMenu).catch(() => {});
  if (restored) await retireDashboard(api, callback.message.chat.id, before?.messageId, id);
  return true;
}

export async function showOwnerDashboard({ api, store, ownerId, chat, source, text, keyboard, kind = 'owner', replace = false }) {
  const shop=kind==='shop';
  const sourceId = messageIdOf(source);
  // Lightweight adapters predating the PostgreSQL dashboard state retain legacy behavior.
  if (typeof store.ownerDashboard !== 'function') {
    if (sourceId !== null) {
      try { await api.editMessage(chat.id, sourceId, text, keyboard); return; }
      catch (error) { if (error?.editOutcome !== 'missing-target') return; }
    }
    await api.sendMessage(chat.id, text, keyboard);
    return;
  }

  let dashboard = await store.ownerDashboard(ownerId);
  if (sourceId !== null && dashboard.messageId === null && !dashboard.pending) {
    await store.adoptDashboard(ownerId, sourceId);
    dashboard = await store.ownerDashboard(ownerId);
  }
  if (dashboard.pending) {
    if (sourceId === null) {
      const reset = dashboard.resetTicket;
      const markup = reset ? { inline_keyboard: [[{
        text: 'I checked; no dashboard arrived', callback_data: (shop?'shop-dashboard-reset:':resetPrefix) + reset,
      }]] } : undefined;
      const guidance = reset
        ? 'Check this private chat first. If a new dashboard arrived, tap Resume dashboard there. Only use the button below if no dashboard arrived. It clears the stalled attempt without sending a new dashboard.'
        : shop?'Telegram did not confirm delivery of the shop screen. If it arrived, tap Resume dashboard there. Otherwise send /recover again after two minutes.':pendingText;
      await api.sendMessage(chat.id, String(text).slice(0, 3000) + '\n\n' + guidance, markup);
    }
    return;
  }
  if (dashboard.messageId !== null && !replace) {
    try { await api.editMessage(chat.id, dashboard.messageId, text, keyboard); return; }
    catch (error) { if (error?.editOutcome !== 'missing-target') return; }
  }

  const ticket = crypto.randomUUID();
  if (!await store.claimDashboard(ownerId, dashboard.messageId, ticket)) return;
  const recoverableKeyboard = { inline_keyboard: [[{ text: 'Resume dashboard', callback_data: (shop?'shop-dashboard-resume:':recoveryPrefix) + ticket }]] };
  let sent;
  try { sent = await api.sendMessage(chat.id, text, recoverableKeyboard); }
  catch (error) {
    // An explicit Telegram 4xx rejection other than timeout is non-application.
    // A socket failure, gateway failure or timeout cannot prove no message exists.
    if (error?.code === 'TELEGRAM_API_ERROR' && error.status >= 400 && error.status < 500 && error.status !== 408)
      await store.finishDashboard(ownerId, ticket, replace ? dashboard.messageId : null);
    if (replace) await api.sendMessage(chat.id,
      'I couldn’t confirm a new dashboard. If one arrived, tap Resume dashboard. If not, try /recover again in two minutes.').catch(() => {});
    return;
  }
  const sentId = messageIdOf(sent);
  if (sentId === null) return;
  const committed = await store.finishDashboard(ownerId, ticket, sentId);
  if (committed) {
    await api.editMessage(chat.id, sentId, text, keyboard).catch(() => {});
    // Never remove the old dashboard until the new one is confirmed and saved.
    if (replace) await retireDashboard(api, chat.id, dashboard.messageId, sentId);
  }
}

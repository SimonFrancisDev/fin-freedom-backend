import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const wallet = '0x0000000000000000000000000000000000000001';
const hash = code => crypto.createHash('sha256').update(code).digest('hex');

function harness() {
  const row = { walletAddress: wallet, status: 'unsubscribed', preferences: { paymentReceived: true } };
  const attempts = [];
  const messages = [];
  const context = vm.createContext({
    crypto, console, Date,
    env: { TELEGRAM_ENABLED: true, TELEGRAM_USER_NOTIFICATIONS_ENABLED: true,
      TELEGRAM_BOT_TOKEN: 'test-only', TELEGRAM_BOT_USERNAME: 'test_bot', NOTIFICATION_DELIVERY_RETRY_BASE_DELAY_MS: 1000 },
    requireWalletProof({ walletAddress, signature }) {
      if (signature !== 'verified-test-proof') throw new Error('Wallet proof required');
      return walletAddress.toLowerCase();
    },
    normalizeWalletAddress: value => value.toLowerCase(),
    TelegramSubscription: {
      async updateOne(filter, update) { assert.equal(filter.walletAddress, wallet); Object.assign(row, update.$set); },
      findOne(filter) {
        const match = (!filter.walletAddress || filter.walletAddress === row.walletAddress) &&
          (!filter.status || filter.status === row.status) &&
          (!filter.verificationCodeHash || filter.verificationCodeHash === row.verificationCodeHash) &&
          (!filter.verificationExpiresAt || row.verificationExpiresAt > filter.verificationExpiresAt.$gt);
        const result = match ? row : null;
        return { lean: async () => result, then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); } };
      },
    },
    NotificationDeliveryAttempt: { async create(value) { attempts.push(value); return value; } },
    fetch: async (url, options) => { messages.push(JSON.parse(options.body)); return { ok: true }; },
  });
  row.save = async () => {};
  const source = readFileSync(new URL('../src/services/notifications/telegramService.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(source, context);
  return { context, row, attempts, messages };
}
const notification = { _id: 'notification-test', walletAddress: wallet, notificationType: 'payment_received' };

test('reconnecting requires wallet authorization and remains pending until Telegram verification', async () => {
  const h = harness();
  await assert.rejects(h.context.startTelegramLink({ walletAddress: wallet }), /Wallet proof required/);
  assert.equal(h.row.status, 'unsubscribed');
  const result = await h.context.startTelegramLink({ walletAddress: wallet, signature: 'verified-test-proof' });
  assert.equal(h.row.status, 'pending');
  assert.equal(h.row.verificationCodeHash, hash(result.verificationCode));
  assert.equal(result.expiresInSeconds, 600);
  assert.equal(h.messages.length, 0);
  await h.context.dispatchTelegramNotification(notification);
  assert.equal(h.attempts[0].status, 'skipped');
  assert.equal(h.attempts[0].lastError, 'No active Telegram subscription');
});

test('expired or missing webhook codes cannot silently reactivate a wallet', async () => {
  const h = harness();
  Object.assign(h.row, { status: 'pending', verificationCodeHash: hash('123456'), verificationExpiresAt: new Date(0) });
  assert.equal((await h.context.handleTelegramWebhook({})).ignored, true);
  const result = await h.context.handleTelegramWebhook({ message: { text: '/start 123456', chat: { id: 42 }, from: { id: 42 } } });
  assert.equal(result.linked, false);
  assert.equal(h.row.status, 'pending');
  assert.equal(h.messages.length, 0);
});

test('a fresh verified Telegram code enables subsequent alerts without replaying skipped alerts', async () => {
  const h = harness();
  const link = await h.context.startTelegramLink({ walletAddress: wallet, signature: 'verified-test-proof' });
  const result = await h.context.handleTelegramWebhook({ message: {
    text: '/start ' + link.verificationCode, chat: { id: 42 }, from: { id: 42 },
  } });
  assert.equal(result.linked, true);
  assert.equal(h.row.status, 'active');
  assert.equal(h.row.chatId, '42');
  assert.equal(h.row.verificationCodeHash, '');
  assert.equal(h.attempts.length, 0);
  assert.equal(h.messages.length, 1);
  await h.context.dispatchTelegramNotification(notification);
  assert.equal(h.attempts[0].status, 'queued');
  await h.context.unsubscribeTelegram(wallet, { signature: 'verified-test-proof' });
  await h.context.dispatchTelegramNotification(notification);
  assert.equal(h.attempts[1].status, 'skipped');
});

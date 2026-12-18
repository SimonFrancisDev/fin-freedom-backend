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
  function addAttempt(doc) {
    const record = { status: 'queued', attemptCount: 0, channel: 'telegram', ...doc };
    attempts.push(record);
    return record;
  }
  function snapshot(record) {
    return record && { ...record, async save() { Object.assign(record, this); } };
  }
  const idOf = id => id?._id || id;
  const attemptStore = {
    findOne(key) {
      const get = () => attempts.find(a => idOf(a.notificationId) === key.notificationId && a.channel === key.channel);
      return { then(resolve, reject) { return Promise.resolve(get()).then(resolve, reject); },
        sort() { return this; }, select() { return this; }, lean: async () => get() };
    },
    async exists(key) {
      return attempts.some(a => a._id !== key._id.$ne && idOf(a.notificationId) === key.notificationId &&
        (a.sentAt || ['sending', 'uncertain', 'sent'].includes(a.status) || (a.attemptCount > 0 && !a.dispatchStartedAt)));
    },
    async findOneAndUpdate(filter, update, opts) {
      let record = attempts.find(a => a._id === filter._id);
      if (opts.upsert) {
        if (!record) record = addAttempt({ _id: filter._id, ...update.$setOnInsert });
      } else {
        assert.equal(opts.writeConcern.w, 'majority');
        if (!record || record.status !== filter.status || (record.nextRetryAt && record.nextRetryAt > filter.$or[1].nextRetryAt.$lte)) return null;
        Object.assign(record, update.$set);
        record.attemptCount += update.$inc?.attemptCount || 0;
      }
      return snapshot(record);
    },
    find() { return { populate() { return this; }, sort() { return this; },
      limit: async n => attempts.filter(a => a.status === 'queued' && (!a.nextRetryAt || a.nextRetryAt <= new Date())).slice(0, n).map(snapshot) }; },
  };
  const context = vm.createContext({
    crypto, console, Date, AbortSignal,
    env: { TELEGRAM_ENABLED: true, TELEGRAM_USER_NOTIFICATIONS_ENABLED: true,
      TELEGRAM_BOT_TOKEN: 'test-only', TELEGRAM_BOT_USERNAME: 'test_bot', NOTIFICATION_DELIVERY_RETRY_BASE_DELAY_MS: 1000,
      NOTIFICATION_DELIVERY_RETRY_LIMIT: 3 },
    requireWalletProof({ walletAddress, signature }) {
      if (signature !== 'verified-test-proof') throw new Error('Wallet proof required');
      return walletAddress.toLowerCase();
    },
    normalizeWalletAddress: value => value.toLowerCase(),
    TelegramSubscription: {
      async updateOne(filter, update) { assert.equal(filter.walletAddress, wallet); Object.assign(row, update.$set || update.$max); },
      async findOneAndUpdate(filter, update) {
        if (row.status !== filter.status || row.verificationCodeHash !== filter.verificationCodeHash ||
          !(row.verificationExpiresAt > filter.verificationExpiresAt.$gt)) return null;
        return Object.assign(row, update.$set);
      },
      findOne(filter) {
        const match = (!filter.walletAddress || filter.walletAddress === row.walletAddress) &&
          (!filter.status || filter.status === row.status) &&
          (!filter.verificationCodeHash || filter.verificationCodeHash === row.verificationCodeHash) &&
          (!filter.verificationExpiresAt || row.verificationExpiresAt > filter.verificationExpiresAt.$gt);
        const result = match ? row : null;
        return { lean: async () => result, then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); } };
      },
    },
    NotificationDeliveryAttempt: attemptStore,
    fetch: async (url, options) => { messages.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: messages.length } }) }; },
  });
  row.save = async () => {};
  const source = readFileSync(new URL('../src/services/notifications/telegramService.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(source, context);
  return { context, row, attempts, messages, addAttempt };
}
const notification = { _id: 'notification-test', walletAddress: wallet, notificationType: 'payment_received' };

test('token display units are not converted twice, including legacy queued integers', () => {
  const h = harness();
  for (const type of ['token_reward_minted', 'token_reward_eligibility']) {
    for (const tokenSymbol of ['FGT', 'FGTr']) {
      for (const [amount, expected] of [['10', '10.00'], ['50', '50.00'], ['10.5', '10.50'],
        ['0', '0.00'], ['0.000001', '0.000001'], ['12345678901234567890', '12345678901234567890.00']]) {
        assert.equal(h.context.normalizeTemplateParams(type, { amount, tokenSymbol }).amount, expected);
      }
      assert.equal(h.context.normalizeTemplateParams(type, { amount: '50000000', amountUnits: 'raw' }).amount, '50.00');
    }
  }
  assert.equal(h.context.normalizeTemplateParams('payment_received', { amount: '10.00' }).amount, '10.00');
});

test('personal queued notifications never fall back to admin after unsubscribe or deletion', async () => {
  for (const linked of [notification, null, 'unpopulated-notification-id']) {
    const h = harness();
    h.context.env.TELEGRAM_ADMIN_CHAT_ID = 'admin-only';
    const attempt = h.addAttempt({ _id: notification._id, notificationId: linked, walletAddress: wallet });
    await h.context.sendTelegramAttempt(attempt);
    assert.equal(attempt.status, 'skipped');
    assert.equal(h.messages.length, 0);
  }
});

test('sender rechecks category consent and uses only the active personal chat', async () => {
  const h = harness();
  h.context.env.TELEGRAM_ADMIN_CHAT_ID = 'admin-only';
  Object.assign(h.row, { status: 'active', chatId: 'personal-chat' });
  h.row.preferences.paymentReceived = false;
  const attempt = id => h.addAttempt({ _id: id, notificationId: { ...notification, _id: id }, walletAddress: wallet });
  const disabled = attempt('disabled');
  await h.context.sendTelegramAttempt(disabled);
  assert.equal(disabled.status, 'skipped');
  assert.equal(h.messages.length, 0);
  h.row.preferences.paymentReceived = true;
  const allowed = attempt('allowed');
  await h.context.sendTelegramAttempt(allowed);
  assert.equal(allowed.status, 'sent');
  assert.equal(h.messages[0].chat_id, 'personal-chat');
  await h.context.sendTelegramAttempt(allowed);
  assert.equal(h.messages.length, 1);
  const admin = h.addAttempt({ _id: 'admin', notificationId: null, walletAddress: '', message: 'Explicit admin alert' });
  await h.context.sendTelegramAttempt(admin);
  assert.equal(h.messages[1].chat_id, 'admin-only');
});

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
  assert.equal(h.attempts.length, 1);
  await h.context.dispatchTelegramNotification({ ...notification, _id: 'another-event' });
  assert.equal(h.attempts[1].status, 'skipped');
});

function activeQueue() {
  const h = harness();
  Object.assign(h.row, { status: 'active', chatId: 'test-chat' });
  const add = (id, logIndex, override = {}) => h.addAttempt({ _id: id, walletAddress: wallet,
    notificationId: { ...notification, _id: id, chainId: 137, txHash: '0xabc', logIndex,
      i18nParams: { amount: '10.00' } }, ...override });
  return { ...h, add, run: () => h.context.processTelegramDeliveryQueue() };
}

test('simultaneous enqueue requests share one delivery row; repeat dispatch does not reset it', async () => {
  const h = activeQueue();
  await Promise.all(Array.from({ length: 10 }, () => h.context.dispatchTelegramNotification(notification)));
  assert.equal(h.attempts.length, 1);
  h.attempts[0].status = 'sent';
  await h.context.dispatchTelegramNotification(notification);
  assert.equal(h.attempts.length, 1);
  assert.equal(h.attempts[0].status, 'sent');
});

test('overlapping queue runs send once per event, not once per amount or transaction', async () => {
  const h = activeQueue();
  h.add('a', 7); h.add('b', 8);
  const runs = await Promise.all(Array.from({ length: 8 }, h.run));
  assert.equal(runs.reduce((n, r) => n + r.sent, 0), 2);
  assert.equal(h.messages.length, 2);
  assert.equal(new Set(h.messages.map(m => m.text)).size, 2);
  for (const row of h.attempts) { assert.equal(row.attemptCount, 1); assert.ok(row.telegramMessageId); }
});

test('metadata failure after acceptance cannot requeue a sent message', async () => {
  const h = activeQueue();
  h.add('a', 7);
  h.context.TelegramSubscription.updateOne = async () => { throw Error('fixture'); };
  await h.run(); await h.run();
  assert.equal(h.messages.length, 1);
  assert.equal(h.attempts[0].status, 'sent');
});

test('lost response, malformed acknowledgment and server error are held without automatic retry', async () => {
  for (const reply of [async () => { throw Error('timeout'); },
    async () => ({ ok: true, json: async () => ({}) }),
    async () => ({ ok: false, status: 502, json: async () => ({ ok: false, error_code: 502 }) })]) {
    const h = activeQueue(); const row = h.add('a', 7);
    let count = 0;
    h.context.fetch = async () => { count++; return reply(); };
    assert.equal((await h.run()).uncertain, 1);
    await h.run();
    assert.equal(count, 1); assert.equal(row.status, 'uncertain');
  }
});

test('confirmed rate limit waits before retry; permanent rejection is never requeued', async () => {
  const h = activeQueue(); const row = h.add('a', 7);
  let status = 429;
  let count = 0;
  h.context.fetch = async () => { count++; return { ok: false, status, json: async () =>
    ({ ok: false, error_code: status, parameters: { retry_after: 30 } }) }; };
  await h.run(); await h.run();
  assert.equal(count, 1); assert.equal(row.status, 'queued');
  assert.ok(row.nextRetryAt > Date.now() + 29000);
  row.nextRetryAt = new Date(0); status = 403;
  await h.run(); await h.run();
  assert.equal(count, 2); assert.equal(row.status, 'failed');
});

test('lost local acknowledgment after send leaves the claim non-replayable', async () => {
  const h = activeQueue(); const row = h.add('a', 7);
  const store = h.context.NotificationDeliveryAttempt;
  const claim = store.findOneAndUpdate.bind(store);
  store.findOneAndUpdate = async (...args) => {
    const doc = await claim(...args);
    doc.save = async () => { throw Error('local ack not persisted'); };
    return doc;
  };
  await assert.rejects(h.run(), /not persisted/);
  await h.run();
  assert.equal(h.messages.length, 1); assert.equal(row.status, 'sending');
});

test('historical siblings send at most once and do not replay a previously acknowledged send', async () => {
  for (const alreadySent of [false, true]) {
    const h = activeQueue();
    h.add('event', 4, { _id: 'legacy-1' });
    h.add('event', 4, { _id: 'legacy-2', status: alreadySent ? 'sent' : 'queued' });
    await Promise.all([h.run(), h.run()]);
    assert.equal(h.messages.length, alreadySent ? 0 : 1);
  }
  const h = activeQueue();
  h.add('legacy', 7, { attemptCount: 1 });
  await h.run(); assert.equal(h.messages.length, 0); assert.equal(h.attempts[0].status, 'uncertain');
});

test('redelivered link webhook produces only one confirmation per link code', async () => {
  const h = harness();
  const { verificationCode: code } = await h.context.startTelegramLink({ walletAddress: wallet, signature: 'verified-test-proof' });
  const update = { message: { text: '/start ' + code, chat: { id: 42 } } };
  const results = await Promise.all([h.context.handleTelegramWebhook(update), h.context.handleTelegramWebhook(update)]);
  assert.equal(results.filter(r => r.linked).length, 1); assert.equal(h.messages.length, 1);
});

test('rate limit retries stop at the configured ceiling', async () => {
  const h = activeQueue(); const row = h.add('a', 7);
  let sends = 0;
  h.context.fetch = async () => { sends++; return { ok: false, status: 429,
    json: async () => ({ ok: false, error_code: 429 }) }; };
  for (let i = 0; i < 5; i++) {
    row.nextRetryAt = new Date(0);
    await h.run();
  }
  assert.equal(sends, 3); assert.equal(row.status, 'failed');
});

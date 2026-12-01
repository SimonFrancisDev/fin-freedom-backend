import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Link real module code to isolated collaborators; never load app configuration or databases.
async function isolated(file, dependencies, globals = {}, exports = '') {
  const context = vm.createContext({ console: { log() {}, warn() {}, error() {} }, ...globals });
  const source = await readFile(new URL('../src/' + file, import.meta.url), 'utf8');
  const module = new vm.SourceTextModule(source + exports, { context });
  await module.link((name) => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
    const values = dependencies[name];
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

function clock() {
  let now = 1000000;
  const timers = new Map();
  return {
    timers,
    globals: {
      Date: class extends Date { static now() { return now; } },
      setTimeout(fn, ms) { const id = { unref() {} }; timers.set(id, { fn, ms }); return id; },
      clearTimeout(id) { timers.delete(id); },
      setInterval() { throw new Error('Periodic polling is forbidden'); },
      clearInterval() {},
    },
    advance(ms) { now += ms; },
    async fire() {
      assert.equal(timers.size, 1);
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      now += timer.ms;
      await timer.fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    },
  };
}

async function providerHarness(urls = ['https://rpc.invalid']) {
  const time = clock();
  const module = await isolated('blockchain/provider.js', {
    'ethers': {
      FetchRequest: class { constructor(url) { this.url = url; } },
      JsonRpcProvider: class { constructor(request) { this.url = request.url; } },
      WebSocketProvider: class { constructor() { throw new Error('Unexpected socket'); } },
    },
    '../config/env.js': { default: {
      CHAIN_ID: 137, RPC_URLS: urls, WS_RPC_URLS: [], RPC_MAX_RPS: 10000,
      RPC_MAX_CONCURRENCY: 1, RPC_RETRY_ATTEMPTS: 5,
    } },
  }, time.globals, '\nexport function testSlots() { return activeRpcCalls; }');
  return { module, time };
}

async function realtimeHarness(recover) {
  const time = clock();
  const providers = [];
  const contract = { target: '0x0000000000000000000000000000000000000001', interface: {} };
  const module = await isolated('services/realtimeEventIndexer.js', {
    'ethers': {
      Contract: class { async on() {} off() {} },
      WebSocketProvider: class {
        constructor() { providers.push(this); this.websocket = { addEventListener() {}, removeEventListener() {} }; }
        async getBlockNumber() { return 100; }
        async destroy() { this.destroyed = true; }
      },
    },
    '../config/env.js': { default: {
      CHAIN_ID: 137, WS_RPC_URLS: ['wss://rpc.invalid'], REALTIME_SUBSCRIPTION_DELAY_MS: -1,
      REALTIME_EVENT_QUEUE_CONCURRENCY: 1, REALTIME_EVENT_QUEUE_MAX: 1,
    } },
    '../blockchain/provider.js': { isOutOfCreditsError: error => /capacity|credits/.test(error?.message || '') },
    '../blockchain/contracts.js': { getContracts: () => ({ registration: contract }) },
    '../blockchain/historicalOrbitRepair.js': { historicalOrbitRepairEventNames: [] },
    '../blockchain/freedomPlusContracts.js': { getFreedomPlusContractEntries: () => [] },
    './freedomPlusIndexerService.js': { notifyFreedomPlusRealtimeEvent() {}, requestFreedomPlusConfirmedRecovery() {} },
    './indexerService.js': {
      runConfirmedIndexerRecovery: recover,
      getBlockCached: async () => { throw new Error('Mock block read failed'); },
      ...Object.fromEntries(['saveReceiptLog', 'saveRegistrationLog', 'saveOrbitLog', 'saveTokenLog',
        'saveEscrowLog', 'saveActivationSummaryLog', 'saveFinancialEventLog'].map(key => [key, () => {
        throw new Error('Unexpected database write');
      }])),
    },
  }, time.globals, '\nexport { attachListener, processRealtimeEvent, scheduleReconnect };' +
    '\nexport function fillQueue() { activeEventSaves = 1; eventQueue.push({}); }');
  return { module, time, providers };
}

async function plusHarness(readHead) {
  const time = clock();
  const module = await isolated('services/freedomPlusIndexerService.js', {
    'ethers': { WebSocketProvider: class { constructor() { throw new Error('Unexpected socket'); } } },
    '../config/env.js': { default: {
      CHAIN_ID: 137, FREEDOM_PLUS_ENABLED: true, FREEDOM_PLUS_REALTIME_ENABLED: true,
      FREEDOM_PLUS_STARTUP_REPLAY_ENABLED: true, SYNC_CONFIRMATIONS: 2,
    } },
    '../blockchain/provider.js': {
      getProvider: () => ({ getNetwork: async () => ({ chainId: 137 }), getBlockNumber: readHead }),
      safeRpcCall: fn => fn({ getNetwork: async () => ({ chainId: 137 }), getBlockNumber: readHead }),
    },
    '../blockchain/freedomPlusContracts.js': { getFreedomPlusContractEntries: () => [] },
    '../models/FreedomPlusEvent.js': { default: {} },
    '../models/FreedomPlusSyncState.js': { default: {} },
    './freedomPlusProjectionService.js': { projectFreedomPlusEvent() {}, reconcileFreedomPlusLedgerWallets: async () => ({}) },
  }, time.globals);
  return { module, time };
}

if (!vm.SourceTextModule) {
  test('isolated RPC recovery regressions', () => {
    const result = spawnSync(process.execPath,
      ['--experimental-vm-modules', '--test', fileURLToPath(import.meta.url)],
      { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
} else {
  for (const error of [
    { code: -32600, message: 'Monthly capacity limit exceeded.' },
    { code: 'SERVER_ERROR', shortMessage: 'server response 403 Forbidden', info: {
      responseStatus: '403 Forbidden', responseBody: '{"error":{"message":"Monthly capacity limit exceeded."}}',
    } },
    new Error('402 payment required'),
  ]) {
    test('quota blocks repeated calls, releases concurrency slot and recovers after cooldown: ' + (error.message || error.code), async () => {
      const { module, time } = await providerHarness();
      let calls = 0;
      await assert.rejects(module.safeRpcCall(async () => { calls++; throw error; }));
      assert.equal(calls, 1);
      await assert.rejects(module.safeRpcCall(async () => { calls++; return 137; }));
      assert.equal(calls, 1);
      assert.equal(module.testSlots(), 0);
      time.advance(120001);
      assert.equal(await module.safeRpcCall(async () => { calls++; return 137; }), 137);
      assert.equal(calls, 2);
    });
  }

  test('quota still allows an independent healthy provider', async () => {
    const { module } = await providerHarness(['https://a.invalid', 'https://b.invalid']);
    const calls = [];
    const result = await module.safeRpcCall(async provider => {
      calls.push(provider.url);
      if (provider.url.includes('a.invalid')) throw new Error('Monthly capacity limit exceeded.');
      return 137;
    });
    assert.equal(result, 137);
    assert.equal(calls.length, 2);
  });

  test('contract reverts are not retried', async () => {
    const { module } = await providerHarness();
    let calls = 0;
    await assert.rejects(module.safeRpcCall(async () => { calls++; throw new Error('execution reverted'); }));
    assert.equal(calls, 1);
    assert.equal(module.testSlots(), 0);
  });

  for (const incomplete of [false, true]) {
    test('base catch-up retries ' + (incomplete ? 'partial results' : 'failed reads') + ' and stops when healthy', async () => {
      let attempts = 0;
      const { module, time } = await realtimeHarness(async () => {
        if (++attempts === 1) {
          if (incomplete) return { safeBlock: 98, ordered: { results: [{ status: 'cooldown', lagBlocks: 20 }] } };
          throw new Error('Mock HTTP outage');
        }
        return { safeBlock: 100, ordered: { results: [{ status: 'idle', lagBlocks: 0 }] } };
      });
      await module.startRealtimeEventIndexer();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      assert.equal(time.timers.size, 1);
      await time.fire();
      assert.equal(attempts, 2);
      assert.equal(time.timers.size, 0);
      await module.stopRealtimeEventIndexer();
    });
  }

  test('stop cancels pending catch-up and socket reconnect', async () => {
    const { module, time, providers } = await realtimeHarness(async () => { throw new Error('Mock failure'); });
    await module.startRealtimeEventIndexer();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    module.scheduleReconnect(new Error('Mock socket close'));
    await module.stopRealtimeEventIndexer();
    assert.equal(time.timers.size, 0);
    assert.equal(providers[0].destroyed, true);
  });

  test('failed recovery is coalesced with capped backoff, not a tight retry loop', async () => {
    const { module, time } = await realtimeHarness(async () => { throw new Error('Mock prolonged outage'); });
    await module.startRealtimeEventIndexer();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const delays = [];
    for (let i = 0; i < 6; i++) {
      assert.equal(time.timers.size, 1);
      delays.push([...time.timers.values()][0].ms);
      await time.fire();
    }
    assert.deepEqual(delays, [24000, 48000, 96000, 120000, 120000, 120000]);
    await module.stopRealtimeEventIndexer();
    assert.equal(time.timers.size, 0);
  });

  test('deterministic historical decoding errors do not trigger automatic RPC retries', async () => {
    let attempts = 0;
    const { module, time } = await realtimeHarness(async () => {
      attempts++;
      return { safeBlock: 100, ordered: {
        results: [{ status: 'cooldown', lagBlocks: 10 }],
        errors: [{ key: 'registration', error: '[PARSE_LOG_EMPTY] registration historical event' }],
      } };
    });
    await module.startRealtimeEventIndexer();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.equal(attempts, 1);
    assert.equal(time.timers.size, 0);
    await module.stopRealtimeEventIndexer();
  });

  test('an ordered pass retains a decoding error even when its final result is cooldown', async () => {
    const source = await readFile(new URL('../src/services/indexerService.js', import.meta.url), 'utf8');
    const start = source.indexOf('export async function runIndexerCycle(');
    const end = source.indexOf('export async function runIndexerPass(', start);
    assert.ok(start >= 0 && end > start);
    let goodPasses = 0;
    const context = vm.createContext({
      console: { error() {} }, buildErrorMessage: error => error.message,
      processTargetChunk: async ({ target }) => {
        if (target.key === 'registration') {
          if (!goodPasses) throw new Error('[PARSE_LOG_EMPTY] historical event');
          return { key: target.key, status: 'cooldown', processed: false };
        }
        return { key: target.key, status: goodPasses++ ? 'idle' : 'synced', processed: goodPasses === 1 };
      },
    });
    const module = new vm.SourceTextModule(source.slice(start, end), { context });
    await module.link(() => { throw new Error('Unexpected import'); });
    await module.evaluate();
    const result = await module.namespace.runIndexerCycle({
      chainId: 137, safeBlock: 100, latestBlock: 102,
      targets: [{ key: 'registration' }, { key: 'orbit' }],
    });
    assert.equal(result.results[0].status, 'cooldown');
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].error, /PARSE_LOG_EMPTY/);
  });

  test('socket quota rejection waits for quota cooldown and coalesces duplicate reconnect requests', async () => {
    const { module, time } = await realtimeHarness(async () => ({ safeBlock: 98 }));
    await module.startRealtimeEventIndexer();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    module.scheduleReconnect(new Error('Monthly capacity limit exceeded.'));
    module.scheduleReconnect(new Error('Monthly capacity limit exceeded.'));
    assert.equal(time.timers.size, 1);
    assert.equal([...time.timers.values()][0].ms, 120000);
    await module.stopRealtimeEventIndexer();
  });

  test('an event failure during catch-up requests one follow-up, retaining its confirmation boundary', async () => {
    let release, attempts = 0;
    const { module, time } = await realtimeHarness(async () => {
      attempts++;
      if (attempts === 1) return new Promise(resolve => { release = resolve; });
      return { safeBlock: 101 };
    });
    await module.startRealtimeEventIndexer();
    await module.processRealtimeEvent({ contract: {}, eventName: 'Registered', log: { blockNumber: 101 } });
    assert.equal(time.timers.size, 0);
    release({ safeBlock: 98 });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.equal(time.timers.size, 1);
    await time.fire();
    assert.equal(attempts, 2);
    assert.equal(time.timers.size, 0);
    await module.stopRealtimeEventIndexer();
  });

  test('catch-up waits out an existing checkpoint lease instead of declaring success', async () => {
    let attempts = 0;
    const { module, time } = await realtimeHarness(async () => ({
      safeBlock: 100, ordered: { results: [{ status: ++attempts === 1 ? 'leased' : 'idle', lagBlocks: 0 }] },
    }));
    await module.startRealtimeEventIndexer();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await time.fire();
    assert.equal(attempts, 2);
    assert.equal(time.timers.size, 0);
    await module.stopRealtimeEventIndexer();
  });

  for (const overflow of [false, true]) {
    test((overflow ? 'queue overflow' : 'failed event save') + ' schedules confirmed recovery', async () => {
      const { module, time } = await realtimeHarness(async () => ({ safeBlock: 98 }));
      await module.startRealtimeEventIndexer();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const log = { blockNumber: 100, transactionHash: '0x1', index: 0 };
      if (overflow) {
        module.fillQueue();
        let handler;
        await module.attachListener({ async on(name, fn) { handler = fn; } }, 'Registered', 'registration');
        handler(log);
      } else {
        await module.processRealtimeEvent({ contract: {}, eventName: 'Registered', label: 'registration', log });
      }
      assert.equal(time.timers.size, 1);
      await module.stopRealtimeEventIndexer();
      assert.equal(time.timers.size, 0);
    });
  }

  test('Freedom Plus failed startup retries without polling and stops after success', async () => {
    let attempts = 0;
    const { module, time } = await plusHarness(async () => {
      if (++attempts === 1) throw new Error('Mock HTTP outage');
      return 100;
    });
    await module.startFreedomPlusIndexer({ sharedRealtime: true });
    assert.equal(time.timers.size, 1);
    await time.fire();
    assert.equal(attempts, 2);
    assert.equal(time.timers.size, 0);
    await module.stopFreedomPlusIndexer();
  });

  test('Freedom Plus stop cancels pending recovery', async () => {
    const { module, time } = await plusHarness(async () => { throw new Error('Mock HTTP outage'); });
    await module.startFreedomPlusIndexer({ sharedRealtime: true });
    assert.equal(time.timers.size, 1);
    await module.stopFreedomPlusIndexer();
    assert.equal(time.timers.size, 0);
  });
}

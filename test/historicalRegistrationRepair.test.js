import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Interface, ZeroAddress } from 'ethers';
import { historicalRegistrationRepairAbi, historicalRegistrationEventFields } from '../src/blockchain/historicalRegistrationRepair.js';

const baseAbi = JSON.parse(readFileSync(new URL('../src/blockchain/abis/registration.abi.json', import.meta.url)));
const iface = new Interface([...baseAbi, ...historicalRegistrationRepairAbi]);
const txHash = '0xf60d906cc61369abb59881abf3ebb98cf37dbf1b999e8812347ad7af5d0ceff4';
const registration = '0x02eca97e944ac66b0444fd5f61a716917e83cff5';
const account = '0xea2bcf620d164af63fba2f832c5f37e9eabdc528';
const parent = '0xb673c9d14da920f187d25cc793f1955a43284622';
const id1 = '0xce38722a72c9099d9237897e18b0cfb6d51c4470';
const plan = '0xff96f7bf8711c569241845fb9e0ed380522264aea00c17822e8c773c72ac96c0';

// Public event fields verified from the mainnet receipt using QuickNode, not a live test dependency.
const logs = [
  [account, 8, ZeroAddress, parent, plan],
  [account, 9, ZeroAddress, id1, plan],
  [parent, 8, id1, id1, plan],
  [parent, 9, id1, id1, plan],
].map((args, index) => ({
  ...iface.encodeEventLog('HistoricalMatrixParentRepaired', args),
  transactionHash: txHash, index: 2062 + index, blockNumber: 97368395,
  blockHash: '0x' + 'ab'.repeat(32),
}));

function harness(inputLogs = logs) {
  const source = readFileSync(new URL('../src/services/indexerService.js', import.meta.url), 'utf8');
  const save = source.slice(source.indexOf('export async function saveRegistrationLog('), source.indexOf('export async function saveEscrowLog(')).replace('export ', '');
  const process = source.slice(source.indexOf('async function processLogsForContract('), source.indexOf('function buildTargets('));
  assert.ok(process.length > 0 && process.length < 12000, 'Indexer function boundary changed');
  const writes = new Map();
  let referralCalls = 0;
  const context = vm.createContext({
    console: { log() {}, error() {} },
    historicalRegistrationEventFields,
    IndexedRegistrationEvent: { async updateOne(filter, update, options) {
      assert.equal(options.upsert, true);
      assert.deepEqual(Object.keys(update), ['$setOnInsert']);
      const key = `${filter.txHash}:${filter.logIndex}`;
      if (!writes.has(key)) writes.set(key, update.$setOnInsert);
    } },
    toLower: value => String(value).toLowerCase(),
    toDateFromSeconds: value => new Date(Number(value) * 1000),
    ensureReferralCodeForWallet: async () => { referralCalls++; },
    logDebug() {}, buildErrorMessage: error => error.message,
    safeRpcCall: fn => fn({ getLogs: async () => inputLogs }),
    getBlockCached: async () => ({ timestamp: 1794510000 }),
  });
  vm.runInContext(save + '\n' + process, context);
  return { writes, referralCalls: () => referralCalls,
    replay: () => context.processLogsForContract({ contract: { interface: iface }, contractKey: 'registration',
      contractAddress: registration, fromBlock: 97368362, toBlock: 97368461, chainId: 137 }),
    save: context.saveRegistrationLog,
  };
}

test('old interface cannot decode the actual repair event; additive interface can', () => {
  assert.equal(new Interface(baseAbi).parseLog(logs[0]), null);
  assert.equal(logs[0].topics[0], '0x7a5a5a4e0865c4045a79c1bc4794f1a0798c79ebf751b4bc7cbe60748fb872cb');
  assert.equal(iface.parseLog(logs[0]).name, 'HistoricalMatrixParentRepaired');
  for (const fragment of new Interface(baseAbi).fragments) {
    assert.ok(iface.fragments.some(candidate => candidate.format('json') === fragment.format('json')));
  }
});

test('parent repair is not a permanent sponsor change, payment or activation', () => {
  const fields = historicalRegistrationEventFields(iface.parseLog(logs[0]));
  assert.equal(fields.user, account);
  assert.equal(fields.referrer, '');
  assert.equal(fields.level, 8);
  assert.equal(fields.raw.previousParent, ZeroAddress);
  assert.equal(fields.raw.correctedParent, parent);
  assert.equal(fields.raw.planHash, plan);
  assert.equal(fields.amount, undefined);
  assert.equal(historicalRegistrationEventFields({ name: 'Registered' }), null);
});

test('ordered recovery records four repairs idempotently without registrations or financial side effects', async () => {
  const h = harness([...logs].reverse());
  await h.replay();
  await h.replay();
  assert.equal(h.writes.size, 4);
  assert.equal(h.referralCalls(), 0);
  assert.deepEqual([...h.writes.values()].map(row => row.logIndex), [2062, 2063, 2064, 2065]);
  for (const row of h.writes.values()) {
    assert.equal(row.eventName, 'HistoricalMatrixParentRepaired');
    assert.equal(row.referrer, '');
    assert.equal(row.chainId, 137);
    assert.equal(row.amount, undefined);
  }
});

test('an unknown event still fails closed rather than advancing recovery silently', async () => {
  const h = harness([{ ...logs[0], topics: ['0x' + 'ff'.repeat(32)], data: '0x' }]);
  await assert.rejects(h.replay(), /PARSE_LOG_EMPTY/);
  assert.equal(h.writes.size, 0);
});

test('normal registration still stores its sponsor and creates the referral code', async () => {
  const h = harness();
  await h.save(137, registration, logs[0], { name: 'Registered', args: { user: account, referrer: parent } }, { timestamp: 1794510000 });
  const row = [...h.writes.values()][0];
  assert.equal(row.user, account);
  assert.equal(row.referrer, parent);
  assert.equal(row.eventName, 'Registered');
  assert.equal(h.referralCalls(), 1);
});

test('HTTP interface and realtime subscription both include the historical event', () => {
  const contracts = readFileSync(new URL('../src/blockchain/contracts.js', import.meta.url), 'utf8');
  const realtime = readFileSync(new URL('../src/services/realtimeEventIndexer.js', import.meta.url), 'utf8');
  assert.match(contracts, /mergeAbi\(registrationAbi, historicalRegistrationRepairAbi\)/);
  assert.match(realtime, /\['registration', 'HistoricalMatrixParentRepaired'\]/);
  assert.match(realtime, /\['Registered', 'LevelActivated', 'HistoricalMatrixParentRepaired'\]\.includes\(parsed.name\)/);
});

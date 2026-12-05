import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProtocolFinancialMetrics as build } from '../src/protocolFinancialMetrics.js';

const units = value => String(BigInt(value) * 1000000n);
const row = (logIndex, extra = {}) => ({ chainId: 137, txHash: 'tx1', logIndex, activationId: '1', level: 2, blockNumber: 100, ...extra });
const activation = (extra = {}) => row(9, { activationAmount: units(20), systemCharge: units(2), totalEscrowLocked: '0', totalRecycleAllocated: '0', ...extra });
const charge = (log = 1, extra = {}) => row(log, { eventName: 'SystemChargeDistributedDetailed', systemChargeTotal: units(2), nftPoolAmount: '1600000', operationsAmount: '400000', ...extra });
const recycle = (log = 8, extra = {}) => row(log, { eventName: 'RecycleCompletedDetailed', recycleGross: units(20), ...extra });
const run = data => build({ chainId: 137, ...data });
const plusSource = (id, price, recycled = false) => row(recycled ? 30 : 20, {
  eventName: recycled ? 'RecycleCompleted' : 'PaidActivationSettled',
  args: recycled ? { recycleActivationId: id, repurchasePrice: price } : { activationId: id, price },
});
const plusCharge = (id, gross, log = 21) => row(log, {
  activationId: id, category: 'system_charge', amount: String(BigInt(gross) / 10n),
  details: { nftPoolAmount: String((BigInt(gross) / 10n) * 80n / 100n), operationsAmount: String(BigInt(gross) / 10n - (BigInt(gross) / 10n) * 80n / 100n) },
});

test('empty data produces genuine zero totals', () => {
  const value = run({});
  assert.equal(value.combined.activationVolumeRaw, 0n);
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 0n);
  assert.equal(value.combined.nftDistributedRaw, 0n);
});
test('activation volume and chargeable volume agree for an ordinary paid activation', () => {
  const value = run({ activations: [activation()], financial: [charge()] });
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 20000000n);
  assert.equal(value.combined.systemChargeRaw, 2000000n);
  assert.equal(value.combined.nftPoolReceivedRaw + value.combined.operationsReceivedRaw, 2000000n);
});
test('free representative setup creates no volume or charge', () => {
  const value = run({ activations: [activation({ activationAmount: '0', systemCharge: '0', isFounderRepFreeActivation: true })] });
  assert.equal(value.fFreedom.founderRepFreeActivationCount, 1);
  assert.equal(value.fFreedom.paidActivationCount, 0);
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 0n);
});
test('auto-upgrade activation counts once, without adding its escrow funding a second time', () => {
  const value = run({ activations: [activation({ isAutoUpgrade: true, totalEscrowLocked: units(3) })], financial: [charge()] });
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 20000000n);
});
test('a newly charged recycle contributes its recorded gross, not just its net payout', () => {
  const value = run({ activations: [activation()], financial: [charge(), charge(3), recycle()] });
  assert.equal(value.combined.activationVolumeRaw, 20000000n);
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 40000000n);
  assert.equal(value.combined.chargedRecycleVolumeRaw, 20000000n);
  assert.equal(value.combined.systemChargeRaw, 4000000n);
});
test('already charged recycle movements are not treated as new chargeable volume', () => {
  const value = run({ activations: [activation()], financial: [charge(), recycle(8, { recycleGross: units(18) })] });
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 20000000n);
  assert.equal(value.combined.recycleSettlementVolumeRaw, 18000000n);
  assert.equal(value.combined.chargedRecycleVolumeRaw, 0n);
});
test('nested equal-value recycles consume separate charge and completion records', () => {
  const value = run({ activations: [activation()], financial: [charge(), charge(3), charge(4), recycle(7), recycle(8)] });
  assert.equal(value.combined.chargeableSettlementVolumeRaw, 60000000n);
});
test('a single recycle completion cannot substantiate two charges', () => {
  assert.throws(() => run({ activations: [activation()], financial: [charge(), charge(3), charge(4), recycle()] }));
});
test('transaction and activation identities prevent unrelated matches', () => {
  assert.throws(() => run({ activations: [activation()], financial: [charge(1, { txHash: 'other' })] }));
});
test('missing charge or mismatched allocations fail closed instead of reporting zero', () => {
  assert.throws(() => run({ activations: [activation()] }));
  assert.throws(() => run({ activations: [activation()], financial: [charge(1, { nftPoolAmount: '1' })] }));
});
test('allocations that sum correctly but violate the 80/20 split are rejected', () => {
  assert.throws(() => run({ activations: [activation()], financial: [charge(1, {
    nftPoolAmount: '1000000', operationsAmount: '1000000',
  })] }));
  assert.throws(() => run({ plusEvents: [plusSource('fp', units(20))], plusLedger: [{
    ...plusCharge('fp', units(20)), details: { nftPoolAmount: '1000000', operationsAmount: '1000000' },
  }] }));
});
test('malformed and negative amounts cannot silently disappear', () => {
  for (const activationAmount of ['bad', '-10', null]) {
    assert.throws(() => run({ activations: [activation({ activationAmount })], financial: [charge()] }));
  }
});
test('foreign-chain records are excluded', () => {
  const value = run({ activations: [activation(), activation({ chainId: 80002 })], financial: [charge(), charge(1, { chainId: 80002 })] });
  assert.equal(value.combined.activationVolumeRaw, 20000000n);
});
test('identical event identities count once; conflicting duplicates fail closed', () => {
  const value = run({ activations: [activation(), activation()], financial: [charge(), charge()] });
  assert.equal(value.combined.activationVolumeRaw, 20000000n);
  assert.throws(() => run({ activations: [activation(), activation({ activationAmount: units(40) })], financial: [charge()] }));
});
test('Freedom Plus gross is not reconstructed from paid-out components', () => {
  const value = run({ plusEvents: [plusSource('fp1', units(150))], plusLedger: [plusCharge('fp1', units(150))] });
  assert.equal(value.freedomPlus.chargeableSettlementVolumeRaw, 150000000n);
  assert.equal(value.freedomPlus.systemChargeRaw, 15000000n);
});
test('Freedom Plus full reserve can defer charges until the recycle settlement', () => {
  const value = run({ plusEvents: [plusSource('held', units(50)), plusSource('recycle', units(50), true)], plusLedger: [plusCharge('recycle', units(50))] });
  assert.equal(value.freedomPlus.activationVolumeRaw, 50000000n);
  assert.equal(value.freedomPlus.chargeableSettlementVolumeRaw, 50000000n);
  assert.equal(value.freedomPlus.chargedRecycleVolumeRaw, 50000000n);
});
test('a Freedom Plus activation still entirely reserved is not a manufactured fee', () => {
  const value = run({ plusEvents: [plusSource('held', units(50))] });
  assert.equal(value.freedomPlus.activationVolumeRaw, 50000000n);
  assert.equal(value.freedomPlus.chargeableSettlementVolumeRaw, 0n);
  assert.equal(value.freedomPlus.systemChargeRaw, 0n);
});
test('Freedom Plus charges require a priced settlement and complete ledger', () => {
  assert.throws(() => run({ plusLedger: [plusCharge('absent', units(50))] }));
  assert.throws(() => run({ plusEvents: [row(1, { eventName: 'ActivationSettlementCompleted', args: { activationId: 'fp', systemCharge: units(5) } })] }));
});
test('Freedom Plus completion must match the amount, not merely the charge identity', () => {
  assert.throws(() => run({ plusEvents: [plusSource('fp', units(50)), row(22, {
    eventName: 'ActivationSettlementCompleted', args: { activationId: 'fp', systemCharge: units(6) },
  })], plusLedger: [plusCharge('fp', units(50))] }));
});
test('NFT distribution is actual claims, not accumulated funds, funding or pool outflow', () => {
  const value = run({ plusLedger: [row(1, { category: 'nft_claim', amount: '536386666' }), row(2, { category: 'nft_period', amount: units(5000) })] });
  assert.equal(value.combined.nftDistributedRaw, 536386666n);
  assert.equal(value.combined.nftPoolReceivedRaw, 0n);
});
test('all arithmetic remains exact above Number safe-integer precision', () => {
  const gross = '100000000000000000019';
  const value = run({ plusEvents: [plusSource('large', gross)], plusLedger: [plusCharge('large', gross)] });
  assert.equal(value.freedomPlus.chargeableSettlementVolumeRaw, BigInt(gross));
  assert.equal(value.freedomPlus.systemChargeRaw, BigInt(gross) / 10n);
});

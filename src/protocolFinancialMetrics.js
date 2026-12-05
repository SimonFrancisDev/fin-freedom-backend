const amount = (value) => {
  if (!/^(0|[1-9][0-9]*)$/.test(String(value ?? ''))) throw new Error('Invalid indexed monetary amount');
  return BigInt(value);
};
const sum = (rows, field) => rows.reduce((total, row) => total + amount(row[field]), 0n);
const groupKey = row => `${row.txHash}:${row.activationId}`;

function uniqueRows(rows, chainId) {
  const seen = new Map();
  for (const row of rows) {
    if (Number(row.chainId) !== chainId) continue;
    const key = `${row.txHash}:${row.logIndex}`;
    if (seen.has(key)) {
      if (JSON.stringify(seen.get(key)) !== JSON.stringify(row)) throw new Error('Conflicting indexed event identity');
    } else seen.set(key, row);
  }
  return [...seen.values()];
}

function assertSplit(charge, nft, operations) {
  if (nft + operations !== charge || nft !== charge * 80n / 100n) throw new Error('Indexed system-charge allocations do not reconcile');
}

// Gross values come from settlement records. Never infer volume by multiplying fees.
export function buildProtocolFinancialMetrics({ chainId, activations = [], financial = [], plusEvents = [], plusLedger = [] }) {
  activations = uniqueRows(activations, chainId);
  financial = uniqueRows(financial, chainId);
  plusEvents = uniqueRows(plusEvents, chainId);
  plusLedger = uniqueRows(plusLedger, chainId);
  const chargeGroups = new Map();
  const recycles = financial.filter(row => row.eventName === 'RecycleCompletedDetailed');
  const recycleGroups = new Map();
  for (const row of recycles) {
    const group = recycleGroups.get(groupKey(row)) || [];
    group.push(row);
    recycleGroups.set(groupKey(row), group);
  }
  const charges = financial.filter(row => row.eventName === 'SystemChargeDistributedDetailed');
  for (const row of charges) {
    assertSplit(amount(row.systemChargeTotal), amount(row.nftPoolAmount), amount(row.operationsAmount));
    const key = groupKey(row);
    const group = chargeGroups.get(key) || [];
    group.push({ ...row, consumed: false });
    chargeGroups.set(key, group);
  }
  let activationChargeableRaw = 0n;
  for (const row of activations) {
    const gross = amount(row.activationAmount), charge = amount(row.systemCharge);
    if (row.isFounderRepFreeActivation && (gross !== 0n || charge !== 0n)) throw new Error('Free setup has a nonzero indexed amount');
    if (charge === 0n) continue;
    if (gross / 10n !== charge) throw new Error('Activation gross and system charge do not reconcile');
    const match = (chargeGroups.get(groupKey(row)) || []).find(item => !item.consumed
      && Number(item.level) === Number(row.level) && amount(item.systemChargeTotal) === charge);
    if (!match) throw new Error('Activation system-charge event is missing');
    match.consumed = true;
    activationChargeableRaw += gross;
  }
  let chargedRecycleVolumeRaw = 0n;
  const consumedRecycles = new Set();
  for (const group of chargeGroups.values()) for (const charge of group) {
    if (charge.consumed || amount(charge.systemChargeTotal) === 0n) continue;
    const match = (recycleGroups.get(groupKey(charge)) || []).find(row => !consumedRecycles.has(row)
      && Number(row.level) === Number(charge.level)
      && amount(row.recycleGross) / 10n === amount(charge.systemChargeTotal));
    if (!match) throw new Error('Additional charge has no matching gross recycle settlement');
    consumedRecycles.add(match);
    chargedRecycleVolumeRaw += amount(match.recycleGross);
  }
  const fFreedom = {
    activationVolumeRaw: sum(activations, 'activationAmount'),
    chargeableSettlementVolumeRaw: activationChargeableRaw + chargedRecycleVolumeRaw,
    chargedRecycleVolumeRaw,
    recycleSettlementVolumeRaw: sum(recycles, 'recycleGross'),
    systemChargeRaw: sum(charges, 'systemChargeTotal'),
    nftPoolReceivedRaw: sum(charges, 'nftPoolAmount'),
    operationsReceivedRaw: sum(charges, 'operationsAmount'),
    activationEscrowRaw: sum(activations, 'totalEscrowLocked'),
    recycleAllocatedRaw: sum(activations, 'totalRecycleAllocated'),
    paidActivationCount: activations.filter(row => !row.isFounderRepFreeActivation).length,
    founderRepFreeActivationCount: activations.filter(row => row.isFounderRepFreeActivation).length,
    activationSummaryCount: activations.length,
  };
  const paid = plusEvents.filter(row => row.eventName === 'PaidActivationSettled');
  const plusRecycles = plusEvents.filter(row => row.eventName === 'RecycleCompleted');
  const plusCharges = plusLedger.filter(row => row.category === 'system_charge');
  const sources = new Map();
  for (const row of [...paid, ...plusRecycles]) {
    const isRecycle = row.eventName === 'RecycleCompleted';
    const id = isRecycle ? row.args.recycleActivationId : row.args.activationId;
    const key = `${row.txHash}:${id}`;
    if (sources.has(key)) throw new Error('Duplicate Freedom Plus settlement source');
    sources.set(key, { gross: amount(isRecycle ? row.args.repurchasePrice : row.args.price), isRecycle });
  }
  let plusChargeableRaw = 0n, plusChargedRecycleRaw = 0n, plusNftRaw = 0n, plusOpsRaw = 0n;
  const chargedIds = new Map();
  for (const row of plusCharges) {
    const charge = amount(row.amount), nft = amount(row.details.nftPoolAmount), ops = amount(row.details.operationsAmount);
    assertSplit(charge, nft, ops);
    const key = `${row.txHash}:${row.activationId}`;
    const source = sources.get(key);
    if (!source || chargedIds.has(key) || source.gross / 10n !== charge) throw new Error('Freedom Plus charge and settlement source do not reconcile');
    chargedIds.set(key, charge);
    plusChargeableRaw += source.gross;
    if (source.isRecycle) plusChargedRecycleRaw += source.gross;
    plusNftRaw += nft;
    plusOpsRaw += ops;
  }
  for (const row of plusEvents.filter(item => item.eventName === 'ActivationSettlementCompleted')) {
    const completedCharge = amount(row.args.systemCharge);
    if (completedCharge > 0n && chargedIds.get(`${row.txHash}:${row.args.activationId}`) !== completedCharge) {
      throw new Error('Freedom Plus system-charge ledger is incomplete');
    }
  }
  const freedomPlus = {
    activationVolumeRaw: paid.reduce((total, row) => total + amount(row.args.price), 0n),
    chargeableSettlementVolumeRaw: plusChargeableRaw,
    chargedRecycleVolumeRaw: plusChargedRecycleRaw,
    recycleSettlementVolumeRaw: plusRecycles.reduce((total, row) => total + amount(row.args.repurchasePrice), 0n),
    systemChargeRaw: sum(plusCharges, 'amount'), nftPoolReceivedRaw: plusNftRaw, operationsReceivedRaw: plusOpsRaw,
    paidActivationCount: paid.length,
  };
  const combined = {};
  for (const key of ['activationVolumeRaw', 'chargeableSettlementVolumeRaw', 'chargedRecycleVolumeRaw',
    'recycleSettlementVolumeRaw', 'systemChargeRaw', 'nftPoolReceivedRaw', 'operationsReceivedRaw']) {
    combined[key] = fFreedom[key] + freedomPlus[key];
  }
  combined.nftDistributedRaw = sum(plusLedger.filter(row => row.category === 'nft_claim'), 'amount');
  return { fFreedom, freedomPlus, combined,
    latestIncludedBlock: [activations, financial, plusEvents, plusLedger].reduce((latest, rows) =>
      rows.reduce((max, row) => Math.max(max, Number(row.blockNumber || 0)), latest), 0) };
}

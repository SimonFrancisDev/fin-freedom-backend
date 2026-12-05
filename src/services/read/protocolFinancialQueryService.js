import env from '../../config/env.js';
import IndexedActivationSummary from '../../models/IndexedActivationSummary.js';
import IndexedFinancialEvent from '../../models/IndexedFinancialEvent.js';
import FreedomPlusEvent from '../../models/FreedomPlusEvent.js';
import FreedomPlusLedgerEntry from '../../models/FreedomPlusLedgerEntry.js';
import { buildProtocolFinancialMetrics } from '../../protocolFinancialMetrics.js';
import { sumOperationsDisbursements } from '../../operationsAccounting.js';

let cached;
let inflight;
export async function fetchProtocolFinancialMetrics() {
  if (cached && Date.now() < cached.expiresAt) return cached.value;
  if (inflight) return inflight;
  inflight = (async () => {
    const filter = { chainId: env.CHAIN_ID };
    const vaults = [...new Set([env.FREEDOM_PLUS_OPERATIONS_VAULT_ADDRESS,
      ...String(process.env.LEGACY_OPERATIONS_VAULT_ADDRESSES || '').split(',')]
      .map(value => String(value || '').trim().toLowerCase()).filter(Boolean))];
    const [activations, financial, plusEvents, plusLedger, operationsEvents] = await Promise.all([
      IndexedActivationSummary.find(filter).select('chainId txHash logIndex blockNumber activationId level activationAmount systemCharge totalEscrowLocked totalRecycleAllocated isFounderRepFreeActivation').lean(),
      IndexedFinancialEvent.find({ ...filter, eventName: { $in: ['SystemChargeDistributedDetailed', 'RecycleCompletedDetailed'] } })
        .select('chainId txHash logIndex blockNumber activationId level eventName systemChargeTotal nftPoolAmount operationsAmount recycleGross').lean(),
      FreedomPlusEvent.find({ ...filter, eventName: { $in: ['PaidActivationSettled', 'RecycleCompleted', 'ActivationSettlementCompleted'] } })
        .select('chainId txHash logIndex blockNumber eventName args').lean(),
      FreedomPlusLedgerEntry.find({ ...filter, category: { $in: ['system_charge', 'nft_claim'] } })
        .select('chainId txHash logIndex blockNumber activationId category amount details').lean(),
      FreedomPlusEvent.find({ ...filter, contractAddress: { $in: vaults }, eventName: { $in: ['OperationsDisbursement', 'Withdrawal'] } })
        .select('chainId contractAddress txHash logIndex blockNumber eventName args').lean(),
    ]);
    const value = buildProtocolFinancialMetrics({ chainId: env.CHAIN_ID, activations, financial, plusEvents, plusLedger });
    value.combined.operationsDisbursedRaw = sumOperationsDisbursements({ chainId: env.CHAIN_ID,
      token: env.USDT_ADDRESS, vaults, events: operationsEvents });
    value.accountingStatus = 'ready';
    value.accountingUpdatedAt = new Date().toISOString();
    cached = { value, expiresAt: Date.now() + 15000 };
    return value;
  })();
  try { return await inflight; } catch (error) {
    // Event projections can be temporarily incomplete while a confirmed transaction is indexed.
    if (!cached) throw error;
    cached = { value: { ...cached.value, accountingStatus: 'stale' }, expiresAt: Date.now() + 5000 };
    return cached.value;
  } finally { inflight = null; }
}

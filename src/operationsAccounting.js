export const operationsDisbursementAbi = [
  'event OperationsDisbursement(address indexed recipient, uint256 amount, string reason)',
];

export function sumOperationsDisbursements({ chainId, token, vaults, events }) {
  const addresses = new Set(vaults.map(value => String(value).toLowerCase()));
  const seen = new Map();
  let total = 0n;
  for (const event of events) {
    if (Number(event.chainId) !== chainId || !addresses.has(String(event.contractAddress).toLowerCase())) continue;
    if (!['OperationsDisbursement', 'Withdrawal'].includes(event.eventName)) continue;
    const args = event.args || {};
    if (event.eventName === 'Withdrawal' && String(args.token).toLowerCase() !== token.toLowerCase()) continue;
    const recipient = String(args.recipient || args.to || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(recipient)) throw new Error('Invalid Operations recipient');
    if (!/^(0|[1-9][0-9]*)$/.test(String(args.amount ?? ''))) throw new Error('Invalid Operations amount');
    const key = `${event.txHash}:${event.logIndex}`;
    const signature = `${event.contractAddress}:${recipient}:${args.amount}`;
    if (seen.has(key)) {
      if (seen.get(key) !== signature) throw new Error('Conflicting Operations event');
      continue;
    }
    seen.set(key, signature);
    if (!addresses.has(recipient)) total += BigInt(args.amount);
  }
  return total;
}

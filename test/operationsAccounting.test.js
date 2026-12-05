import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface } from 'ethers';
import { operationsDisbursementAbi, sumOperationsDisbursements } from '../src/operationsAccounting.js';

const vault = '0x' + '1'.repeat(40), second = '0x' + '2'.repeat(40), recipient = '0x' + '3'.repeat(40), token = '0x' + '4'.repeat(40);
const event = (extra = {}) => ({ chainId: 137, contractAddress: vault, txHash: 'tx', logIndex: 1,
  eventName: 'OperationsDisbursement', args: { recipient, amount: '1109000000' }, ...extra });
const sum = events => sumOperationsDisbursements({ chainId: 137, token, vaults: [vault, second], events });
test('legacy Operations event ABI decodes actual amount and recipient', () => {
  const iface = new Interface(operationsDisbursementAbi);
  const log = iface.encodeEventLog(iface.getEvent('OperationsDisbursement'), [recipient, 400000000n, 'Consultancy']);
  assert.equal(iface.parseLog(log).args.amount, 400000000n);
});
test('counts external disbursements once, never infers from a balance', () => {
  assert.equal(sum([event(), event()]), 1109000000n);
  assert.equal(sum([]), 0n);
});
test('excludes foreign chains, unrelated vaults and internal migrations', () => {
  assert.equal(sum([event({ chainId: 80002 }), event({ contractAddress: recipient }), event({ args: { recipient: second, amount: '1' } })]), 0n);
});
test('Withdrawal includes USDT only', () => {
  assert.equal(sum([event({ eventName: 'Withdrawal', args: { token, recipient, amount: '400' } })]), 400n);
  assert.equal(sum([event({ eventName: 'Withdrawal', args: { token: recipient, recipient, amount: '400' } })]), 0n);
});
test('rejects malformed amounts, recipients and conflicting log identities', () => {
  assert.throws(() => sum([event({ args: { recipient, amount: '-1' } })]));
  assert.throws(() => sum([event({ args: { recipient: '', amount: '1' } })]));
  assert.throws(() => sum([event(), event({ args: { recipient, amount: '2' } })]));
});

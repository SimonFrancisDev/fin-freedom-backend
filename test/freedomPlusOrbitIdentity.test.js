import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Extract only the read function: importing the service would initialize providers.
const source = readFileSync(new URL('../src/services/read/freedomPlusQueryService.js', import.meta.url), 'utf8');
const start = source.indexOf('export async function freedomPlusOrbit(');
const end = source.indexOf('\nexport async function freedomPlusPayments(', start);
assert.ok(start >= 0 && end > start);
const body = source.slice(start, end).replace(/^export /, '');
const member = '0x' + 'a'.repeat(40), owner = '0x' + 'b'.repeat(40);

function harness(positions, referralCodes) {
  const calls = [];
  const query = (name, rows) => ({ find: filter => {
    calls.push({ name, filter });
    const chain = { sort: () => chain, select: () => chain, lean: async () => {
      if (rows instanceof Error) throw rows;
      return structuredClone(rows);
    } };
    return chain;
  } });
  const deps = {
    wallet: value => value.toLowerCase(), env: { CHAIN_ID: 137 },
    console: { warn: () => {} },
    FreedomPlusPosition: query('positions', positions),
    ReferralCode: query('identities', referralCodes),
    IndexedRegistrationEvent: query('registrations', [{ user: member, referrer: owner }]),
    FreedomPlusPayment: query('payments', [{ activationId: 'activation', amount: '9000000', recipient: owner }]),
  };
  return { calls, run: new Function(...Object.keys(deps), body + ';return freedomPlusOrbit;')(...Object.values(deps)) };
}
test('orbit identity enrichment preserves every position, payment and cycle using one database lookup', async () => {
  const positions = [1, 4, 25].map(position => ({ position, cycle: 2, participant: member, activationId: 'activation', amount: '9000000', financial: true }));
  const h = harness(positions, [{ walletAddress: member.toUpperCase(), shortCode: 'FFN-TEST01' }]);
  const result = await h.run(owner, 1, { cycle: 2 });
  assert.equal(result.length, 3);
  result.forEach((row, i) => {
    for (const [key, value] of Object.entries(positions[i])) assert.equal(row[key], value);
    assert.equal(row.participantReferralId, 'FFN-TEST01');
    assert.equal(row.relationship, 'direct');
    assert.equal(row.payments[0].amount, '9000000');
  });
  assert.equal(h.calls.filter(c => c.name === 'identities').length, 1);
  assert.deepEqual(h.calls.find(c => c.name === 'identities').filter, { walletAddress: { $in: [member] }, isActive: true });
  assert.equal(h.calls[0].filter.chainId, 137);
  assert.equal(h.calls[0].filter.cycle, 2);
});
test('missing identity does not hide or invent a position', async () => {
  const result = await harness([{ position: 1, participant: member }], []).run(owner, 3);
  assert.equal(result[0].participantReferralId, '');
  assert.equal(result[0].participant, member);
});
test('an unavailable identity query does not hide valid placement/payment records', async () => {
  const result = await harness([{ position: 4, participant: member, activationId: 'activation' }], new Error('Database read unavailable')).run(owner, 3);
  assert.equal(result[0].participantReferralId, '');
  assert.equal(result[0].position, 4);
  assert.equal(result[0].payments[0].amount, '9000000');
});
test('empty orbits do not query identities and do not create referral records', async () => {
  const h = harness([], []);
  assert.deepEqual(await h.run(owner, 1), []);
  assert.deepEqual(h.calls.map(c => c.name), ['positions']);
  assert.doesNotMatch(body, /getProvider|getContracts|\.save\(|\.create\(|\.update|rpc/i);
});

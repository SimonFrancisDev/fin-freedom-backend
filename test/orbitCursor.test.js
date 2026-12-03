import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextOrbitPosition } from '../src/services/snapshots/orbitReceiptProjection.js';

test('sparse P39 positions use the first empty slot, not occupied count plus one', () => {
  const positions = [1, 2, 3, 4, 5, 6, 7, 16, 25].map(number => ({ number, occupant: 'member' }));
  assert.equal(nextOrbitPosition(positions, 39), 8);
});
for (const capacity of [4, 12, 39]) {
  test(`cursor matches first-empty semantics at every ${capacity}-slot boundary`, () => {
    const all = Array.from({ length: capacity }, (_, i) => ({ number: i + 1, occupant: 'member' }));
    for (let gap = 1; gap <= capacity; gap++) {
      assert.equal(nextOrbitPosition(all.filter(p => p.number !== gap), capacity), gap);
    }
    assert.equal(nextOrbitPosition([], capacity), 1);
    assert.equal(nextOrbitPosition(all, capacity), capacity + 1);
  });
}
test('cleared positions and live builder use the same cursor rule', () => {
  assert.equal(nextOrbitPosition([{ number: 1, occupant: '0x0000000000000000000000000000000000000000' }], 12), 1);
  const source = readFileSync(new URL('../src/services/snapshots/orbitLevelSnapshotBuilder.js', import.meta.url), 'utf8');
  assert.match(source, /const currentPosition = nextOrbitPosition\(positions, positionsCount\)/);
});

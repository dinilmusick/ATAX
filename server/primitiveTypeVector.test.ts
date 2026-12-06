import test from 'node:test';
import assert from 'node:assert/strict';
import {
  comparePrimitiveTypeFields,
  comparePrimitiveTypeVectors,
  primitiveFieldsToVector,
} from './primitiveTypeVector.ts';

test('maps scalar primitive fields to the fixed number/boolean/string axes', () => {
  assert.deepEqual(
    primitiveFieldsToVector([
      { type: 'number' },
      { type: 'number' },
      { type: 'boolean' },
      { type: 'string' },
    ]),
    [2, 1, 1],
  );
});

test('uses array length as a multiplier on the matching primitive axis', () => {
  assert.deepEqual(
    primitiveFieldsToVector([
      { type: 'number', arrayLength: 4 },
      { type: 'boolean', arrayLength: 2 },
      { type: 'string', arrayLength: 3 },
    ]),
    [4, 2, 3],
  );
});

test('keeps integer and floating-point fields in the same number dimension', () => {
  assert.deepEqual(
    primitiveFieldsToVector([{ type: 'number' }, { type: 'number' }]),
    [2, 0, 0],
  );
});

test('returns the origin for an empty object or only empty arrays', () => {
  assert.deepEqual(primitiveFieldsToVector([]), [0, 0, 0]);
  assert.deepEqual(primitiveFieldsToVector([{ type: 'string', arrayLength: 0 }]), [0, 0, 0]);
});

test('calculates Euclidean distance and cosine similarity', () => {
  const result = comparePrimitiveTypeVectors([3, 0, 0], [0, 4, 0]);
  assert.equal(result.euclideanDistance, 5);
  assert.equal(result.cosineSimilarity, 0);
});

test('cosine similarity measures proportions independently of magnitude', () => {
  const result = comparePrimitiveTypeVectors([1, 2, 3], [2, 4, 6]);
  assert.ok(Math.abs((result.cosineSimilarity ?? 0) - 1) < 1e-12);
});

test('returns null cosine similarity when either vector has zero magnitude', () => {
  assert.equal(comparePrimitiveTypeVectors([0, 0, 0], [1, 0, 0]).cosineSimilarity, null);
  assert.equal(comparePrimitiveTypeVectors([0, 0, 0], [0, 0, 0]).cosineSimilarity, null);
});

test('compares field sets by vectorizing both sides', () => {
  assert.deepEqual(
    comparePrimitiveTypeFields(
      [{ type: 'number' }, { type: 'string', arrayLength: 2 }],
      [{ type: 'boolean' }, { type: 'string' }],
    ),
    {
      left: [1, 0, 2],
      right: [0, 1, 1],
      euclideanDistance: Math.sqrt(3),
      cosineSimilarity: 2 / Math.sqrt(10),
    },
  );
});

test('rejects unsupported primitive types and invalid array lengths', () => {
  assert.throws(() => primitiveFieldsToVector([{ type: 'date' } as never]), /number, boolean, string/);
  assert.throws(() => primitiveFieldsToVector([{ type: 'number', arrayLength: -1 }]), /non-negative/);
  assert.throws(() => primitiveFieldsToVector([{ type: 'number', arrayLength: 1.5 }]), /non-negative/);
});

test('rejects malformed, negative, and non-finite vectors', () => {
  assert.throws(() => comparePrimitiveTypeVectors([1, 2] as never, [1, 2, 3]), /exactly three/);
  assert.throws(() => comparePrimitiveTypeVectors([-1, 0, 0], [1, 0, 0]), /non-negative/);
  assert.throws(() => comparePrimitiveTypeVectors([1, Number.NaN, 0], [1, 0, 0]), /finite/);
});

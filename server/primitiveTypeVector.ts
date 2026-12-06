export const PRIMITIVE_TYPE_AXES = ['number', 'boolean', 'string'] as const;

export type PrimitiveType = (typeof PRIMITIVE_TYPE_AXES)[number];
export type PrimitiveTypeVector = readonly [number, number, number];

export interface PrimitiveFieldDescriptor {
  type: PrimitiveType;
  /** Number of elements in an array field. Omit for a scalar field. */
  arrayLength?: number;
}

const AXIS_INDEX: Record<PrimitiveType, 0 | 1 | 2> = {
  number: 0,
  boolean: 1,
  string: 2,
};

function assertPrimitiveField(value: unknown, index: number): asserts value is PrimitiveFieldDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Field at index ${index} must be an object.`);
  }

  const field = value as Record<string, unknown>;
  if (typeof field.type !== 'string' || !Object.prototype.hasOwnProperty.call(AXIS_INDEX, field.type)) {
    throw new TypeError(`Field at index ${index} must use one of: number, boolean, string.`);
  }

  if (
    field.arrayLength !== undefined &&
    (!Number.isSafeInteger(field.arrayLength) || (field.arrayLength as number) < 0)
  ) {
    throw new TypeError(`arrayLength at index ${index} must be a non-negative safe integer.`);
  }
}

/**
 * Converts a flat list of fields into [number, boolean, string] coordinates.
 * A scalar contributes one; an array contributes its declared element count.
 * Nested objects and additional primitive dimensions are intentionally unsupported.
 */
export function primitiveFieldsToVector(fields: readonly PrimitiveFieldDescriptor[]): PrimitiveTypeVector {
  if (!Array.isArray(fields)) {
    throw new TypeError('fields must be an array of primitive field descriptors.');
  }

  const vector = [0, 0, 0];
  fields.forEach((candidate, index) => {
    assertPrimitiveField(candidate, index);
    const field = candidate as PrimitiveFieldDescriptor;
    const axis = AXIS_INDEX[field.type];
    vector[axis] += field.arrayLength ?? 1;
    if (!Number.isSafeInteger(vector[axis])) {
      throw new RangeError(`Primitive count for ${field.type} exceeds the safe integer range.`);
    }
  });

  return vector as unknown as PrimitiveTypeVector;
}

function assertVector(value: unknown, label: string): asserts value is PrimitiveTypeVector {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new TypeError(`${label} must contain exactly three coordinates: [number, boolean, string].`);
  }
  for (let index = 0; index < 3; index += 1) {
    const coordinate = value[index];
    if (typeof coordinate !== 'number' || !Number.isFinite(coordinate) || coordinate < 0) {
      throw new TypeError(`${label} coordinate ${index} must be a finite, non-negative number.`);
    }
  }
}

export interface PrimitiveVectorComparison {
  left: PrimitiveTypeVector;
  right: PrimitiveTypeVector;
  euclideanDistance: number;
  cosineSimilarity: number | null;
}

/** Compares two 3D primitive vectors. Cosine similarity is null if either vector is zero. */
export function comparePrimitiveTypeVectors(
  left: PrimitiveTypeVector,
  right: PrimitiveTypeVector,
): Omit<PrimitiveVectorComparison, 'left' | 'right'> {
  assertVector(left, 'left');
  assertVector(right, 'right');

  const dx = left[0] - right[0];
  const dy = left[1] - right[1];
  const dz = left[2] - right[2];
  const euclideanDistance = Math.sqrt(dx * dx + dy * dy + dz * dz);

  const leftMagnitude = Math.sqrt(left[0] ** 2 + left[1] ** 2 + left[2] ** 2);
  const rightMagnitude = Math.sqrt(right[0] ** 2 + right[1] ** 2 + right[2] ** 2);
  const cosineSimilarity =
    leftMagnitude === 0 || rightMagnitude === 0
      ? null
      : (left[0] * right[0] + left[1] * right[1] + left[2] * right[2]) /
        (leftMagnitude * rightMagnitude);

  return { euclideanDistance, cosineSimilarity };
}

/** Vectorizes two flat field sets and returns their vectors and similarity measurements. */
export function comparePrimitiveTypeFields(
  leftFields: readonly PrimitiveFieldDescriptor[],
  rightFields: readonly PrimitiveFieldDescriptor[],
): PrimitiveVectorComparison {
  const left = primitiveFieldsToVector(leftFields);
  const right = primitiveFieldsToVector(rightFields);
  return {
    left,
    right,
    ...comparePrimitiveTypeVectors(left, right),
  };
}

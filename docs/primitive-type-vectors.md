# 3D primitive data-type vectors

ATAX exposes a backend operation for representing a flat data type as a point in a fixed three-dimensional space.

## Coordinate contract

The coordinate order is always:

1. `number` — integers, floats, decimals and other numeric values share this axis.
2. `boolean`
3. `string`

A scalar field contributes `1` to its primitive axis. An array field contributes its declared `arrayLength` to that same axis. Arrays do not introduce another dimension. Nested objects and additional primitive axes are intentionally outside this first version.

Example:

```json
[{ "type": "number" }, { "type": "boolean", "arrayLength": 2 }, { "type": "string", "arrayLength": 3 }]
```

produces the vector `[1, 2, 3]`.

## Backend endpoints

All endpoints accept JSON POST bodies.

### `POST /api/data-types/vectorize`

Request:

```json
{
  "fields": [
    { "type": "number" },
    { "type": "boolean", "arrayLength": 2 },
    { "type": "string", "arrayLength": 3 }
  ]
}
```

Response:

```json
{
  "axes": ["number", "boolean", "string"],
  "vector": [1, 2, 3]
}
```

### `POST /api/data-types/distance`

Request:

```json
{
  "left": [1, 2, 3],
  "right": [4, 2, 1]
}
```

Response contains Euclidean distance and cosine similarity. Vectors must contain exactly three finite, non-negative coordinates. Cosine similarity is `null` if either vector has zero magnitude because its angle is undefined.

### `POST /api/data-types/compare`

Accepts `leftFields` and `rightFields` using the same field descriptor format as `vectorize`. It returns both vectors, Euclidean distance, and cosine similarity.

## Validation

- Only `number`, `boolean`, and `string` are accepted.
- `arrayLength`, when supplied, must be a non-negative safe integer.
- A missing `arrayLength` means a scalar field and contributes one.
- An empty array contributes zero.
- Unsupported or malformed inputs return HTTP 400 from the API routes.

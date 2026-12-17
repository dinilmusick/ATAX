export const ATAX_ELEMENTS = Object.freeze({
  hydra: Object.freeze({
    id: 'hydra',
    element: 'water',
    label: 'Hydra',
    unitSingular: 'Hydrive',
    unitPlural: 'Hydrives',
    shardLabel: 'Hydra Shard',
    description: 'Water element — unified storage, mirroring, and database/bucket/git/physical Hydrives.',
    apiBase: '/api/hydra',
    categories: Object.freeze(['git', 'bucket', 'database', 'physical']),
  }),
  ferna: Object.freeze({
    id: 'ferna',
    element: 'fire',
    label: 'Ferna',
    unitSingular: 'Furnace',
    unitPlural: 'Furnaces',
    shardLabel: 'Ferna Shard',
    description: 'Fire element — development, building, compiling, and code editing Furnaces composed of CI, container, and worker shards.',
    apiBase: '/api/ferna',
    categories: Object.freeze(['ci', 'container', 'worker']),
  }),
  terra: Object.freeze({
    id: 'terra',
    element: 'earth',
    label: 'Terra',
    unitSingular: 'Burrow',
    unitPlural: 'Burrows',
    shardLabel: 'Terra Shard',
    description: 'Earth element — deployed app Burrows with live UI, controls, deployment shards, and direct ATAX Capability links.',
    apiBase: '/api/terra',
    categories: Object.freeze(['edge', 'hosting', 'container', 'worker']),
  }),
});

export const ATAX_ELEMENT_LIST = Object.freeze([
  ATAX_ELEMENTS.hydra,
  ATAX_ELEMENTS.ferna,
  ATAX_ELEMENTS.terra,
]);

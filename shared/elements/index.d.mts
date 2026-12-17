export interface AtaxElementDescriptor {
  readonly id: 'hydra' | 'ferna' | 'terra';
  readonly element: 'water' | 'fire' | 'earth';
  readonly label: string;
  readonly unitSingular: string;
  readonly unitPlural: string;
  readonly shardLabel: string;
  readonly description: string;
  readonly apiBase: string;
  readonly categories: readonly string[];
}

export declare const ATAX_ELEMENTS: {
  readonly hydra: AtaxElementDescriptor;
  readonly ferna: AtaxElementDescriptor;
  readonly terra: AtaxElementDescriptor;
};

export declare const ATAX_ELEMENT_LIST: readonly AtaxElementDescriptor[];

declare module '*.mjs' {
  const value: any;
  export default value;
  export const createHandler: (fetcher?: any, configLoader?: any) => (req: Request, bootstrapEnv?: Record<string, string | undefined>, ctx?: unknown) => Promise<Response>;
  export const TOOLS: any;
  export const byName: any;
  export const getVisualState: () => any;
  export const setVisualState: (incoming: any) => any;
  export const getCapabilityOverlayState: () => any;
  export const mergeCapabilitiesWithStore: (baseCapabilities: any[]) => any[];
  export const createCapabilityInStore: (payload: any, baseCapabilities?: any[]) => any;
  export const updateCapabilityInStore: (idOrSlug: string, payload: any, baseCapabilities?: any[]) => any;
  export const deleteCapabilityFromStore: (idOrSlug: string) => any;
  export const DEFAULT_NODE_BODY_COLORS: Record<string, string>;
}


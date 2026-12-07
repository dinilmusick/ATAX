import type { PortDataType, WorkflowAspectKind } from '../types/substrate';
import { clampPastelColor, hslToHex, MAX_THEME_SATURATION } from '../theme/themeColors';

/**
 * Semantic pastel, desaturated handle colors (saturation <= 34%) so every port/handle type
 * has a distinct, recognizable color that fits both Light and Dark pastel themes.
 */
export const PORT_TYPE_HANDLE_COLORS: Record<PortDataType, string> = {
  any: hslToHex(215, 22, 68),
  string: hslToHex(202, 34, 66),
  number: hslToHex(138, 32, 64),
  boolean: hslToHex(350, 34, 67),
  json: hslToHex(268, 32, 69),
  artifact: hslToHex(26, 34, 66),
  list: hslToHex(184, 34, 64),
};

export const WORKFLOW_ASPECT_COLORS: Record<WorkflowAspectKind | 'workflow', string> = {
  mcp: hslToHex(158, 32, 63),
  api: hslToHex(16, 34, 65),
  scripts: hslToHex(208, 34, 66),
  repo: hslToHex(40, 34, 65),
  skills: hslToHex(286, 32, 68),
  workflow: hslToHex(254, 32, 68),
};

export const HANDLE_ROLE_COLORS = {
  capabilities: hslToHex(168, 34, 63),
  context: hslToHex(42, 34, 66),
  variableSet: hslToHex(32, 34, 65),
  variableGet: hslToHex(172, 34, 63),
  evalSourceIn: hslToHex(274, 32, 69),
  evalExpectedIn: hslToHex(38, 34, 65),
  evalPass: hslToHex(142, 32, 64),
  evalFail: hslToHex(354, 33, 66),
  evalPending: hslToHex(258, 30, 67),
  branchMiso: hslToHex(190, 34, 65),
  branchSimo: hslToHex(344, 34, 67),
  branchFanOut: hslToHex(92, 32, 64),
  systemTop: hslToHex(204, 34, 65),
  systemLeft: hslToHex(172, 34, 63),
  systemBottom: hslToHex(24, 34, 66),
  systemRight: hslToHex(266, 32, 68),
  fieldBreakOutWhole: hslToHex(200, 34, 65),
  fieldBreakInWhole: hslToHex(34, 34, 65),
  fieldRowOut: hslToHex(188, 32, 65),
  fieldRowIn: hslToHex(42, 34, 65),
  scriptIn: hslToHex(154, 32, 64),
  scriptOut: hslToHex(132, 32, 64),
  attachedCapability: hslToHex(168, 34, 63),
  attachedWorkflow: hslToHex(254, 32, 68),
  execPin: hslToHex(52, 34, 68),
} as const;

export function getPortTypeHandleColor(dataType?: string | null): string {
  const key = (dataType || 'any').toLowerCase() as PortDataType;
  return PORT_TYPE_HANDLE_COLORS[key] || PORT_TYPE_HANDLE_COLORS.any;
}

export function getHandleColor(params: {
  handleId?: string | null;
  role?: string | null;
  dataType?: PortDataType | string | null;
  aspectKind?: WorkflowAspectKind | 'workflow' | null;
}): string {
  const id = (params.handleId || '').trim();
  const role = (params.role || '').trim();

  if (id === 'exec-in' || id === 'exec-out' || id.startsWith('exec-step:') || id.startsWith('exec-out-')) {
    return HANDLE_ROLE_COLORS.execPin;
  }
  if (id === 'in-cap:capabilities' || role === 'in-cap' || id === 'out-cap:capabilities') {
    return HANDLE_ROLE_COLORS.capabilities;
  }
  if (id === 'in-ctx:context' || role === 'in-ctx') {
    return HANDLE_ROLE_COLORS.context;
  }
  if (id.startsWith('set:') || role === 'set') {
    return HANDLE_ROLE_COLORS.variableSet;
  }
  if (id.startsWith('get:') || role === 'get') {
    return HANDLE_ROLE_COLORS.variableGet;
  }
  if (id.startsWith('source-in:') || role === 'source-in') {
    return HANDLE_ROLE_COLORS.evalSourceIn;
  }
  if (id.startsWith('expected-in:') || role === 'expected-in') {
    return HANDLE_ROLE_COLORS.evalExpectedIn;
  }
  if (id.startsWith('gated-out:') || role === 'gated-out') {
    return HANDLE_ROLE_COLORS.evalPending;
  }
  if (id === 'in-script:any') return HANDLE_ROLE_COLORS.scriptIn;
  if (id === 'out-script:any') return HANDLE_ROLE_COLORS.scriptOut;

  if (id === 't-top') return HANDLE_ROLE_COLORS.systemTop;
  if (id === 't-left') return HANDLE_ROLE_COLORS.systemLeft;
  if (id === 's-bottom') return HANDLE_ROLE_COLORS.systemBottom;
  if (id === 's-right') return HANDLE_ROLE_COLORS.systemRight;

  if (id.startsWith('in-whole:')) return HANDLE_ROLE_COLORS.fieldBreakOutWhole;
  if (id.startsWith('out-whole:')) return HANDLE_ROLE_COLORS.fieldBreakInWhole;
  if (id.startsWith('field-out.')) return HANDLE_ROLE_COLORS.fieldRowOut;
  if (id.startsWith('field-in.')) return HANDLE_ROLE_COLORS.fieldRowIn;

  if (params.aspectKind && WORKFLOW_ASPECT_COLORS[params.aspectKind]) {
    return WORKFLOW_ASPECT_COLORS[params.aspectKind];
  }

  if (params.dataType) {
    return getPortTypeHandleColor(params.dataType);
  }

  return clampPastelColor(PORT_TYPE_HANDLE_COLORS.any, MAX_THEME_SATURATION);
}

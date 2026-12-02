import type {
  FieldBreakDirection,
  FieldPieceSpec,
  ObjectVariableItem,
  PortDataType,
  VariableScopeLevel,
} from '../types/substrate';
import { getEncompassedScopeKey } from './graphAnnotations';

export interface ParentPortNodeSummary {
  id: string;
  title?: string;
  inputType?: PortDataType;
  outputType?: PortDataType;
  inputFields?: FieldPieceSpec[];
  outputFields?: FieldPieceSpec[];
}

export function isPortDefined(
  portType?: PortDataType | null,
  fields?: FieldPieceSpec[] | null
): boolean {
  if (fields && fields.length > 0) return true;
  return Boolean(portType && portType !== 'any');
}

export function createDefaultPortFields(
  direction: 'input' | 'output',
  portType: PortDataType = 'string'
): FieldPieceSpec[] {
  const resolvedType: PortDataType =
    portType === 'number' || portType === 'boolean' || portType === 'string'
      ? portType
      : 'string';
  return [
    {
      id: direction === 'input' ? 'fld_in_1' : 'fld_out_1',
      name: direction,
      valueType: resolvedType,
    },
  ];
}

export function buildParentPortVariables(params: {
  navLevel: 'root' | VariableScopeLevel;
  parentNode: ParentPortNodeSummary | null | undefined;
  existingVariables?: ObjectVariableItem[];
}): ObjectVariableItem[] {
  const { navLevel, parentNode, existingVariables = [] } = params;
  if (navLevel === 'root' || !parentNode?.id) {
    return [];
  }

  const scopeKey = getEncompassedScopeKey(navLevel, parentNode.id);
  const labelPrefix =
    navLevel === 'vision' ? 'Vision' : navLevel === 'goal' ? 'Goal' : 'Task';
  const inputKey = `port:${navLevel}:${parentNode.id}:input`;
  const outputKey = `port:${navLevel}:${parentNode.id}:output`;

  const findPersistedValue = (variableKey: string): string => {
    const matches = existingVariables.filter((v) => v.variableKey === variableKey);
    const nonEmpty = matches.find((v) => typeof v.value === 'string' && v.value.length > 0);
    return nonEmpty?.value ?? '';
  };

  const inputFields = parentNode.inputFields || [];
  const outputFields = parentNode.outputFields || [];
  const isInputDefined = isPortDefined(parentNode.inputType, inputFields);
  const isOutputDefined = isPortDefined(parentNode.outputType, outputFields);

  if (!isInputDefined && !isOutputDefined) {
    return [];
  }

  const result: ObjectVariableItem[] = [];

  if (isInputDefined) {
    const inputType: PortDataType = parentNode.inputType || (inputFields.length > 0 ? 'json' : 'any');
    result.push({
      id: `port-def:${navLevel}:${parentNode.id}:input`,
      scopeKey,
      ownerScope: navLevel,
      ownerId: parentNode.id,
      variableKey: inputKey,
      operation: 'definition',
      portBinding: 'input',
      name: `${labelPrefix} Input`,
      valueType: inputType,
      value: findPersistedValue(inputKey),
      schemaFields: inputFields,
      description: `Typed input port of ${parentNode.title || labelPrefix}`,
      x: 160,
      y: 160,
    });
  }

  if (isOutputDefined) {
    const outputType: PortDataType = parentNode.outputType || (outputFields.length > 0 ? 'json' : 'any');
    result.push({
      id: `port-def:${navLevel}:${parentNode.id}:output`,
      scopeKey,
      ownerScope: navLevel,
      ownerId: parentNode.id,
      variableKey: outputKey,
      operation: 'definition',
      portBinding: 'output',
      name: `${labelPrefix} Output`,
      valueType: outputType,
      value: findPersistedValue(outputKey),
      schemaFields: outputFields,
      description: `Typed output port of ${parentNode.title || labelPrefix}`,
      x: 160,
      y: 320,
    });
  }

  return result;
}

export function inferPortTypeFromJsValue(val: unknown): PortDataType {
  if (typeof val === 'string') return 'string';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (Array.isArray(val)) return 'list';
  if (val && typeof val === 'object') return 'json';
  return 'any';
}

export function createFieldPieceId(indexHint = 1): string {
  return `fld_${indexHint}_${Math.random().toString(36).slice(2, 6)}`;
}

export function inferFieldsFromJsonValue(
  rawValue?: string | null,
  fallbackType: PortDataType = 'string'
): FieldPieceSpec[] {
  const trimmed = (rawValue || '').trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed as Record<string, unknown>);
        if (entries.length > 0) {
          return entries.slice(0, 12).map(([key, val], idx) => ({
            id: `fld_${idx + 1}`,
            name: key,
            valueType: inferPortTypeFromJsValue(val),
          }));
        }
      }
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.slice(0, 8).map((val, idx) => ({
          id: `fld_${idx + 1}`,
          name: `item_${idx}`,
          valueType: inferPortTypeFromJsValue(val),
        }));
      }
    } catch {
      // fall back to default field spec when value is not valid JSON
    }
  }

  const starterType: PortDataType =
    fallbackType === 'json' || fallbackType === 'artifact' || fallbackType === 'any'
      ? 'string'
      : fallbackType;

  return [
    {
      id: 'fld_1',
      name: 'field_1',
      valueType: starterType,
    },
  ];
}

export function buildFieldHandleId(
  direction: FieldBreakDirection,
  fieldId: string,
  valueType: PortDataType
): string {
  const safeId = fieldId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'fld';
  const prefix = direction === 'break_output' ? 'field-out' : 'field-in';
  return `${prefix}.${safeId}:${valueType}`;
}

export function parseFieldHandleRole(
  role: string
): { direction: FieldBreakDirection; fieldId: string } | null {
  if (role.startsWith('field-out.')) {
    const fieldId = role.slice('field-out.'.length);
    return fieldId ? { direction: 'break_output', fieldId } : null;
  }
  if (role.startsWith('field-in.')) {
    const fieldId = role.slice('field-in.'.length);
    return fieldId ? { direction: 'break_input', fieldId } : null;
  }
  return null;
}

function formatExtractedValue(val: unknown): string {
  if (val === undefined) return '';
  if (val === null) return 'null';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function extractFieldPreviewValue(
  rawValue: string | null | undefined,
  fieldName: string
): string | undefined {
  if (rawValue === undefined || rawValue === null) return undefined;
  const trimmed = String(rawValue).trim();
  if (!trimmed) return undefined;

  const cleanKey = fieldName.trim();
  if (!cleanKey) return undefined;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object') {
      // Support dot-path lookup (e.g. "meta.repo") or top-level key lookup
      const segments = cleanKey.split('.');
      let cursor: unknown = parsed;
      let resolved = true;
      for (const seg of segments) {
        if (cursor === null || cursor === undefined) {
          resolved = false;
          break;
        }
        if (Array.isArray(cursor)) {
          const idx = seg.startsWith('item_') ? Number(seg.slice(5)) : Number(seg);
          if (Number.isInteger(idx) && idx >= 0 && idx < cursor.length) {
            cursor = cursor[idx];
          } else {
            resolved = false;
            break;
          }
        } else if (typeof cursor === 'object') {
          const record = cursor as Record<string, unknown>;
          if (seg in record) {
            cursor = record[seg];
          } else {
            resolved = false;
            break;
          }
        } else {
          resolved = false;
          break;
        }
      }
      if (resolved) {
        return formatExtractedValue(cursor);
      }
      return undefined;
    }
  } catch {
    // Non-JSON raw string: if single scalar fallback matches, expose directly
  }

  return undefined;
}

function coerceFieldValue(raw: string, valueType: PortDataType): unknown {
  const trimmed = raw.trim();
  if (valueType === 'number') {
    const num = Number(trimmed);
    return Number.isFinite(num) && trimmed !== '' ? num : raw;
  }
  if (valueType === 'boolean') {
    if (trimmed.toLowerCase() === 'true') return true;
    if (trimmed.toLowerCase() === 'false') return false;
    return raw;
  }
  if (valueType === 'json' || valueType === 'list' || valueType === 'any') {
    if (
      trimmed.startsWith('{') ||
      trimmed.startsWith('[') ||
      trimmed === 'true' ||
      trimmed === 'false' ||
      trimmed === 'null'
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return raw;
      }
    }
  }
  return raw;
}

export function assembleFieldsToJson(
  fields: FieldPieceSpec[],
  valuesByFieldId: Record<string, string | undefined>
): string {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    const key = field.name.trim() || field.id;
    const rawVal = valuesByFieldId[field.id];
    if (rawVal === undefined) continue;
    result[key] = coerceFieldValue(rawVal, field.valueType);
  }
  return JSON.stringify(result);
}

export interface ResolvedVariableSchema {
  originVar: ObjectVariableItem | undefined;
  liveDef: ObjectVariableItem | undefined;
  isParentPort: boolean;
  schemaFields: FieldPieceSpec[];
  valueType: PortDataType | undefined;
}

/**
 * Resolves the authoritative live field schema for a Getter/Setter variable node.
 * Prefers the live definition in `availableVariables` (such as Parent Port Input/Output)
 * so edits to Input/Output fields in the Details Pane immediately reflect on already-spawned
 * Getter/Setter nodes without stale copies.
 */
export function resolveLiveSchemaFieldsForVariable(params: {
  nodeId: string;
  allVariables?: ObjectVariableItem[];
  availableVariables?: ObjectVariableItem[];
}): ResolvedVariableSchema {
  const { nodeId, allVariables = [], availableVariables = [] } = params;
  const originVar =
    allVariables.find((v) => v.id === nodeId) ||
    availableVariables.find((v) => v.id === nodeId) ||
    [...allVariables, ...availableVariables].find(
      (v) => Boolean(v.variableKey) && nodeId.includes(v.variableKey as string)
    );

  const liveDef = originVar
    ? availableVariables.find(
        (v) =>
          (Boolean(originVar.variableKey) && v.variableKey === originVar.variableKey) ||
          (Boolean(originVar.portBinding) &&
            v.portBinding === originVar.portBinding &&
            v.ownerScope === originVar.ownerScope &&
            v.ownerId === originVar.ownerId)
      )
    : undefined;

  const isParentPort = Boolean(liveDef?.portBinding || originVar?.portBinding);
  const schemaFields = liveDef
    ? liveDef.schemaFields || []
    : originVar?.schemaFields || [];
  const valueType = liveDef?.valueType ?? originVar?.valueType;

  return {
    originVar,
    liveDef,
    isParentPort,
    schemaFields,
    valueType,
  };
}

export function isFieldNameDuplicate(
  fields: FieldPieceSpec[],
  name: string,
  excludeFieldId?: string
): boolean {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return false;
  return fields.some(
    (f) => f.id !== excludeFieldId && f.name.trim().toLowerCase() === normalized
  );
}

export function upsertPortField(
  fields: FieldPieceSpec[],
  spec: { fieldId?: string; name: string; valueType: PortDataType }
): FieldPieceSpec[] {
  const trimmedName = spec.name.trim();
  if (!trimmedName) return fields;
  if (spec.fieldId && fields.some((f) => f.id === spec.fieldId)) {
    return fields.map((f) =>
      f.id === spec.fieldId ? { ...f, name: trimmedName, valueType: spec.valueType } : f
    );
  }
  return [
    ...fields,
    {
      id: createFieldPieceId(fields.length + 1),
      name: trimmedName,
      valueType: spec.valueType,
    },
  ];
}

export function removePortField(
  fields: FieldPieceSpec[],
  fieldId: string
): FieldPieceSpec[] {
  return fields.filter((f) => f.id !== fieldId);
}

export function syncFieldBreakFieldsWithSchema(
  currentFields: FieldPieceSpec[],
  definedSchemaFields: FieldPieceSpec[]
): FieldPieceSpec[] {
  const byId = new Map(definedSchemaFields.map((f) => [f.id, f]));
  return currentFields
    .filter((f) => byId.has(f.id))
    .map((f) => {
      const updated = byId.get(f.id)!;
      return { ...f, name: updated.name, valueType: updated.valueType };
    });
}


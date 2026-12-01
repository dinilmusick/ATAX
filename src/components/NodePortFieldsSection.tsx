import React, { useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import type { FieldPieceSpec, PortDataType, VariableScopeLevel } from '../types/substrate';
import { isFieldNameDuplicate, isPortDefined } from '../utils/graphFields';

const PORT_DATA_TYPE_OPTIONS: PortDataType[] = [
  'any',
  'string',
  'number',
  'boolean',
  'json',
  'artifact',
  'list',
];

export interface NodeFieldDialogState {
  nodeId: string;
  nodeTitle: string;
  portDirection: 'input' | 'output';
  fieldId?: string;
  name: string;
  valueType: PortDataType;
}

interface NodePortFieldsSectionProps {
  nodeId: string;
  nodeTitle: string;
  scopeLevel: VariableScopeLevel;
  inputType: PortDataType;
  outputType: PortDataType;
  inputFields: FieldPieceSpec[];
  outputFields: FieldPieceSpec[];
  isInsideOwnerGraph: boolean;
  onChangePortType: (portDirection: 'input' | 'output', nextType: PortDataType) => void;
  onOpenFieldDialog: (dialog: NodeFieldDialogState) => void;
  onDeleteField: (portDirection: 'input' | 'output', fieldId: string) => void;
  onSpawnPortNode?: (portDirection: 'input' | 'output') => void;
}

export function NodePortFieldsSection({
  nodeId,
  nodeTitle,
  scopeLevel,
  inputType,
  outputType,
  inputFields,
  outputFields,
  isInsideOwnerGraph,
  onChangePortType,
  onOpenFieldDialog,
  onDeleteField,
  onSpawnPortNode,
}: NodePortFieldsSectionProps) {
  const renderPortTileMenu = (portDirection: 'input' | 'output') => {
    const isInput = portDirection === 'input';
    const fields = isInput ? inputFields : outputFields;
    const portType = isInput ? inputType : outputType;
    const accentText = isInput ? 'text-[#0F766E]' : 'text-[#B45309]';
    const dashedBorder = isInput ? 'border-[#0F766E]' : 'border-[#B45309]';
    const badgeClasses = isInput
      ? 'bg-[#0F2428] text-[#99F6E4]'
      : 'bg-[#2E1A05] text-[#FCD34D]';
    const scopeLabel =
      scopeLevel === 'vision' ? 'Vision' : scopeLevel === 'goal' ? 'Goal' : 'Task';

    return (
      <div
        className="pt-2 border-t border-[#C5CBBF] space-y-2"
        data-testid={`${portDirection}-fields-tile-section`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#6B5A4E] block">
              {isInput ? 'Input Handle Object' : 'Output Handle Object'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <select
              aria-label={`${scopeLabel} ${portDirection} handle type`}
              data-testid={`node-${portDirection}-type-select`}
              value={portType}
              onChange={(e) => onChangePortType(portDirection, e.target.value as PortDataType)}
              className="bg-[#EEF1EA] border border-[#9DA594] px-1.5 py-0.5 rounded-xs font-mono text-[10px] text-[#18120F]"
            >
              {PORT_DATA_TYPE_OPTIONS.map((pt) => (
                <option key={`${portDirection}-type-${pt}`} value={pt}>
                  {pt}
                </option>
              ))}
            </select>
            {isInsideOwnerGraph && onSpawnPortNode && isPortDefined(portType, fields) && (
              <button
                type="button"
                data-testid={`spawn-${portDirection}-port-btn`}
                onClick={() => onSpawnPortNode(portDirection)}
                className={`px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-semibold cursor-pointer ${
                  isInput
                    ? 'bg-[#0F766E] text-[#ECFDF5]'
                    : 'bg-[#B45309] text-[#FFFBEB]'
                }`}
              >
                {isInput ? '+ Get' : '+ Set'}
              </button>
            )}
            <span className={`font-mono text-[10px] ${accentText} tabular-nums`}>
              {fields.length} {fields.length === 1 ? 'field' : 'fields'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {fields.map((field) => (
            <div
              key={field.id}
              data-testid={`${portDirection}-field-tile-${field.id}`}
              className="flex flex-col justify-between gap-1.5 p-2 rounded-xs bg-[#D2D8CA] border border-[#9DA594] text-[#18120F]"
            >
              <div className="flex items-center justify-between gap-1 min-w-0">
                <span className="font-mono text-[11px] font-bold truncate">
                  {field.name}
                </span>
                <span
                  className={`px-1 py-px rounded-xs ${badgeClasses} font-mono text-[8px] uppercase shrink-0`}
                >
                  {field.valueType}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[#5D5046] truncate">
                {portDirection}.{field.name}
              </div>
              <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#B6BEAE]">
                <button
                  type="button"
                  aria-label={`Edit ${portDirection} field ${field.name}`}
                  data-testid={`edit-${portDirection}-field-${field.id}`}
                  onClick={() =>
                    onOpenFieldDialog({
                      nodeId,
                      nodeTitle,
                      portDirection,
                      fieldId: field.id,
                      name: field.name,
                      valueType: field.valueType,
                    })
                  }
                  className={`inline-flex items-center gap-1 font-mono text-[9px] font-semibold ${accentText} hover:underline cursor-pointer`}
                >
                  <Pencil className="w-2.5 h-2.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${portDirection} field ${field.name}`}
                  data-testid={`delete-${portDirection}-field-${field.id}`}
                  onClick={() => onDeleteField(portDirection, field.id)}
                  className="p-0.5 text-[#6B5A4E] hover:text-[#B91C1C] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}

          <button
            type="button"
            data-testid={`add-${portDirection}-field-tile-${nodeId}`}
            onClick={() =>
              onOpenFieldDialog({
                nodeId,
                nodeTitle,
                portDirection,
                name: '',
                valueType: 'string',
              })
            }
            className={`min-h-[72px] flex flex-col items-center justify-center gap-1 p-2 rounded-xs border border-dashed ${dashedBorder} bg-[#E5EAE0] hover:bg-[#D2D8CA] ${accentText} font-mono text-[10px] font-semibold cursor-pointer transition-colors`}
          >
            <Plus className="w-4 h-4" />
            <span>{isInput ? 'Add Input Field' : 'Add Output Field'}</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="node-port-fields-sections">
      {renderPortTileMenu('input')}
      {renderPortTileMenu('output')}
    </div>
  );
}

interface NodeFieldEditDialogProps {
  dialog: NodeFieldDialogState | null;
  existingFields: FieldPieceSpec[];
  onClose: () => void;
  onSave: (spec: { fieldId?: string; name: string; valueType: PortDataType }) => void;
}

export function NodeFieldEditDialog({
  dialog,
  existingFields,
  onClose,
  onSave,
}: NodeFieldEditDialogProps) {
  const [name, setName] = useState(dialog?.name ?? '');
  const [valueType, setValueType] = useState<PortDataType>(dialog?.valueType ?? 'string');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (dialog) {
      setName(dialog.name);
      setValueType(dialog.valueType);
      setErrorMsg(null);
    }
  }, [dialog]);

  if (!dialog) return null;

  const isEditing = Boolean(dialog.fieldId);
  const isInput = dialog.portDirection === 'input';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMsg('Field name is required.');
      return;
    }
    if (isFieldNameDuplicate(existingFields, trimmed, dialog.fieldId)) {
      setErrorMsg(`A field named "${trimmed}" already exists on this ${dialog.portDirection}.`);
      return;
    }
    onSave({
      fieldId: dialog.fieldId,
      name: trimmed,
      valueType,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? `Edit ${dialog.portDirection} field` : `Add ${dialog.portDirection} field`}
      data-testid="node-port-field-dialog"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-[#1B120F] border border-[#14B8A6] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] font-mono text-xs"
      >
        <div className="flex items-center justify-between border-b border-[#382821] pb-2">
          <div className="min-w-0">
            <span
              className={`text-xs font-bold uppercase tracking-wider ${
                isInput ? 'text-[#5EEAD4]' : 'text-[#FCD34D]'
              }`}
            >
              {isEditing
                ? isInput
                  ? 'Edit Input Field'
                  : 'Edit Output Field'
                : isInput
                  ? 'Add Input Field'
                  : 'Add Output Field'}
            </span>
            <div className="text-[10px] text-[#B9AA9D] truncate mt-0.5">
              {dialog.nodeTitle} · {isInput ? 'Input Handle' : 'Output Handle'}
            </div>
          </div>
          <button
            type="button"
            aria-label="Cancel field edit"
            onClick={onClose}
            className="text-[#B9AA9D] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase text-[#B9AA9D]">Field Name</span>
          <input
            type="text"
            autoFocus
            aria-label="Port field name"
            data-testid="port-field-name-input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="e.g. repo_url, target_branch, summary"
            className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:outline-none focus:border-[#5EEAD4]"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase text-[#B9AA9D]">Field Type</span>
          <select
            aria-label="Port field type"
            data-testid="port-field-type-select"
            value={valueType}
            onChange={(e) => setValueType(e.target.value as PortDataType)}
            className="bg-[#120C0A] border border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC]"
          >
            {PORT_DATA_TYPE_OPTIONS.map((pt) => (
              <option key={`port-fld-type-${pt}`} value={pt}>
                {pt}
              </option>
            ))}
          </select>
        </label>

        {errorMsg && (
          <div
            role="alert"
            className="text-[11px] text-[#FCA5A5] bg-[#3A1713] border border-[#B91C1C] px-2.5 py-1.5 rounded-xs"
          >
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#382821]">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 border border-[#433129] text-[#B9AA9D] hover:text-white rounded-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="save-port-field-btn"
            className={`px-4 py-1.5 font-semibold rounded-xs cursor-pointer ${
              isInput
                ? 'bg-[#0F766E] hover:bg-[#14B8A6] text-[#F7F3EC]'
                : 'bg-[#B45309] hover:bg-[#D97706] text-[#F7F3EC]'
            }`}
          >
            Save Field
          </button>
        </div>
      </form>
    </div>
  );
}

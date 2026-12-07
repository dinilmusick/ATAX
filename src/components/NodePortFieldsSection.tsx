import React, { useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Braces,
  Check,
  CheckSquare,
  FileCode,
  Hash,
  List,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { FieldPieceSpec, PortDataType, VariableScopeLevel } from '../types/substrate';
import { isFieldNameDuplicate, isPortDefined } from '../utils/graphFields';
import { Button } from './ui/Button';
import { SelectInput, TextInput } from './ui/Surface';

const PORT_DATA_TYPE_OPTIONS: PortDataType[] = [
  'any',
  'string',
  'number',
  'boolean',
  'json',
  'artifact',
  'list',
];

function PortTypeIcon({
  valueType,
  className = 'w-6 h-6 shrink-0',
}: {
  valueType: PortDataType;
  className?: string;
}) {
  switch (valueType) {
    case 'string':
      return <Type className={className} />;
    case 'number':
      return <Hash className={className} />;
    case 'boolean':
      return <CheckSquare className={className} />;
    case 'json':
      return <Braces className={className} />;
    case 'artifact':
      return <FileCode className={className} />;
    case 'list':
      return <List className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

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
  scopeLevel: VariableScopeLevel | 'system' | 'subsystem';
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
    const accentText = 'text-[var(--atax-theme-accent)]';
    const dashedBorder = 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]';
    const scopeLabel =
      scopeLevel === 'vision'
        ? 'Vision'
        : scopeLevel === 'goal'
          ? 'Goal'
          : scopeLevel === 'system'
            ? 'System'
            : scopeLevel === 'subsystem'
              ? 'Subsystem'
              : 'Task';
    const spawnLabel = isInput ? 'Spawn Get Input Node' : 'Spawn Set Output Node';
    const addLabel = isInput ? 'Add Input Field' : 'Add Output Field';

    return (
      <div
        className="pt-2 border-t border-[var(--atax-theme-node-border)] space-y-2"
        data-testid={`${portDirection}-fields-tile-section`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className={`inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider font-semibold ${accentText}`}>
            {isInput ? (
              <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ArrowUpFromLine className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{isInput ? 'In' : 'Out'}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <SelectInput
              aria-label={`${scopeLabel} ${portDirection} handle type`}
              data-testid={`node-${portDirection}-type-select`}
              value={portType}
              onChange={(e) => onChangePortType(portDirection, e.target.value as PortDataType)}
              className="px-1.5 py-0.5 rounded-xs font-mono text-[10px]"
            >
              {PORT_DATA_TYPE_OPTIONS.map((pt) => (
                <option key={`${portDirection}-type-${pt}`} value={pt}>
                  {pt}
                </option>
              ))}
            </SelectInput>
            {isInsideOwnerGraph && onSpawnPortNode && isPortDefined(portType, fields) && (
              <Button
                variant="primary"
                size="iconXs"
                aria-label={spawnLabel}
                title={spawnLabel}
                data-testid={`spawn-${portDirection}-port-btn`}
                onClick={() => onSpawnPortNode(portDirection)}
                className="text-[var(--atax-theme-text)] hover:opacity-90"
              >
                {isInput ? (
                  <ArrowUpFromLine className="w-3 h-3" />
                ) : (
                  <ArrowDownToLine className="w-3 h-3" />
                )}
              </Button>
            )}
            <span className={`font-mono text-[10px] ${accentText} tabular-nums`}>
              {fields.length}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {fields.map((field) => (
            <div
              key={field.id}
              title={`${field.name} (${field.valueType})`}
              data-testid={`${portDirection}-field-tile-${field.id}`}
              className="relative h-[78px] flex flex-col items-center justify-between p-2 rounded-xs bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]"
            >
              <div className="w-full flex items-center justify-end gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="icon2xs"
                  aria-label={`Edit ${portDirection} field ${field.name}`}
                  title={`Edit ${field.name}`}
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
                  className={`${accentText} hover:opacity-75 hover:bg-transparent`}
                >
                  <Pencil className="w-3 h-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon2xs"
                  aria-label={`Delete ${portDirection} field ${field.name}`}
                  title={`Delete ${field.name}`}
                  data-testid={`delete-${portDirection}-field-${field.id}`}
                  onClick={() => onDeleteField(portDirection, field.id)}
                  className="hover:text-[#D17B7B] hover:bg-transparent"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              </div>
              <div className={`flex-[2] flex items-center justify-center min-h-0 ${accentText}`}>
                <PortTypeIcon valueType={field.valueType} className="w-6 h-6 shrink-0" />
              </div>
              <div className="flex-1 w-full flex items-center justify-center min-h-0">
                <span className="font-mono text-[10px] font-bold truncate max-w-full text-center text-[var(--atax-theme-text)]">
                  {field.name}
                </span>
              </div>
            </div>
          ))}

          <Button
            variant="secondary"
            size="none"
            themeSurface={false}
            aria-label={addLabel}
            title={addLabel}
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
            className={`h-[78px] p-2 rounded-xs border-dashed ${dashedBorder} bg-[var(--atax-theme-canvas)] hover:bg-[var(--atax-theme-canvas-panel-strong)] ${accentText}`}
          >
            <Plus className="w-6 h-6" />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3" data-testid="node-port-fields-sections">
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
        data-theme-surface="panel"
        className="w-full max-w-md bg-[#1B120F] border border-[#14B8A6] rounded-sm shadow-2xl p-5 space-y-4 text-[#F7F3EC] atax-text-mono"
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
          </div>
          <Button
            variant="ghost"
            size="iconXs"
            aria-label="Cancel field edit"
            title="Close"
            onClick={onClose}
            className="text-[#B9AA9D] hover:text-white"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase text-[#B9AA9D]">Field Name</span>
          <TextInput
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
            className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC] focus:border-[#5EEAD4]"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] uppercase text-[#B9AA9D]">Field Type</span>
          <SelectInput
            aria-label="Port field type"
            data-testid="port-field-type-select"
            value={valueType}
            onChange={(e) => setValueType(e.target.value as PortDataType)}
            className="bg-[#120C0A] border-[#433129] px-2.5 py-1.5 rounded-xs text-[#F7F3EC]"
          >
            {PORT_DATA_TYPE_OPTIONS.map((pt) => (
              <option key={`port-fld-type-${pt}`} value={pt}>
                {pt}
              </option>
            ))}
          </SelectInput>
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
          <Button
            variant="secondary"
            size="none"
            themeSurface={false}
            aria-label="Cancel"
            title="Cancel"
            onClick={onClose}
            className="p-2 border-[#433129] bg-transparent text-[#B9AA9D] hover:text-white rounded-xs"
          >
            <X className="w-4 h-4" />
          </Button>
          <Button
            type="submit"
            variant={isInput ? 'teal' : 'warning'}
            size="none"
            aria-label="Save Field"
            title="Save Field"
            data-testid="save-port-field-btn"
            className="p-2 rounded-xs"
          >
            <Check className="w-4 h-4" />
          </Button>
        </div>
      </form>
    </div>
  );
}

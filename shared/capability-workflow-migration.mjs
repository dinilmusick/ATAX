import {
  WORKFLOW_ENTITY_KIND,
  CAPABILITY_WORKFLOW_ENTITY_KIND,
  isWorkflowEntityKind,
  createCapabilityWorkflowReference,
  createGoalGraphCapabilityWorkflowNode,
} from './capability-workflow-identity-contract.mjs';

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function stableSlugHash(input) {
  const str = String(input || '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(7, '0').slice(0, 7);
}

export function deriveCanonicalWorkflowId(legacyRecord) {
  if (!isRecord(legacyRecord)) return null;
  const existing =
    (typeof legacyRecord.workflowId === 'string' && legacyRecord.workflowId.trim()) ||
    (typeof legacyRecord.canonicalWorkflowId === 'string' && legacyRecord.canonicalWorkflowId.trim()) ||
    '';
  if (existing && existing.startsWith('w_')) return existing;
  const sourceId = typeof legacyRecord.id === 'string' ? legacyRecord.id.trim() : '';
  if (!sourceId) return null;
  const clean = sourceId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 5).padEnd(5, 'x');
  return `w_${clean}${stableSlugHash(sourceId)}`;
}

function convertLegacyContentToWorkflowDefinition(record, workflowId) {
  const nodes = [];
  const edges = [];
  const includedIds = new Set();

  const legacyActions = Array.isArray(record.actions)
    ? record.actions
    : Array.isArray(record.actionList)
      ? record.actionList
      : Array.isArray(record.steps)
        ? record.steps
        : [];

  let prevNodeId = null;
  for (let i = 0; i < legacyActions.length; i += 1) {
    const act = legacyActions[i];
    if (!act) continue;
    const nodeId = typeof act === 'string' ? `step_${i + 1}` : String(act.id || `step_${i + 1}`).trim();
    if (includedIds.has(nodeId)) continue;
    includedIds.add(nodeId);

    if (isRecord(act) && act.capabilityId && act.endpointId) {
      nodes.push({
        id: nodeId,
        kind: 'capability_endpoint',
        label: act.title || act.label || `Step ${i + 1}`,
        capabilityCategory: act.capabilityCategory === 'custom' ? 'custom' : 'stock',
        capabilityId: String(act.capabilityId),
        endpointId: String(act.endpointId),
        ...(isRecord(act.input) ? { input: act.input } : {}),
      });
    } else {
      const title = typeof act === 'string' ? act : (act.title || act.text || act.label || `Step ${i + 1}`);
      nodes.push({
        id: nodeId,
        kind: 'script',
        label: String(title),
        language: 'javascript',
        code: isRecord(act) && typeof act.code === 'string'
          ? act.code
          : `return { step: ${JSON.stringify(String(title))}, completed: ${Boolean(isRecord(act) && (act.completed || act.done))} };`,
      });
    }

    if (prevNodeId) {
      edges.push({ id: `${prevNodeId}->${nodeId}`, source: prevNodeId, target: nodeId });
    }
    prevNodeId = nodeId;
  }

  for (const cap of Array.isArray(record.attachedCapabilities) ? record.attachedCapabilities : []) {
    if (!isRecord(cap) || !cap.id || includedIds.has(cap.id)) continue;
    includedIds.add(cap.id);
    if (cap.kind === 'workflow') {
      nodes.push({ id: cap.id, kind: 'sub_workflow', label: cap.title || cap.slug || cap.id, subWorkflowId: cap.targetId || cap.slug || cap.id });
    } else {
      nodes.push({
        id: cap.id,
        kind: 'capability_endpoint',
        label: cap.title || cap.slug || cap.id,
        capabilityCategory: cap.capabilityCategory === 'custom' ? 'custom' : 'stock',
        capabilityId: cap.slug || cap.targetId || cap.id,
        endpointId: cap.endpointSlug || 'default',
      });
    }
  }

  for (const sc of Array.isArray(record.scriptNodes) ? record.scriptNodes : []) {
    if (!isRecord(sc) || !sc.id || includedIds.has(sc.id)) continue;
    includedIds.add(sc.id);
    nodes.push({ id: sc.id, kind: 'script', label: sc.title || sc.id, code: sc.code || 'return inputs;', language: sc.language || 'javascript' });
  }

  for (const ev of Array.isArray(record.evalNodes) ? record.evalNodes : []) {
    if (!isRecord(ev) || !ev.id || includedIds.has(ev.id)) continue;
    includedIds.add(ev.id);
    nodes.push({ id: ev.id, kind: 'eval', label: ev.title || 'Evaluator Gate', evaluatorScript: ev.evaluatorScript || 'nonempty', expectedValue: ev.expectedValue ?? '' });
  }

  for (const br of Array.isArray(record.branchingNodes) ? record.branchingNodes : []) {
    if (!isRecord(br) || !br.id || includedIds.has(br.id)) continue;
    includedIds.add(br.id);
    nodes.push({ id: br.id, kind: 'branch', label: br.title || br.id, branchKind: br.kind || 'single_in_multi_out' });
  }

  for (const edge of Array.isArray(record.edges) ? record.edges : []) {
    if (!isRecord(edge) || !edge.source || !edge.target) continue;
    if (!includedIds.has(edge.source) || !includedIds.has(edge.target) || edge.source === edge.target) continue;
    const edgeId = edge.id || `${edge.source}->${edge.target}`;
    if (!edges.some((e) => e.id === edgeId)) {
      edges.push({ id: edgeId, source: edge.source, target: edge.target, ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}), ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}) });
    }
  }

  if (nodes.length === 0) {
    nodes.push({ id: 'entry', kind: 'script', label: record.title || record.name || `Workflow ${workflowId}`, language: 'javascript', code: 'return inputs;' });
  }

  return { schemaVersion: 1, nodes, edges, outputNodeId: nodes[nodes.length - 1].id };
}

export function migrateLegacyRecordsToCapabilityWorkflows({
  existingWorkflows = [],
  legacyRecords = [],
  stickyNotes = [],
  annotations = [],
  dependencies = [],
  evidence = [],
  history = [],
  nowIso = new Date().toISOString(),
} = {}) {
  const workflowById = new Map();
  const legacyIdToWorkflowId = new Map();
  const unmappable = [];
  const goalWorkflowNodes = [];

  for (const wf of Array.isArray(existingWorkflows) ? existingWorkflows : []) {
    if (!isRecord(wf) || !wf.id) continue;
    const cloned = {
      ...wf,
      entityKind: CAPABILITY_WORKFLOW_ENTITY_KIND,
      kind: wf.kind === 'temporary' ? 'temporary' : 'saved',
      stickyNotes: Array.isArray(wf.stickyNotes) ? [...wf.stickyNotes] : [],
      annotations: Array.isArray(wf.annotations) ? [...wf.annotations] : [],
      dependencies: Array.isArray(wf.dependencies) ? [...wf.dependencies] : [],
      evidence: Array.isArray(wf.evidence) ? [...wf.evidence] : [],
      history: Array.isArray(wf.history) ? [...wf.history] : [],
    };
    delete cloned.taskId;
    delete cloned.task_id;
    workflowById.set(wf.id, cloned);
  }

  for (const rec of Array.isArray(legacyRecords) ? legacyRecords : []) {
    if (!isRecord(rec) || (!rec.id && !rec.workflowId)) {
      unmappable.push({ record: rec, reason: 'missing_identifier' });
      continue;
    }
    const workflowId = deriveCanonicalWorkflowId(rec);
    if (!workflowId) {
      unmappable.push({ record: rec, reason: 'could_not_derive_workflow_id' });
      continue;
    }
    if (rec.id) legacyIdToWorkflowId.set(String(rec.id), workflowId);

    if (!workflowById.has(workflowId)) {
      const definition = isRecord(rec.definition) && Array.isArray(rec.definition.nodes) && rec.definition.nodes.length > 0
        ? rec.definition
        : convertLegacyContentToWorkflowDefinition(rec, workflowId);

      workflowById.set(workflowId, {
        id: workflowId,
        entityKind: CAPABILITY_WORKFLOW_ENTITY_KIND,
        kind: 'saved',
        name: rec.title || rec.name || `Workflow ${workflowId}`,
        description: rec.description || '',
        revision: Number.isInteger(rec.revision) && rec.revision >= 1 ? rec.revision : 1,
        status: rec.status === 'completed' ? 'completed' : 'draft',
        definition,
        stickyNotes: [],
        annotations: [],
        dependencies: [],
        evidence: [],
        history: [],
        createdAt: rec.createdAt || nowIso,
        updatedAt: rec.updatedAt || nowIso,
        migratedFromRecordId: rec.id || null,
      });
    }

    const goalId = rec.goalId || rec.parentGoalId || rec.parentId || null;
    if (goalId) {
      const nodeId = `gwn_${stableSlugHash(`${goalId}:${workflowId}`)}`;
      if (!goalWorkflowNodes.some((n) => n.id === nodeId)) {
        goalWorkflowNodes.push({
          goalId: String(goalId),
          node: createGoalGraphCapabilityWorkflowNode({
            id: nodeId,
            workflowId,
            revision: workflowById.get(workflowId).revision,
            label: workflowById.get(workflowId).name,
          }),
          reference: createCapabilityWorkflowReference({
            workflowId,
            revision: workflowById.get(workflowId).revision,
            goalNodeId: String(goalId),
          }),
        });
      }
    }
  }

  const resolveTargetWorkflowId = (refId) => {
    if (!refId) return null;
    const str = String(refId);
    if (workflowById.has(str)) return str;
    return legacyIdToWorkflowId.get(str) || null;
  };

  const migratedStickyNotes = [];
  for (const note of Array.isArray(stickyNotes) ? stickyNotes : []) {
    if (!isRecord(note)) continue;
    const targetWfId = resolveTargetWorkflowId(note.workflowId || note.entityId || note.ownerId || note.taskId);
    const cleanNote = { ...note };
    delete cleanNote.taskId;
    if (targetWfId) {
      cleanNote.workflowId = targetWfId;
      const wf = workflowById.get(targetWfId);
      if (wf && !wf.stickyNotes.some((n) => n.id && n.id === cleanNote.id)) wf.stickyNotes.push(cleanNote);
    }
    migratedStickyNotes.push(cleanNote);
  }

  const migratedAnnotations = [];
  for (const ann of Array.isArray(annotations) ? annotations : []) {
    if (!isRecord(ann)) continue;
    const targetWfId = resolveTargetWorkflowId(ann.workflowId || ann.entityId || ann.ownerId || ann.taskId);
    const cleanAnn = { ...ann };
    delete cleanAnn.taskId;
    if (targetWfId) {
      cleanAnn.workflowId = targetWfId;
      const wf = workflowById.get(targetWfId);
      if (wf && !wf.annotations.some((a) => a.id && a.id === cleanAnn.id)) wf.annotations.push(cleanAnn);
    }
    migratedAnnotations.push(cleanAnn);
  }

  const migratedDependencies = [];
  const depKeys = new Set();
  for (const dep of Array.isArray(dependencies) ? dependencies : []) {
    if (!isRecord(dep)) continue;
    const fromWf = resolveTargetWorkflowId(dep.workflowId || dep.sourceWorkflowId || dep.fromId || dep.taskId);
    const toWf = resolveTargetWorkflowId(dep.dependsOnWorkflowId || dep.targetWorkflowId || dep.toId || dep.dependsOnTaskId);
    if (!fromWf || !toWf || fromWf === toWf) continue;
    const key = `${fromWf}->${toWf}`;
    if (depKeys.has(key)) continue;
    depKeys.add(key);
    migratedDependencies.push({ workflowId: fromWf, dependsOnWorkflowId: toWf });
    const wf = workflowById.get(fromWf);
    if (wf && !wf.dependencies.includes(toWf)) wf.dependencies.push(toWf);
  }

  const migratedEvidence = [];
  for (const ev of Array.isArray(evidence) ? evidence : []) {
    if (!isRecord(ev)) continue;
    const targetWfId = resolveTargetWorkflowId(ev.workflowId || ev.entityId || ev.taskId);
    const cleanEv = { ...ev };
    delete cleanEv.taskId;
    if (targetWfId) {
      cleanEv.workflowId = targetWfId;
      const wf = workflowById.get(targetWfId);
      if (wf && !wf.evidence.some((e) => e.id && e.id === cleanEv.id)) wf.evidence.push(cleanEv);
    }
    migratedEvidence.push(cleanEv);
  }

  const migratedHistory = [];
  for (const entry of Array.isArray(history) ? history : []) {
    if (!isRecord(entry)) continue;
    const targetWfId = resolveTargetWorkflowId(entry.workflowId || entry.entityId || entry.taskId);
    const cleanEntry = { ...entry };
    delete cleanEntry.taskId;
    if (targetWfId) {
      cleanEntry.workflowId = targetWfId;
      const wf = workflowById.get(targetWfId);
      if (wf && !wf.history.some((h) => h.id && h.id === cleanEntry.id)) wf.history.push(cleanEntry);
    }
    migratedHistory.push(cleanEntry);
  }

  return {
    workflows: Array.from(workflowById.values()),
    goalWorkflowNodes,
    stickyNotes: migratedStickyNotes,
    annotations: migratedAnnotations,
    dependencies: migratedDependencies,
    evidence: migratedEvidence,
    history: migratedHistory,
    idMap: Object.fromEntries(legacyIdToWorkflowId.entries()),
    unmappable,
  };
}

export function certifyMigration(input, result) {
  const errors = [];
  const existingCount = Array.isArray(input.existingWorkflows) ? input.existingWorkflows.length : 0;
  const stickyCount = Array.isArray(input.stickyNotes) ? input.stickyNotes.length : 0;
  const annotationCount = Array.isArray(input.annotations) ? input.annotations.length : 0;
  const evidenceCount = Array.isArray(input.evidence) ? input.evidence.length : 0;
  const historyCount = Array.isArray(input.history) ? input.history.length : 0;

  for (const wf of Array.isArray(input.existingWorkflows) ? input.existingWorkflows : []) {
    if (wf?.id && !result.workflows.some((w) => w.id === wf.id)) {
      errors.push(`Existing workflow ID "${wf.id}" was lost during migration.`);
    }
  }
  for (const wf of result.workflows) {
    if (wf.kind === 'task' || 'taskId' in wf || 'task_id' in wf) {
      errors.push(`Migrated workflow "${wf.id}" retains prohibited legacy task fields.`);
    }
    if (!isWorkflowEntityKind(wf.entityKind)) {
      errors.push(`Migrated workflow "${wf.id}" is missing canonical entityKind.`);
    }
  }
  if (result.stickyNotes.length < stickyCount) errors.push(`Sticky note count dropped (${result.stickyNotes.length} < ${stickyCount}).`);
  if (result.annotations.length < annotationCount) errors.push(`Annotation count dropped (${result.annotations.length} < ${annotationCount}).`);
  if (result.evidence.length < evidenceCount) errors.push(`Evidence count dropped (${result.evidence.length} < ${evidenceCount}).`);
  if (result.history.length < historyCount) errors.push(`History count dropped (${result.history.length} < ${historyCount}).`);
  if (result.workflows.length < existingCount) errors.push(`Workflow count dropped below pre-existing count (${result.workflows.length} < ${existingCount}).`);

  return {
    certified: errors.length === 0,
    errors,
    summary: {
      workflowsCount: result.workflows.length,
      goalWorkflowNodesCount: result.goalWorkflowNodes.length,
      stickyNotesPreserved: result.stickyNotes.length,
      annotationsPreserved: result.annotations.length,
      dependenciesMigrated: result.dependencies.length,
      evidencePreserved: result.evidence.length,
      historyPreserved: result.history.length,
      unmappableCount: result.unmappable.length,
    },
  };
}

export const migrateLegacyRecordsToWorkflows = migrateLegacyRecordsToCapabilityWorkflows;

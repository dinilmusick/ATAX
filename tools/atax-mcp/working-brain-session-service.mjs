/**
 * Session-scoped Working Brain orchestration seam.
 *
 * Follow-up implementation must inject canonical storage/session adapters from
 * worker.mjs; this module deliberately does not create a second Brain store.
 */
import {
  assertWorkingBrainSelected,
  assertWorkingBrainSessionMatch,
  buildWorkingBrainSelectionMenu,
  WorkingBrainSessionError,
} from '../../shared/working-brain-session-contract.mjs';

export function createWorkingBrainSessionService({
  listWorkingBrains,
  createWorkingBrain,
  getSessionBinding,
  saveSessionBinding,
  getWorkingBrain,
} = {}) {
  for (const [name, fn] of Object.entries({
    listWorkingBrains, createWorkingBrain, getSessionBinding, saveSessionBinding, getWorkingBrain,
  })) {
    if (typeof fn !== 'function') throw new TypeError(`Missing Working Brain session adapter: ${name}`);
  }

  return {
    async options({ principal, sessionId, db } = {}) {
      const brains = await listWorkingBrains({ principal, db });
      const binding = await getSessionBinding({ principal, sessionId, db });
      return {
        ...buildWorkingBrainSelectionMenu(brains),
        selected_working_brain_id: binding?.workingBrainId || binding?.working_brain_id || null,
      };
    },

    async select({ principal, sessionId, workingBrainId, create, db } = {}) {
      if (!principal || !sessionId) {
        throw new WorkingBrainSessionError('session_identity_required', 'Authenticated principal and MCP session identity are required.');
      }
      let brain;
      if (create) {
        brain = await createWorkingBrain({ principal, db, ...create });
      } else {
        brain = await getWorkingBrain({ principal, workingBrainId, db });
      }
      if (!brain?.id) {
        throw new WorkingBrainSessionError('working_brain_not_found', 'The requested Working Brain is unavailable to this principal.');
      }
      const binding = {
        principal_id: principal.id || principal.subject || principal.sub,
        session_id: sessionId,
        working_brain_id: brain.id,
        selected_at: new Date().toISOString(),
      };
      await saveSessionBinding({ principal, sessionId, binding, db });
      const compactBrain = (() => {
        if (!brain || typeof brain !== 'object') return brain;
        const { definition: _dropDef, distortion, ...rest } = brain;
        if (!distortion || typeof distortion !== 'object') return rest;
        const { tagDeltas64: _dropT64, warpPairs: _dropWp, ...compactDistortion } = distortion;
        return { ...rest, distortion: compactDistortion };
      })();
      return { selected: true, working_brain: compactBrain, session_binding: binding };
    },

    async resolve({ principal, sessionId, requestedWorkingBrainId = null, db } = {}) {
      const binding = await getSessionBinding({ principal, sessionId, db });
      const workingBrainId = assertWorkingBrainSessionMatch(binding, requestedWorkingBrainId);
      const brain = await getWorkingBrain({ principal, workingBrainId, db });
      if (!brain?.id) {
        throw new WorkingBrainSessionError('selected_working_brain_unavailable', 'The session-selected Working Brain no longer exists or is not accessible.');
      }
      return { binding, workingBrain: brain, workingBrainId };
    },
  };
}

export { assertWorkingBrainSelected };

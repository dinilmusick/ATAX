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
    async options({ principal, sessionId } = {}) {
      const brains = await listWorkingBrains({ principal });
      const binding = await getSessionBinding({ principal, sessionId });
      return {
        ...buildWorkingBrainSelectionMenu(brains),
        selected_working_brain_id: binding?.workingBrainId || null,
      };
    },

    async select({ principal, sessionId, workingBrainId, create } = {}) {
      if (!principal || !sessionId) {
        throw new WorkingBrainSessionError('session_identity_required', 'Authenticated principal and MCP session identity are required.');
      }
      let brain;
      if (create) {
        brain = await createWorkingBrain({ principal, ...create });
      } else {
        brain = await getWorkingBrain({ principal, workingBrainId });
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
      await saveSessionBinding({ principal, sessionId, binding });
      return { selected: true, working_brain: brain, session_binding: binding };
    },

    async resolve({ principal, sessionId, requestedWorkingBrainId = null } = {}) {
      const binding = await getSessionBinding({ principal, sessionId });
      const workingBrainId = assertWorkingBrainSessionMatch(binding, requestedWorkingBrainId);
      const brain = await getWorkingBrain({ principal, workingBrainId });
      if (!brain?.id) {
        throw new WorkingBrainSessionError('selected_working_brain_unavailable', 'The session-selected Working Brain no longer exists or is not accessible.');
      }
      return { binding, workingBrain: brain, workingBrainId };
    },
  };
}

export { assertWorkingBrainSelected };

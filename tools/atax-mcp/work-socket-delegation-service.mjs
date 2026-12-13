/**
 * WorkSocket delegation service integration seam.
 * Storage, claim checks, and agent assignment are injected by canonical adapters.
 * This service prepares checkpoints and continuation envelopes; it never dispatches agents.
 */
import {
  buildDelegationGuidance,
  buildExternalHandoffEnvelope,
  normalizeProgressCheckpoint,
} from '../../shared/work-socket-delegation-contract.mjs';

export class WorkSocketDelegationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkSocketDelegationError';
    this.code = code;
    this.details = details;
  }
}

const requireAdapter = (adapters, name) => {
  if (typeof adapters?.[name] !== 'function') {
    throw new WorkSocketDelegationError('adapter_not_configured', 'Missing canonical adapter: ' + name, { adapter: name });
  }
  return adapters[name];
};

/**
 * Required adapters:
 * getSocket, getBudgetSnapshot, getProgressJournal, checkClaim,
 * appendCheckpoint, releaseClaim.
 * appendCheckpoint must use the canonical fenced heartbeat/checkpoint path.
 * releaseClaim must use the canonical fenced release path.
 */
export function createWorkSocketDelegationService(adapters = {}) {
  const getSocket = requireAdapter(adapters, 'getSocket');
  const getBudgetSnapshot = requireAdapter(adapters, 'getBudgetSnapshot');
  const getProgressJournal = requireAdapter(adapters, 'getProgressJournal');

  return Object.freeze({
    async inspect(socketId) {
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      const [budget, journal] = await Promise.all([
        getBudgetSnapshot(socket.id),
        getProgressJournal(socket.id, { limit: 50 }),
      ]);
      return {
        socket,
        guidance: buildDelegationGuidance({
          level: socket.level,
          title: socket.title || socket.id,
          budget,
          hasUnfinishedWork: !['completed', 'verified'].includes(String(socket.status || '').toLowerCase()),
        }),
        budget,
        journal: Array.isArray(journal) ? journal : [],
      };
    },

    async checkpointAndPrepareHandoff({ socketId, agentId, claimToken, checkpoint, acceptance = [], verification = {} } = {}) {
      const checkClaim = requireAdapter(adapters, 'checkClaim');
      const appendCheckpoint = requireAdapter(adapters, 'appendCheckpoint');
      const releaseClaim = requireAdapter(adapters, 'releaseClaim');
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      const normalized = normalizeProgressCheckpoint(checkpoint);
      if (normalized.agentId !== String(agentId || '')) throw new WorkSocketDelegationError('agent_identity_mismatch', 'Checkpoint agent identity does not match the active claimant.');
      const ownsClaim = await checkClaim({ socketId: socket.id, agentId, claimToken });
      if (!ownsClaim) throw new WorkSocketDelegationError('claim_not_owned', 'The active WorkSocket claim is missing, expired or fenced out. Do not mutate this socket.');
      const persisted = await appendCheckpoint({ socket, agentId, claimToken, checkpoint: normalized });
      if (!persisted || persisted.persisted !== true) throw new WorkSocketDelegationError('checkpoint_not_persisted', 'Checkpoint persistence was not confirmed; claim remains untouched.');
      const released = await releaseClaim({ socketId: socket.id, agentId, claimToken });
      if (!released || released.released !== true) throw new WorkSocketDelegationError('claim_release_unconfirmed', 'Checkpoint was persisted, but claim release was not confirmed. Do not dispatch continuation yet.', { checkpointPersisted: true });
      const [journal, budget] = await Promise.all([
        getProgressJournal(socket.id, { limit: 50 }),
        getBudgetSnapshot(socket.id),
      ]);
      const envelope = buildExternalHandoffEnvelope({
        socketId: socket.id, level: socket.level, checkpoint: normalized,
        journal: Array.isArray(journal) ? journal : [], acceptance, verification,
      });
      return { status: 'handoff_prepared', persistedCheckpoint: persisted, releasedClaim: released, envelope, dispatchPerformed: false, budget };
    },
  });
}

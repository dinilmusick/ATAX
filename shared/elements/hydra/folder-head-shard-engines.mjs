/** ATAX Hydra Integrity, Sync & Diversification Engines (from @kloks/hydra). */
import { computeManifestChecksum, HydraDomainError } from './folder-head-shard-domain.mjs';

export function compareHeadVersions(store, folderId, ownerId) {
    const mainHead = store.getMainHead(folderId, ownerId);
    const allHeads = store.listHeads(folderId, ownerId);
    const heads = allHeads.map((h) => {
        const versionLag = Math.max(0, mainHead.version - h.version);
        const checksumMatchesMain = mainHead.checksum === h.checksum;
        const isStale = h.role === 'secondary' &&
            (versionLag > 0 || !checksumMatchesMain || h.syncState === 'stale' || h.syncState === 'pending');
        const isFailed = h.syncState === 'failed' || h.syncState === 'interrupted';
        return {
            headId: h.headId,
            role: h.role,
            headVersion: h.version,
            mainVersion: mainHead.version,
            versionLag,
            checksumMatchesMain,
            syncState: h.syncState,
            isStale,
            isFailed,
        };
    });
    return {
        folderId,
        mainHeadId: mainHead.headId,
        mainVersion: mainHead.version,
        mainChecksum: mainHead.checksum,
        heads,
    };
}
export function verifyHeadIntegrity(store, adapter, folderId, ownerId, headId, nowMs = Date.now()) {
    const mainHead = store.getMainHead(folderId, ownerId);
    const heads = store.listHeads(folderId, ownerId);
    const target = heads.find((h) => h.headId === headId);
    if (!target)
        throw new HydraDomainError('HEAD_NOT_FOUND', `Head ${headId} not found`);
    const actualChecksum = adapter.readHeadChecksum(headId);
    const expectedChecksum = mainHead.checksum;
    const verified = target.version === mainHead.version && expectedChecksum === actualChecksum;
    if (verified) {
        store.updateHeadSyncRecord(headId, {
            syncState: target.syncState,
            version: target.version,
            checksum: actualChecksum,
            lastVerifiedMs: nowMs,
            lastError: null,
            checkpoint: target.checkpoint,
        });
        return {
            headId,
            expectedChecksum,
            actualChecksum,
            verified: true,
            detail: 'checksum verified against Main Head',
        };
    }
    store.updateHeadSyncRecord(headId, {
        syncState: target.role === 'secondary' ? 'failed' : target.syncState,
        version: target.version,
        checksum: actualChecksum,
        lastVerifiedMs: nowMs,
        lastError: 'checksum mismatch against Main Head',
        checkpoint: target.checkpoint,
    });
    return {
        headId,
        expectedChecksum,
        actualChecksum,
        verified: false,
        detail: 'checksum mismatch against Main Head',
    };
}
export function planSync(store, folderId, ownerId, trigger) {
    const mainHead = store.getMainHead(folderId, ownerId);
    const allHeads = store.listHeads(folderId, ownerId);
    const steps = [];
    for (const h of allHeads) {
        if (h.role !== 'secondary')
            continue;
        if (h.syncState === 'interrupted' && h.checkpoint && h.checkpoint.targetVersion === mainHead.version) {
            steps.push({
                sourceHeadId: mainHead.headId,
                targetHeadId: h.headId,
                sourceVersion: mainHead.version,
                targetVersion: h.version,
                resumeFromIndex: h.checkpoint.transferredAssetCount,
                action: 'resume_checkpoint',
            });
            continue;
        }
        const alreadySynced = h.syncState === 'synced' &&
            h.version === mainHead.version &&
            mainHead.checksum === h.checksum;
        steps.push({
            sourceHeadId: mainHead.headId,
            targetHeadId: h.headId,
            sourceVersion: mainHead.version,
            targetVersion: h.version,
            resumeFromIndex: 0,
            action: alreadySynced ? 'already_synced' : 'full_sync',
        });
    }
    return {
        folderId,
        mainHeadId: mainHead.headId,
        mainVersion: mainHead.version,
        trigger,
        steps,
    };
}
function syncSingleSecondary(store, adapter, folderId, mainHeadId, targetHead, snapshot, resumeFromIndex, nowMs) {
    const resumed = resumeFromIndex > 0;
    try {
        const res = adapter.syncHeadFromSnapshot(targetHead.headId, targetHead.shardIds, snapshot, resumeFromIndex);
        if (!res.completed) {
            const checkpoint = {
                folderId,
                sourceHeadId: mainHeadId,
                targetHeadId: targetHead.headId,
                targetVersion: snapshot.version,
                transferredAssetCount: res.transferredCount,
                totalAssetCount: res.totalCount,
                lastAssetId: res.lastAssetId,
                interruptedAtMs: nowMs,
            };
            store.updateHeadSyncRecord(targetHead.headId, {
                syncState: 'interrupted',
                version: targetHead.version,
                checksum: targetHead.checksum,
                lastError: res.errorMessage ?? 'transfer interrupted mid-sync',
                checkpoint,
            });
            return {
                headId: targetHead.headId,
                syncState: 'interrupted',
                syncedVersion: targetHead.version,
                checksum: null,
                transferredAssets: res.transferredCount,
                resumedFromCheckpoint: resumed,
                errorMessage: res.errorMessage ?? 'transfer interrupted mid-sync',
            };
        }
        if (res.writtenChecksum !== snapshot.checksum) {
            store.updateHeadSyncRecord(targetHead.headId, {
                syncState: 'failed',
                version: targetHead.version,
                checksum: res.writtenChecksum,
                lastVerifiedMs: nowMs,
                lastError: 'post-sync checksum verification failed',
                checkpoint: null,
            });
            return {
                headId: targetHead.headId,
                syncState: 'failed',
                syncedVersion: targetHead.version,
                checksum: res.writtenChecksum,
                transferredAssets: res.transferredCount,
                resumedFromCheckpoint: resumed,
                errorMessage: 'post-sync checksum verification failed',
            };
        }
        store.updateHeadSyncRecord(targetHead.headId, {
            syncState: 'synced',
            version: snapshot.version,
            checksum: snapshot.checksum,
            lastSyncedMs: nowMs,
            lastVerifiedMs: nowMs,
            lastError: null,
            checkpoint: null,
        });
        return {
            headId: targetHead.headId,
            syncState: 'synced',
            syncedVersion: snapshot.version,
            checksum: snapshot.checksum,
            transferredAssets: res.transferredCount,
            resumedFromCheckpoint: resumed,
            errorMessage: null,
        };
    }
    catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'storage adapter sync failed';
        store.updateHeadSyncRecord(targetHead.headId, {
            syncState: 'failed',
            version: targetHead.version,
            checksum: targetHead.checksum,
            lastError: errorMessage,
            checkpoint: targetHead.checkpoint,
        });
        return {
            headId: targetHead.headId,
            syncState: 'failed',
            syncedVersion: targetHead.version,
            checksum: null,
            transferredAssets: 0,
            resumedFromCheckpoint: resumed,
            errorMessage,
        };
    }
}
export function executeSync(store, adapter, folderId, ownerId, trigger, nowMs = Date.now()) {
    const plan = planSync(store, folderId, ownerId, trigger);
    const mainView = store.readFromMainHead(folderId, ownerId);
    const mainHead = store.getMainHead(folderId, ownerId);
    const mainCs = mainView.checksum ?? computeManifestChecksum(mainView.assets);
    const mainSnapshot = {
        headId: mainHead.headId,
        version: mainView.version,
        checksum: mainCs,
        assets: mainView.assets,
    };
    try {
        adapter.writeHeadSnapshot(mainHead.headId, mainHead.shardIds, mainSnapshot);
    }
    catch (err) {
        throw new HydraDomainError('ADAPTER_OPERATION_FAILED', err instanceof Error ? err.message : 'Failed to write Main Head snapshot');
    }
    const heads = store.listHeads(folderId, ownerId);
    const outcomes = [];
    let allSucceeded = true;
    for (const step of plan.steps) {
        if (step.action === 'already_synced') {
            outcomes.push({
                headId: step.targetHeadId,
                syncState: 'synced',
                syncedVersion: step.sourceVersion,
                checksum: mainSnapshot.checksum,
                transferredAssets: 0,
                resumedFromCheckpoint: false,
                errorMessage: null,
            });
            continue;
        }
        const targetHead = heads.find((h) => h.headId === step.targetHeadId);
        if (!targetHead)
            continue;
        const outcome = syncSingleSecondary(store, adapter, folderId, mainHead.headId, targetHead, mainSnapshot, step.resumeFromIndex, nowMs);
        if (outcome.syncState !== 'synced')
            allSucceeded = false;
        outcomes.push(outcome);
    }
    return {
        folderId,
        mainHeadId: plan.mainHeadId,
        trigger,
        targetVersion: plan.mainVersion,
        outcomes,
        allSucceeded,
    };
}
export function resumeInterruptedSync(store, adapter, folderId, ownerId, targetHeadId, nowMs = Date.now()) {
    const mainView = store.readFromMainHead(folderId, ownerId);
    const mainHead = store.getMainHead(folderId, ownerId);
    const target = store.listHeads(folderId, ownerId).find((h) => h.headId === targetHeadId);
    if (!target)
        throw new HydraDomainError('HEAD_NOT_FOUND', `Head ${targetHeadId} not found`);
    if (!target.checkpoint) {
        throw new HydraDomainError('NO_CHECKPOINT_TO_RESUME', `Head ${targetHeadId} has no interrupted checkpoint`);
    }
    const resumeIdx = target.checkpoint.targetVersion === mainView.version
        ? target.checkpoint.transferredAssetCount
        : 0;
    const mainCs = mainView.checksum ?? computeManifestChecksum(mainView.assets);
    const snapshot = {
        headId: mainHead.headId,
        version: mainView.version,
        checksum: mainCs,
        assets: mainView.assets,
    };
    return syncSingleSecondary(store, adapter, folderId, mainHead.headId, target, snapshot, resumeIdx, nowMs);
}
export function assessFolderDiversification(store, folderId, ownerId) {
    const heads = store.listHeads(folderId, ownerId);
    const distinctFamilies = [];
    const warnings = [];
    for (const h of heads) {
        for (const sid of h.shardIds) {
            const sh = store.getShard(sid);
            if (!distinctFamilies.includes(sh.providerFamily)) {
                distinctFamilies.push(sh.providerFamily);
            }
        }
    }
    if (heads.length === 1) {
        warnings.push({
            kind: 'single_head_no_redundancy',
            providerFamily: distinctFamilies[0] ?? 'unknown',
            affectedHeadIds: [heads[0].headId],
            message: 'Folder has only one Head; add a Head on an independent provider family for redundancy',
        });
    }
    for (const fam of distinctFamilies) {
        const headIdsForFam = [];
        const accountRefsForFam = [];
        for (const h of heads) {
            let usesFam = false;
            for (const sid of h.shardIds) {
                const sh = store.getShard(sid);
                if (sh.providerFamily === fam) {
                    usesFam = true;
                    if (!accountRefsForFam.includes(sh.accountRef)) {
                        accountRefsForFam.push(sh.accountRef);
                    }
                }
            }
            if (usesFam && !headIdsForFam.includes(h.headId)) {
                headIdsForFam.push(h.headId);
            }
        }
        if (headIdsForFam.length > 1) {
            if (accountRefsForFam.length > 1) {
                warnings.push({
                    kind: 'same_provider_family_different_accounts',
                    providerFamily: fam,
                    affectedHeadIds: headIdsForFam,
                    message: `Multiple Heads use different accounts within the same provider family (${fam}); separate accounts do not count as independent provider diversification`,
                });
            }
            else {
                warnings.push({
                    kind: 'same_provider_family_across_heads',
                    providerFamily: fam,
                    affectedHeadIds: headIdsForFam,
                    message: `Multiple Heads are backed by the same provider family (${fam})`,
                });
            }
        }
    }
    return {
        folderId,
        totalHeads: heads.length,
        distinctProviderFamilies: distinctFamilies,
        isDiversified: heads.length >= 2 && distinctFamilies.length >= 2 && warnings.length === 0,
        warnings,
    };
}
export class DiversificationAdvisor {
    recommendations = [];
    nextSeq = 1;
    listRecommendations(ownerId) {
        return this.recommendations.filter((r) => r.ownerId === ownerId).map((r) => ({ ...r }));
    }
    /**
     * Evaluates a newly available Shard provider and emits Pending recommendations for Folders
     * that would benefit from another Head. NEVER creates a Head or copies data automatically.
     */
    evaluateNewProvider(store, ownerId, newShardId, nowMs = Date.now()) {
        const shard = store.getShard(newShardId);
        const folders = store.listFolders(ownerId);
        const created = [];
        for (const f of folders) {
            const assessment = assessFolderDiversification(store, f.folderId, ownerId);
            if (assessment.distinctProviderFamilies.includes(shard.providerFamily))
                continue;
            const recommendationId = `rec-${this.nextSeq}`;
            this.nextSeq += 1;
            const reason = assessment.totalHeads === 0
                ? `Folder has no configured Heads; ${shard.providerFamily} can provide an initial Main Head`
                : assessment.distinctProviderFamilies.length < 2
                    ? `Folder lacks provider diversification; adding a Head on ${shard.providerFamily} adds independent provider resilience`
                    : `New provider family ${shard.providerFamily} can add additional independent Head redundancy`;
            const rec = {
                recommendationId,
                folderId: f.folderId,
                ownerId,
                recommendedShardId: shard.shardId,
                providerFamily: shard.providerFamily,
                reason,
                status: 'pending',
                createdMs: nowMs,
                resolvedMs: null,
                createdHeadId: null,
                rejectionReason: null,
            };
            this.recommendations.push(rec);
            created.push({ ...rec });
        }
        return created;
    }
    approveRecommendation(store, input) {
        const rec = this.recommendations.find((r) => r.recommendationId === input.recommendationId);
        if (!rec) {
            throw new HydraDomainError('RECOMMENDATION_NOT_FOUND', `Recommendation ${input.recommendationId} not found`);
        }
        if (rec.ownerId !== input.ownerId) {
            throw new HydraDomainError('OWNER_ACCESS_DENIED', 'Owner access denied');
        }
        if (rec.status !== 'pending') {
            throw new HydraDomainError('RECOMMENDATION_ALREADY_RESOLVED', 'Recommendation already resolved');
        }
        const nowMs = input.nowMs ?? Date.now();
        const head = store.addHead({
            folderId: rec.folderId,
            ownerId: input.ownerId,
            headId: input.newHeadId,
            label: input.newHeadLabel,
            shardIds: [rec.recommendedShardId],
            makeMain: false,
            nowMs,
        });
        rec.status = 'approved';
        rec.resolvedMs = nowMs;
        rec.createdHeadId = input.newHeadId;
        return head;
    }
    rejectRecommendation(recommendationId, ownerId, reason, nowMs = Date.now()) {
        const rec = this.recommendations.find((r) => r.recommendationId === recommendationId);
        if (!rec) {
            throw new HydraDomainError('RECOMMENDATION_NOT_FOUND', `Recommendation ${recommendationId} not found`);
        }
        if (rec.ownerId !== ownerId) {
            throw new HydraDomainError('OWNER_ACCESS_DENIED', 'Owner access denied');
        }
        if (rec.status !== 'pending') {
            throw new HydraDomainError('RECOMMENDATION_ALREADY_RESOLVED', 'Recommendation already resolved');
        }
        rec.status = 'rejected';
        rec.resolvedMs = nowMs;
        rec.rejectionReason = reason;
    }
}

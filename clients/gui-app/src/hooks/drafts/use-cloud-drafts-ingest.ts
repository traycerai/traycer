import {
  installPoolWholeDraft,
  whenWholeDraftMatchesSave,
  reconcilePoolWholeDrafts,
} from "@/lib/drafts/save-unsent-whole-draft";
import {
  desktopLandingSends,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { HostRpcRegistry } from "@/lib/host";
import type { DraftComposerHeadV11 } from "@traycer/protocol/persistence/draft/schemas";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  readCloudDraft,
  type CloudDraftReadOutcome,
} from "@/lib/drafts/cloud-draft-reader";
import { appLogger, describeLogError } from "@/lib/logger";
import { draftDocumentFromCloudHead } from "@/lib/drafts/cloud-draft-apply";
import {
  abandonCloudDraftHeadRead,
  beginCloudDraftHeadRead,
  captureDraftMirrorApplyLifetime,
  cloudDraftHeadKey,
  cloudDraftHeadReading,
  cloudDraftHeadSettled,
  cloudDraftListingSuperseded,
  flushAbsentOwnCloudDrafts,
  hasDraftMirrorSession,
  ingestCloudDraftSummary,
  noteCloudDraftHeadHost,
  readDesktopDraftMirrorAccountLifetime,
  releaseCloudDraftHeadRead,
  reopenCloudDraftHead,
  reserveCloudDraftIngestFence,
  reserveCloudDraftSweepFence,
  settleCloudDraftHead,
  settleCloudDraftHeadWithoutApply,
  subscribeCloudDraftHeadAbandoned,
  subscribeDraftMirrorSessions,
  sweepAbsentCloudDraftMirrors,
} from "@/lib/drafts/draft-mirror-coordinator";
import { cloudDraftIdentityKey } from "@/lib/drafts/cloud-draft-identity";
import {
  claimCloudDraftTurn,
  waitCloudDraftTurn,
} from "@/lib/drafts/cloud-draft-read-admission";
import { useCloudDraftsDirectory } from "./use-cloud-drafts-directory";
import {
  MAX_CLOUD_DRAFT_HEAD_READS,
  queueCloudDraftHeadRead,
} from "./cloud-draft-head-reads";

/**
 * Whether a mount may skip a listed row: it has no head yet (nothing to
 * resolve; a first publish arrives as a new `headSha256`), or the coordinator
 * has it in hand - another mount is reading it now, or a mount of this
 * renderer settled it and the settlement still stands (its mirror is still in
 * the landing store, or it settled without one and the row has not been
 * republished since). The coordinator is the ONLY memory consulted: this hook
 * mounts on the landing page and in every tab, and a per-mount set once kept
 * beside it is what made each mount a full fan-out through the host, N-fold
 * when N tabs restored at once. Kept as a second vote it was also wrong
 * whenever the coordinator forgot a head on purpose: a republication of the
 * same digest, or a mirror removed by any road but the absence sweep (a
 * delete, a stash retirement, another owner's row installed over its id). The
 * mount that had read the head held the key, so the one mount that would
 * have restored the mirror skipped it until it remounted. Every reason the
 * coordinator forgets a head is a reason to read it again, and the
 * coordinator's record covers every reason to skip (a read in flight, a
 * settled mirror still present, a refusal or install that settled without
 * one), so a mount keeps no vote of its own. Ownership never moves, so a row
 * whose owner differs from the listing is a different row under the same id,
 * and a different coordinator key.
 */
function guardMaySkip(summary: CloudChatSummary): boolean {
  return summary.headSha256 === null || cloudDraftHeadSettled(summary);
}

/** Attempts per head, including the first. Bounded, with exponential spacing. */
const MAX_HEAD_READ_ATTEMPTS = 3;
const HEAD_READ_RETRY_BASE_MS = 2_000;

/**
 * Computer sessions receive their own rows through `drafts.subscribe`.
 * The pool has no subscription, so its reader must ingest its own heads.
 */
export function useCloudDraftsIngest(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): void {
  const directory = useCloudDraftsDirectory(client, hostId);
  const accountLifetime = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    readDesktopDraftMirrorAccountLifetime,
    () => null,
  );
  const landingRetirementsReady = useLandingSendStamps(
    ({ view }) => !desktopLandingSends() || view !== null,
  );
  // Destructured so the effect depends on the (stable) reader, not on the
  // directory object a method call would otherwise bind.
  const { snapshotIngestSeq } = directory;
  // Own rows already nudged (`flushAbsentOwnCloudDrafts`) for a directory
  // snapshot, keyed by that snapshot's fence: once per snapshot, not on
  // every effect run that re-reads the same settled directory. The only
  // memory this hook keeps across runs: which heads to skip is the
  // coordinator's to remember (`guardMaySkip`).
  const nudged = useRef<{ fenceSeq: number; ids: Set<string> }>({
    fenceSeq: -1,
    ids: new Set(),
  });
  useEffect(() => {
    nudged.current = { fenceSeq: -1, ids: new Set() };
  }, [directory.scopeId]);
  useEffect(() => {
    if (
      !directory.visible ||
      client === null ||
      hostId === null ||
      accountLifetime !== readDesktopDraftMirrorAccountLifetime()
    )
      return;
    // The reads below are detached, so a host or scope change while one is in
    // flight would otherwise let it hand a stale record to the global draft
    // stores. The same lifetime guards both the read and the eventual install.
    const scope = new AbortController();
    const isDesktopProjection = accountLifetime !== null;
    const port = createHostCloudChatReadPort(
      client,
      () => authorizesCloudCapability(useAuthStore.getState().status),
      isDesktopProjection ? scope.signal : undefined,
    );
    const accountIsCurrent = captureDraftMirrorApplyLifetime();
    const readIsCurrent = () =>
      !scope.signal.aborted && (accountLifetime === null || accountIsCurrent());
    const readMaySettle = () => accountLifetime === null || readIsCurrent();
    // Two teardown obligations, and both exist because a head is claimed in
    // the coordinator BEFORE the work that settles it finishes:
    //   - a pending retry is waiting on a timer, and
    //   - an in-flight read has not settled yet.
    // In both cases the coordinator's process-wide "reading" record is what
    // keeps every mount off the head - this one's next run included - and
    // settling only when the read decides is too late: the next setup has
    // already walked the list by then. So teardown clears the timers AND
    // abandons every head still unsettled (`unsettledKeys`), which wakes the
    // mounts that skipped it, and the chains themselves return without
    // touching the coordinator once aborted.
    const pendingTimers = new Set<TimerHandle>();
    const unsettledKeys = new Map<string, CloudChatSummary>();
    // Heads whose read this run gave up on. Giving up abandons the claim so
    // a mount on another host reads the head through its own pipe; this set
    // keeps an EXHAUSTION wake from restarting the read that just failed,
    // here, until the next directory delivery re-runs this effect: this
    // run's own, and a sibling's that ran out of attempts on the same
    // publication after taking it over, or two failing mounts would trade
    // the head at the ladder's pace for as long as the refusals last. A
    // RELEASE wake for the same publication is taken: the sibling that took
    // the head over was torn down with it undecided, and nothing says the
    // read would fail now. Keyed by head AND publication, and looked up by
    // THIS run's listing of the head, not the abandoning mount's: a later
    // republication of the same digest is a different publication, which
    // this run lists only once a delivery has re-run it with a fresh set,
    // and a sibling listing the republication while this run still lists
    // the earlier one must not trade the head with it.
    const exhaustedKeys = new Set<string>();
    const exhaustedKeyOf = (summary: CloudChatSummary): string =>
      `${cloudDraftHeadKey(summary)}@${summary.publishedAt ?? "unpublished"}`;
    const heads = directory.chats.filter(
      (chat) =>
        chat.ownerHostId === POOL_HOST_ID ||
        (chat.ownerHostId !== hostId &&
          (hostId !== POOL_HOST_ID ||
            !hasDraftMirrorSession(chat.ownerHostId))),
    );
    const bulkIngest = heads.length > MAX_CLOUD_DRAFT_HEAD_READS;
    // A replica whose row the directory no longer lists was deleted on its
    // owner; drop the mirror so it leaves the list here too. Only against a
    // fetched directory - an empty pending one lists nothing. The absence
    // set is EVERY listed row, not the foreign ones: a row this host owns
    // (forked here, or listed ahead of this window's hydration) is listed
    // under this host's ownership and is not absent.
    // Every listed head is reserved BEFORE the sweep, whether this run reads
    // it or not, and whichever host owns it. A draft the directory lists
    // under an owner other than the one a clean local replica names must be
    // re-read, not dropped by the owner-aware absence check below and
    // re-created by the ingest, reconciling away an open tab in between. And
    // a positive listing has to ORDER against older snapshots: with two
    // host-scoped directories, a later-dispatched response that lists a row
    // can run before an earlier-dispatched one that omits it, and the older
    // sweep must find the row reserved past its own fence. That holds for a
    // row this mount's host owns too: the other host's directory lists it as
    // foreign, and its older absence sweep judges the row's mirror by the
    // same fence, so a positive listing here that left no fence would let
    // that sweep drop a published row whose owning session had since
    // unmounted. Before the coordinator held the record, a mount's first
    // walk reserved every head because it read every head; this keeps that
    // ordering for the heads it now skips, at the cost of one map write per
    // listed row per walk. The SWEEP fence, not the ingest fence: the ingest
    // fence is also the apply's supersession check, and a walk that merely
    // lists a row must not abandon the apply another mount has in flight
    // for it. A head this run reads reserves the ingest fence itself,
    // before its read.
    // Stamped at this directory's dispatch position, not at the walk: a walk
    // of a cached snapshot can run after a newer request left, and a stamp
    // taken now would outrank that response's absence.
    const listedAtSeq = snapshotIngestSeq();
    for (const summary of directory.chats) {
      if (summary.headSha256 === null) continue;
      reserveCloudDraftSweepFence(
        summary.identity.chatId,
        summary.ownerHostId,
        listedAtSeq,
      );
    }
    if (directory.settled && landingRetirementsReady) {
      // Every listed row, keyed by id with the owners it is listed under:
      // cloud ids are host-minted, so absence is judged per (id, owner).
      const listed = new Map<string, Set<string>>();
      for (const chat of directory.chats) {
        const owners = listed.get(chat.identity.chatId) ?? new Set<string>();
        owners.add(chat.ownerHostId);
        listed.set(chat.identity.chatId, owners);
      }
      const fenceSeq = snapshotIngestSeq();
      // A dropped mirror ends its coordinator record there, so a later
      // listing of the same head is read again; no memory here to release.
      sweepAbsentCloudDraftMirrors(hostId, listed, fenceSeq);
      reconcilePoolWholeDrafts(listed, fenceSeq);
      // An own row the directory no longer lists is the owner host's to
      // settle (delete if unchanged, re-mint if edited): nudge its mounted
      // session with a flush so it probes the cloud, once per snapshot.
      if (nudged.current.fenceSeq !== fenceSeq) {
        nudged.current = { fenceSeq, ids: new Set() };
      }
      const alreadyNudged = nudged.current.ids;
      for (const id of flushAbsentOwnCloudDrafts(
        listed,
        fenceSeq,
        alreadyNudged,
      )) {
        alreadyNudged.add(id);
      }
    }
    const startRead = (summary: CloudChatSummary): void => {
      // The owner-led identity key plus the head, the coordinator's own key
      // for the claim below: what teardown abandons if the read is still
      // undecided then.
      const key = cloudDraftHeadKey(summary);
      unsettledKeys.set(key, summary);
      // Claimed process-wide BEFORE the read: a second mount walking the same
      // directory in the same tick (N tabs restored into one Task) skips the
      // head instead of reading it too. The coordinator settles or releases
      // the claim when the read decides; the two exhausted-attempt exits and
      // teardown below abandon it themselves (waking the mounts that skipped
      // the head), an ambiguous identity releases it, and a retry that finds
      // the claim displaced by a newer head stops without releasing, because
      // the claim is not its own any more.
      beginCloudDraftHeadRead(summary);
      // A host of the row from the moment it reads, whatever the read
      // decides: a read that settles without an install (unpublished,
      // corrupt, needs a newer app) or gives the head back still leaves this
      // host's directory cached at the head, and a later head of the row
      // that settles with images on another host must register this host as
      // a source for them, as it does a host that merely listed the row.
      noteCloudDraftHeadHost(summary, hostId);
      const settle = (): void => {
        unsettledKeys.delete(key);
      };
      const failureLabel = {
        read: "[cloud-drafts] head read failed",
        apply: "[cloud-drafts] head apply failed",
      } as const;
      // Teardown owns the claim once the scope is gone. While this mount is
      // still current, a drop has to release the claim taken before the
      // queue: a newer head already replaced the record (the digest does not
      // match, so this is a no-op), and a drop of this head would otherwise
      // leave the row "reading" with nobody to finish it.
      const dropCancelledClaim = (): void => {
        if (!readIsCurrent()) return;
        settle();
        abandonCloudDraftHeadRead(summary, "released");
      };
      const enqueue = (attempt: number): void => {
        if (!isDesktopProjection) {
          void attemptRead(attempt, undefined);
          return;
        }
        queueCloudDraftHeadRead(
          {
            identity: summary.identity,
            ownerHostId: summary.ownerHostId,
            signal: scope.signal,
            run: (isFocused) => attemptRead(attempt, isFocused),
          },
          bulkIngest && attempt === 0,
        );
      };
      // The store is the only projection this row has on this device, so a
      // failed read or apply is retried on the same bounded schedule; nothing
      // else would re-run this effect. Out of attempts, give the claim back
      // so a later run asks again. Abandoned, not merely released: a mount
      // bound to another host reads it through its own pipe now. This
      // mount's own wake is ignored (`exhaustedKeys`).
      const failAttempt = (
        attempt: number,
        error: unknown,
        phase: keyof typeof failureLabel,
      ): void => {
        if (!readIsCurrent()) return;
        const nextAttempt = attempt + 1;
        if (nextAttempt >= MAX_HEAD_READ_ATTEMPTS) {
          settle();
          exhaustedKeys.add(exhaustedKeyOf(summary));
          abandonCloudDraftHeadRead(summary, "exhausted");
          appLogger.warn(failureLabel[phase], {
            attempts: nextAttempt,
            error: describeLogError(error),
          });
          return;
        }
        const timer = setTimeout(
          () => {
            pendingTimers.delete(timer);
            enqueue(nextAttempt);
          },
          HEAD_READ_RETRY_BASE_MS * 2 ** attempt,
        );
        pendingTimers.add(timer);
      };
      const finishWholeRead = async (
        head: DraftComposerHeadV11,
        owner: string | null,
        attempt: number,
      ): Promise<void> => {
        if (
          owner === null ||
          owner !== currentDraftBlobOwnerId() ||
          !accountIsCurrent()
        ) {
          dropCancelledClaim();
          return;
        }
        try {
          const install = await installPoolWholeDraft({
            poolClient:
              hostId === POOL_HOST_ID
                ? client
                : resolvePoolTierHostClient(client),
            draftId: summary.identity.chatId,
            head,
            answeredStamp: null,
            owner,
            signal: scope.signal,
            stillCurrent: () =>
              readIsCurrent() &&
              accountIsCurrent() &&
              !cloudDraftListingSuperseded(summary),
          });
          if (!readIsCurrent()) return;
          // A race is not an answer about this head: the claim is released
          // and the next delivery of the listing reads it again. A head held
          // by unsaved local changes is read again once they are undone or
          // saved.
          if (install === "installed") {
            settleCloudDraftHead(summary, {
              mirrorId: summary.identity.chatId,
              imageHashes: head.portable.blobHashes,
            });
          } else if (install === "refused") {
            settleCloudDraftHeadWithoutApply(summary, true);
          } else if (install === "held") {
            settleCloudDraftHeadWithoutApply(summary, false);
            whenWholeDraftMatchesSave(summary.identity.chatId, () =>
              reopenCloudDraftHead(summary),
            );
          } else {
            releaseCloudDraftHeadRead(summary);
          }
          settle();
        } catch (error: unknown) {
          failAttempt(attempt, error, "apply");
        }
      };
      const finishAdmittedRead = async (
        outcome: CloudDraftReadOutcome,
        attempt: number,
        readAdmission:
          | { readonly readOwner: string | null }
          | { readonly readIsCurrent: () => boolean },
      ): Promise<void> => {
        if (!readIsCurrent()) return;
        if (
          outcome.kind === "whole" &&
          summary.ownerHostId === POOL_HOST_ID &&
          summary.isOwnedByViewer
        ) {
          const owner =
            "readOwner" in readAdmission
              ? readAdmission.readOwner
              : currentDraftBlobOwnerId();
          await finishWholeRead(outcome.record, owner, attempt);
          return;
        }
        // A SETTLED refusal - unpublished, corrupt, needs-newer-app - is
        // settled in the coordinator rather than retried: it is terminal for
        // THIS head, and a head that later publishes arrives under a new
        // `headSha256`, so it lands in this loop under a new key. Without the
        // record every later mount would resolve the same head again for the
        // same answer - for an app older than the heads it is shown, the
        // whole fan-out over again. One kind is NOT about the head: an
        // ambiguous identity is the server's precedence among rows for the
        // viewer, which can change under the same sha, so that claim is
        // released and every mount asks again at its next directory
        // delivery, this one included. Released, not abandoned: a mount
        // woken now would ask the same precedence
        // milliseconds later and spend its one ask on the same answer, and
        // the change that resolves the precedence - a row of the viewer's
        // published, retracted or re-owned - is itself a directory change,
        // so the delivery that carries it is the right time to ask.
        // Only a whole head can belong to the pool. An ordinary document
        // under that owner must never enter a computer's replica path.
        if (outcome.kind !== "ok" || summary.ownerHostId === POOL_HOST_ID) {
          if (outcome.kind === "ambiguous-identity") {
            releaseCloudDraftHeadRead(summary);
          } else {
            settleCloudDraftHeadWithoutApply(
              summary,
              outcome.kind !== "unpublished",
            );
          }
          settle();
          return;
        }
        const document = draftDocumentFromCloudHead(summary, outcome.record);
        // The key stays unsettled through the apply, so a teardown that
        // interrupts it still abandons the claim. Called from the read's own
        // continuation, so this starts before that continuation yields.
        try {
          await ingestCloudDraftSummary({
            hostId,
            ...(hostId === POOL_HOST_ID ? { poolClient: client } : {}),
            summary,
            document,
            ...readAdmission,
          });
          if (readMaySettle()) settle();
        } catch (error: unknown) {
          failAttempt(attempt, error, "apply");
        }
      };
      const attemptRead = async (
        attempt: number,
        isFocused: (() => boolean) | undefined,
      ): Promise<void> => {
        if (!readIsCurrent()) return;
        if (
          !accountIsCurrent() ||
          (isDesktopProjection && cloudDraftListingSuperseded(summary))
        ) {
          dropCancelledClaim();
          return;
        }
        // A queued desktop read or retry can outlive its claim.
        // The guard distinguishes two cases for the
        // head now. A newer head's read displaced it and is applying: the
        // retry must not advance the ingest fence below, because that fence
        // is also the apply's supersession check, and advancing it would
        // abandon the newer head's apply and then install this older one
        // over it; the guard answers settled (the listing is older than the
        // record) and the retry stops. Or the claim was dropped under this
        // mount - a torn-down mount's apply, superseded by this very claim's
        // fence reservation, released the row by digest - and nothing holds
        // the head: the guard answers not settled, and the retry claims it
        // again rather than leaving the head to nobody.
        if (
          (isDesktopProjection || attempt > 0) &&
          !cloudDraftHeadReading(summary)
        ) {
          if (cloudDraftHeadSettled(summary)) {
            settle();
            return;
          }
          beginCloudDraftHeadRead(summary);
        }
        // Reserved BEFORE the head read: another mount's older directory
        // snapshot settling during the read must not sweep the mirror this
        // head is about to refresh (and clear its active surface with it).
        reserveCloudDraftIngestFence(summary.identity.chatId);
        const readAdmission =
          accountLifetime === null
            ? { readOwner: currentDraftBlobOwnerId() }
            : { readIsCurrent };
        const turnInput = {
          chatId: summary.identity.chatId,
          identityKey: cloudDraftIdentityKey(summary),
          headSha256: summary.headSha256,
          isFocused,
          isCurrent: () =>
            !scope.signal.aborted &&
            accountIsCurrent() &&
            !cloudDraftListingSuperseded(summary),
        };
        // A free slot is taken here, so the read below starts on this turn.
        const turn =
          claimCloudDraftTurn(turnInput) ??
          (await waitCloudDraftTurn(turnInput));
        if (turn.status === "cancelled") {
          dropCancelledClaim();
          return;
        }
        // A queued grant can become stale before this continuation runs.
        if (!turnInput.isCurrent()) {
          turn.release();
          dropCancelledClaim();
          return;
        }
        let outcome: CloudDraftReadOutcome;
        try {
          // Awaited directly so the result is applied on the read's own
          // turn. A wrapper promise lets a remount abandon the claim first.
          outcome = await readCloudDraft({
            identity: summary.identity,
            port,
            sha256Hex: webCryptoSha256Hex,
          });
        } catch (error: unknown) {
          turn.release();
          failAttempt(attempt, error, "read");
          return;
        }
        // Applying a draft can acquire another shared turn for its images.
        turn.release();
        await finishAdmittedRead(outcome, attempt, readAdmission);
      };
      enqueue(0);
    };
    for (const summary of heads) {
      if (guardMaySkip(summary)) {
        // Skipped, but this host still registers as a source for the head's
        // images (once per host; a no-op for a head without any, or one this
        // host already ingested), and is remembered on the row so a stash
        // entry's conversion can ask it for the bytes the reading host
        // misses.
        noteCloudDraftHeadHost(summary, hostId);
        continue;
      }
      startRead(summary);
    }
    // A head this run skipped because another mount was reading it is picked
    // up here if that mount is torn down before its read decides, or gives
    // the read up: the abandon releases the claim and names the head, and
    // this mount reads it now instead of at its next directory delivery.
    // Only a head this run's directory lists, never an exhaustion of a
    // publication this run gave up on itself (`exhaustedKeys`), and only
    // when nothing has it (the guard is asked again: a third mount may have
    // claimed it first).
    const unsubscribeAbandoned = subscribeCloudDraftHeadAbandoned(
      (abandoned, cause) => {
        // A phone account change leaves this effect mounted: `accountLifetime`
        // stays null, so `readIsCurrent` stays true, and the queue drop
        // abandons the claim so the row is not stuck "reading". This wake is
        // for a mount that skipped a head another mount gave up. It is not
        // a way back onto a head the ended account had queued.
        if (!readIsCurrent() || !accountIsCurrent()) return;
        const abandonedKey = cloudDraftHeadKey(abandoned);
        // What THIS run lists under the head's key, which is what it would
        // read, and whose publication is what it may have exhausted.
        const listed = heads.find(
          (summary) => cloudDraftHeadKey(summary) === abandonedKey,
        );
        if (listed === undefined) return;
        // A head this run is already reading has its reader. The claim it
        // holds can be dropped under it (a torn-down continuation's release,
        // then a sibling's teardown abandoning the record that replaced it),
        // and the guard below would then find nothing and start a second
        // chain for the same head in this run - two reads from one mount,
        // and one `unsettledKeys` entry covering both, so the first to settle
        // would strip the other's teardown obligation. The chain in flight
        // re-claims on its own retry if the record is gone by then.
        if (unsettledKeys.has(abandonedKey)) return;
        const ignored = (): boolean =>
          cause === "exhausted" && exhaustedKeys.has(exhaustedKeyOf(listed));
        if (ignored()) return;
        // Deferred past the commit that abandoned the head. When a directory
        // delivery re-runs EVERY mount at once (a refetch moves the fence
        // sequence this effect depends on), React runs every cleanup before
        // any setup: the first mount's teardown abandons its reads in flight
        // while the others' old runs are still subscribed, and a wake taken
        // synchronously there would start the reads in a run about to be
        // torn down, which abandons them to the next, and so on down the
        // mounts - every read sent once per mount, the fan-out this guard
        // exists to remove. After the commit the old runs are torn down and
        // return here; the new runs find the heads unclaimed on their own
        // walk and read each once. A mount torn down alone (a tab closed)
        // still wakes the survivors, one microtask later.
        queueMicrotask(() => {
          if (
            !readIsCurrent() ||
            !accountIsCurrent() ||
            ignored() ||
            guardMaySkip(listed)
          )
            return;
          startRead(listed);
        });
      },
    );
    return () => {
      unsubscribeAbandoned();
      scope.abort();
      for (const timer of pendingTimers) clearTimeout(timer);
      pendingTimers.clear();
      // Abandoned, not merely released: a surviving mount that skipped one of
      // these heads is woken to read it.
      for (const pendingSummary of unsettledKeys.values()) {
        abandonCloudDraftHeadRead(pendingSummary, "released");
      }
      unsettledKeys.clear();
    };
  }, [
    accountLifetime,
    client,
    directory.chats,
    directory.settled,
    directory.visible,
    hostId,
    landingRetirementsReady,
    snapshotIngestSeq,
  ]);
}

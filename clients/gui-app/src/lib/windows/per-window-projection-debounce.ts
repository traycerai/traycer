import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";

export interface DesktopPerWindowProjectionBridge {
  /** Resolves once main has this patch on disk; rejects when it does not. */
  update(patch: DesktopPerWindowStatePatch): Promise<void>;
  /** Resolves once everything this window projected is on disk. */
  flush(): Promise<void>;
  /** A direct new task needs its own projection as soon as possible. */
  flushForSend?(): Promise<void>;
  dispose(): void;
}

interface DesktopPerWindowProjectionTarget {
  /** Optional on older shells. The original update still supplies the receipt. */
  requestWrite?(mode: "send" | "settle"): Promise<void>;
  /** Main's acknowledgement; anything falsy means main applied nothing. */
  update(patch: DesktopPerWindowStatePatch): Promise<unknown>;
}

let activeProjectionBridge: DesktopPerWindowProjectionBridge | null = null;
/** Whether a bridge owes anything the accepted Clear cannot supersede. */
const blocksClearByBridge = new WeakMap<
  DesktopPerWindowProjectionBridge,
  () => boolean
>();

/** One projected value: a whole key, or one tab's canvas. */
type ProjectedValue =
  | { readonly key: ScalarPatchKey; readonly value: unknown }
  | {
      readonly key: DraftEditKey;
      readonly patch: DesktopPerWindowStatePatch;
    }
  | {
      readonly key: "canvasByTabId";
      readonly tabId: string;
      readonly value: unknown;
    };

/**
 * Projects a window's state to main. Patches made in one task are sent
 * together as soon as the task ends, so nothing the window shows waits in the
 * renderer. A value main did not apply stays owed and the next `flush` sends
 * it again, latest values only. A send main applied but could not write is
 * never resent, since main may have changed that value since: `flush` asks
 * main to write again instead. Recovery confirmations are idempotent and
 * release attachment custody, so a failed response keeps them owed.
 */
export function createDesktopPerWindowProjectionBridge(
  target: DesktopPerWindowProjectionTarget,
): DesktopPerWindowProjectionBridge & {
  setLandingAdmission(id: number | null): void;
} {
  let pendingPatch: DesktopPerWindowStatePatch | null = null;
  let pendingSend: PromiseWithResolvers<void> | null = null;
  let disposed = false;
  let sendCount = 0;
  let lastSaved = 0;
  let ordinaryDrains = 0;
  let expeditedThrough = 0;
  let unapplied = false;
  let landingAdmission: number | null = null;
  let accountScoped = false;
  let refusalVersion = 0;
  let unresolvedRefusal: number | null = null;
  /**
   * The latest value of each projected key that main has not applied, and the
   * send that carried it.
   */
  const owed = new Map<
    string,
    {
      value: ProjectedValue;
      send: number;
      admission: number | null;
      landing: boolean;
    }
  >();
  /**
   * The last send main applied but could not write. Main keeps the applied
   * value and writes its whole state, so any acknowledged send after it
   * covers it; resending the value could undo what main changed since.
   */
  let unwrittenSend: number | null = null;
  const inFlight = new Set<Promise<void>>();

  // Another drain can take an unapplied value out of owed to retry it.
  // Drains that were waiting on the same projection need that result too.
  const waitingDrains = new Set<{
    admission: number | null;
    retries: Promise<void>[];
  }>();

  const send = (patch: DesktopPerWindowStatePatch): Promise<void> => {
    sendCount += 1;
    const sent = sendCount;
    for (const value of projectedValues(patch)) {
      owed.set(projectedId(value, sent), {
        value,
        send: sent,
        admission: patch.landingAdmissionId ?? null,
        landing: isLandingValue(value),
      });
    }
    const settle = (): void => {
      for (const [id, entry] of owed) {
        if (entry.send === sent) owed.delete(id);
      }
    };
    const retainConfirmation = (error: unknown): never => {
      // Ordinary changes may already be applied in main. Replaying them
      // could undo a later change, but a confirmation can safely be sent
      // again even if the failure happened before main received it.
      settle();
      if (
        confirmations !== undefined &&
        confirmations.length > 0 &&
        (patch.landingAdmissionId ?? null) === landingAdmission
      ) {
        const value = {
          key: "landingDraftEdits",
          patch: { landingDraftEdits: confirmations },
        } as const;
        owed.set(projectedId(value, sent), {
          value,
          send: sent,
          admission: patch.landingAdmissionId ?? null,
          landing: true,
        });
      }
      unwrittenSend = Math.max(unwrittenSend ?? 0, sent);
      throw error;
    };
    const confirmations = patch.landingDraftEdits?.filter(
      ({ kind }) => kind === "confirm-recovery",
    );
    const attempt = target.update(patch).then((acknowledgement) => {
      if (!acknowledgement) {
        unapplied = true;
        throw new Error("main did not apply the projection");
      }
      // Even a landing refusal acknowledges the neutral part of the patch.
      // The admission and refusal checks below still reject the current draft.
      lastSaved = Math.max(lastSaved, sent);
      if (
        typeof acknowledgement === "object" &&
        "landingRejected" in acknowledgement &&
        acknowledgement.landingRejected === true
      ) {
        settle();
        if ((patch.landingAdmissionId ?? null) === landingAdmission) {
          refusalVersion += 1;
          unresolvedRefusal = sent;
        }
        throw new Error("main refused the landing projection");
      }
      settle();
      if (owed.size === 0) unapplied = false;
      if (
        (patch.landingAdmissionId ?? null) === landingAdmission &&
        unresolvedRefusal !== null &&
        sent > unresolvedRefusal
      )
        unresolvedRefusal = null;
      if (unwrittenSend !== null && unwrittenSend < sent) {
        unwrittenSend = null;
      }
    }, retainConfirmation);
    const finished = attempt.catch(() => undefined);
    inFlight.add(finished);
    void finished.then(() => inFlight.delete(finished));
    return attempt;
  };

  const sendPending = (): void => {
    const patch = pendingPatch;
    const waiter = pendingSend;
    pendingPatch = null;
    pendingSend = null;
    if (patch === null || waiter === null) return;
    send(patch).then(waiter.resolve, waiter.reject);
  };

  // A send settled during the flush's awaits can record a refusal.
  const refusalWithoutNewPatch = (): boolean =>
    unresolvedRefusal !== null &&
    sendCount <= unresolvedRefusal &&
    pendingPatch === null;

  type Drain = "send" | "batch";
  // Join replaceable values and writes a concurrent Send already drains.
  // Otherwise keep ordered draft and lineage retries at the first boundary,
  // before a new edit or an undo under a different ID can overtake them.
  const canJoinLater = (through: number): boolean => {
    // A newer value can replace the missing key in owed. Preserve the
    // original retry point until main has applied the outstanding edits.
    if (unapplied) return false;
    for (const entry of owed.values()) {
      if (entry.send <= through) return false;
      if ("patch" in entry.value && entry.send > expeditedThrough) return false;
    }
    return true;
  };

  const retryOwed = (
    through: number,
    admission: number | null,
  ): Promise<void> | null => {
    if (owed.size === 0 && unwrittenSend === null) return null;
    const entries = [...owed.entries()].filter(
      ([, entry]) =>
        entry.send <= through &&
        (!entry.landing || entry.admission === admission),
    );
    // Newer in-flight edits alone cannot hide a failed save.
    if (entries.length === 0 && unwrittenSend === null) return null;
    for (const [key] of entries) owed.delete(key);
    const saved = send(
      entries.length === 0
        ? {}
        : {
            ...patchOf(entries.map(([, entry]) => entry.value)),
            ...(admission === null ? {} : { landingAdmissionId: admission }),
          },
    );
    for (const drain of waitingDrains) {
      if (drain.admission === admission) drain.retries.push(saved);
    }
    return saved;
  };

  const requestPendingWrite = (reason: Drain): void => {
    if (
      reason !== "send" ||
      ordinaryDrains > 0 ||
      inFlight.size === 0 ||
      !target.requestWrite
    )
      return;
    // A lost scheduling hint leaves the original receipt intact.
    expeditedThrough = sendCount;
    void target.requestWrite("send").catch(() => undefined);
  };

  const settleAfterSend = async (): Promise<void> => {
    try {
      await target.requestWrite?.("settle");
      expeditedThrough = 0;
    } catch {
      // A failed settlement leaves the next proof responsible for checking.
    }
  };

  const needsSettlement = (reason: Drain): boolean =>
    reason === "batch" && expeditedThrough > 0 && lastSaved <= expeditedThrough;

  const checkAdmission = (
    admission: number | null,
    observedRefusal: number,
    refused: boolean,
  ): void => {
    if (
      admission !== landingAdmission ||
      observedRefusal !== refusalVersion ||
      refused ||
      unresolvedRefusal !== null
    )
      throw new Error("landing projection admission changed or was refused");
  };

  const flush = async (reason: Drain): Promise<void> => {
    // Moves and staged removals need a settled file across windows. Only a
    // direct Send can proceed on this window's durable update alone.
    const admission = landingAdmission;
    const observedRefusal = refusalVersion;
    const refusedBeforeFlush = refusalWithoutNewPatch();
    sendPending();
    // Switching accounts drops the old draft debt, but keeps neutral values.
    let required = 0;
    for (const entry of owed.values())
      required = Math.max(required, entry.send);
    let through = sendCount;
    // Until a later ordinary save covers this projection, a move can
    // still be inside the batch that Send would otherwise have waited for.
    const joinsSend = needsSettlement(reason);
    requestPendingWrite(reason);
    const retries: Promise<void>[] = [];
    const drain = { admission, retries };
    waitingDrains.add(drain);
    try {
      // Keep the retry in this continuation. Yielding after selecting
      // the owed values lets a newer edit reach main before its predecessor.
      await Promise.all(inFlight);
      if (sendCount !== through && retries.length === 0) {
        const join = canJoinLater(through);
        through = sendCount;
        if (join) await Promise.all(inFlight);
      }
    } finally {
      waitingDrains.delete(drain);
    }
    checkAdmission(admission, observedRefusal, refusedBeforeFlush);
    const retry = retryOwed(through, admission);
    if (retry !== null) retries.push(retry);
    if (retries.length > 0) await Promise.all(retries);
    if (lastSaved < required)
      throw new Error("main did not save the projection");
    // Settle only after deciding this window's retries. An edit made
    // during settlement has its own receipt. Another window's failure
    // cannot reject ours. Moves still verify the exact file in main.
    if (joinsSend) await settleAfterSend();
    checkAdmission(admission, observedRefusal, false);
  };

  const bridge: DesktopPerWindowProjectionBridge & {
    setLandingAdmission(id: number | null): void;
  } = {
    setLandingAdmission: (id) => {
      if (accountScoped && id === landingAdmission) return;
      sendPending();
      accountScoped = true;
      landingAdmission = id;
      for (const [key, entry] of owed)
        if (entry.landing && entry.admission !== id) owed.delete(key);
      unresolvedRefusal = null;
    },
    update: (patch) => {
      if (disposed) return Promise.resolve();
      if (
        accountScoped &&
        landingAdmission === null &&
        ("landingDrafts" in patch ||
          "landingDraftEdits" in patch ||
          "landingLineageEdits" in patch ||
          "activeLandingDraftId" in patch)
      ) {
        const {
          landingDrafts: _rows,
          landingDraftEdits: _edits,
          landingLineageEdits: _lineage,
          activeLandingDraftId: _active,
          ...neutral
        } = patch;
        if (Object.keys(neutral).length > 0)
          void bridge.update(neutral).catch(() => undefined);
        refusalVersion += 1;
        unresolvedRefusal = sendCount;
        const refusal = Promise.reject(
          new Error("The window has no admitted draft account"),
        );
        void refusal.catch(() => undefined);
        return refusal;
      }
      if (landingAdmission !== null)
        patch = { ...patch, landingAdmissionId: landingAdmission };
      pendingPatch =
        pendingPatch === null
          ? patch
          : mergePerWindowPatches(pendingPatch, patch);
      if (pendingSend === null) {
        pendingSend = Promise.withResolvers<void>();
        // The stores project and move on; whoever needs the outcome awaits
        // this promise or `flush`, so an unawaited rejection is not unhandled.
        pendingSend.promise.catch(() => undefined);
        queueMicrotask(sendPending);
      }
      return pendingSend.promise;
    },
    flush: async () => {
      ordinaryDrains += 1;
      try {
        await flush("batch");
      } finally {
        ordinaryDrains -= 1;
      }
    },
    flushForSend: () => flush("send"),
    dispose: () => {
      disposed = true;
    },
  };
  blocksClearByBridge.set(
    bridge,
    () =>
      (pendingPatch !== null &&
        projectedValues(pendingPatch).some(blocksClear)) ||
      [...owed.values()].some(({ value }) => blocksClear(value)),
  );
  return bridge;
}

function isLandingValue(value: ProjectedValue): boolean {
  return (
    value.key === "landingDrafts" ||
    value.key === "activeLandingDraftId" ||
    value.key === "landingDraftEdits" ||
    value.key === "landingLineageEdits"
  );
}

function blocksClear(value: ProjectedValue): boolean {
  return (
    value.key !== "landingDraftEdits" ||
    value.patch.landingDraftEdits?.some(
      ({ kind }) => kind !== "confirm-recovery",
    ) === true
  );
}

function projectedId(value: ProjectedValue, send: number): string {
  switch (value.key) {
    case "canvasByTabId":
      return `canvas:${value.tabId}`;
    case "landingDraftEdits":
    case "landingLineageEdits":
      return `${value.key}:${send}`;
    default:
      return value.key;
  }
}

function projectedValues(
  patch: DesktopPerWindowStatePatch,
): readonly ProjectedValue[] {
  const values: ProjectedValue[] = SCALAR_PATCH_KEYS.flatMap((key) =>
    key in patch ? [{ key, value: patch[key] }] : [],
  );
  for (const [tabId, canvas] of Object.entries(patch.canvasByTabId ?? {})) {
    values.push({ key: "canvasByTabId", tabId, value: canvas });
  }
  for (const key of DRAFT_EDIT_KEYS) {
    if (key in patch) values.push({ key, patch: { [key]: patch[key] } });
  }
  return values;
}

function patchOf(
  values: readonly ProjectedValue[],
): DesktopPerWindowStatePatch {
  const patch: DesktopPerWindowStatePatch = {};
  const canvasByTabId: Record<string, unknown> = {};
  for (const value of values) {
    if (value.key === "canvasByTabId") {
      canvasByTabId[value.tabId] = value.value;
    } else if ("patch" in value) {
      appendDraftEdits(patch, value.patch, value.key);
    } else {
      Object.assign(patch, { [value.key]: value.value });
    }
  }
  if (Object.keys(canvasByTabId).length > 0) {
    Object.assign(patch, { canvasByTabId });
  }
  return patch;
}

export function setActiveDesktopPerWindowProjectionBridge(
  bridge: DesktopPerWindowProjectionBridge | null,
): void {
  activeProjectionBridge = bridge;
}

export function flushActiveDesktopPerWindowProjection(): Promise<void> {
  return activeProjectionBridge?.flush() ?? Promise.resolve();
}

/**
 * Drain ordinary changes before Clear. Recovery confirmations may remain
 * owed because an accepted Clear makes their original revision obsolete.
 */
export async function drainActiveDesktopPerWindowProjection(): Promise<void> {
  const bridge = activeProjectionBridge;
  if (bridge === null) return;
  try {
    await bridge.flush();
  } catch (error) {
    if (blocksClearByBridge.get(bridge)?.() !== false) throw error;
  }
}

const SCALAR_PATCH_KEYS = [
  "epicTabs",
  "activeTabId",
  "landingDrafts",
  "activeLandingDraftId",
] as const satisfies ReadonlyArray<keyof DesktopPerWindowStatePatch>;

type ScalarPatchKey = (typeof SCALAR_PATCH_KEYS)[number];
const DRAFT_EDIT_KEYS = ["landingDraftEdits", "landingLineageEdits"] as const;
type DraftEditKey = (typeof DRAFT_EDIT_KEYS)[number];

function appendDraftEdits(
  merged: DesktopPerWindowStatePatch,
  next: DesktopPerWindowStatePatch,
  key: DraftEditKey,
): void {
  const edits = next[key];
  if (edits !== undefined) {
    Object.assign(merged, { [key]: [...(merged[key] ?? []), ...edits] });
  }
}

function mergeScalarKey<K extends keyof DesktopPerWindowStatePatch>(
  merged: DesktopPerWindowStatePatch,
  current: DesktopPerWindowStatePatch,
  next: DesktopPerWindowStatePatch,
  key: K,
): void {
  if (!(key in current) && !(key in next)) return;
  Object.assign(merged, {
    [key]: key in next ? next[key] : current[key],
  });
}

function mergePerWindowPatches(
  current: DesktopPerWindowStatePatch,
  next: DesktopPerWindowStatePatch,
): DesktopPerWindowStatePatch {
  const merged: DesktopPerWindowStatePatch = {};
  if (next.landingAdmissionId !== undefined)
    Object.assign(merged, { landingAdmissionId: next.landingAdmissionId });
  for (const key of SCALAR_PATCH_KEYS) {
    mergeScalarKey(merged, current, next, key);
  }
  if ("canvasByTabId" in current || "canvasByTabId" in next) {
    Object.assign(merged, {
      canvasByTabId: {
        ...("canvasByTabId" in current ? current.canvasByTabId : {}),
        ...("canvasByTabId" in next ? next.canvasByTabId : {}),
      },
    });
  }
  for (const key of DRAFT_EDIT_KEYS) {
    appendDraftEdits(merged, current, key);
    appendDraftEdits(merged, next, key);
  }
  return merged;
}

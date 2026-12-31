import { noteProjectionWrite } from "@/lib/sandboxes/sandbox-delivery-timing";
import type {
  LandingSiblingSave,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";

export interface DesktopPerWindowProjectionBridge {
  /** Resolves once main has this patch on disk; rejects when it does not. */
  update(patch: DesktopPerWindowStatePatch): Promise<void>;
  saveSibling?(
    patch: DesktopPerWindowStatePatch,
    expected: LandingSiblingSave,
  ): Promise<void>;
  /** Resolves once everything this window projected is on disk. */
  flush(): Promise<void>;
  dispose(): void;
}

interface DesktopPerWindowProjectionTarget {
  /** Main's acknowledgement; anything falsy means main applied nothing. */
  update(patch: DesktopPerWindowStatePatch): Promise<unknown>;
  /** Newer shells distinguish projection receipts from independent layout saves. */
  project?(patch: DesktopPerWindowStatePatch): Promise<unknown>;
  requestWrite?(): Promise<void>;
}

function confirmsSibling(
  acknowledgement: unknown,
  expected: LandingSiblingSave,
): boolean {
  return (
    acknowledgement !== null &&
    typeof acknowledgement === "object" &&
    "landingSiblingSaves" in acknowledgement &&
    Array.isArray(acknowledgement.landingSiblingSaves) &&
    acknowledgement.landingSiblingSaves.some(
      (save: unknown) =>
        typeof save === "object" &&
        save !== null &&
        "draftId" in save &&
        save.draftId === expected.draftId &&
        "successorId" in save &&
        save.successorId === expected.successorId &&
        "editId" in save &&
        save.editId === expected.editId &&
        "sequence" in save &&
        save.sequence === expected.sequence,
    )
  );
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
/** An older shell's acknowledgement carries no write time. */
function mainWriteMs(acknowledgement: unknown): number | null {
  return typeof acknowledgement === "object" &&
    acknowledgement !== null &&
    "writeMs" in acknowledgement &&
    typeof acknowledgement.writeMs === "number"
    ? acknowledgement.writeMs
    : null;
}

export function createDesktopPerWindowProjectionBridge(
  target: DesktopPerWindowProjectionTarget,
): DesktopPerWindowProjectionBridge & {
  setLandingAdmission(id: number | null): void;
} {
  let pendingPatch: DesktopPerWindowStatePatch | null = null;
  let pendingSend: PromiseWithResolvers<void> | null = null;
  let disposed = false;
  let sendCount = 0;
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
    }
  >();
  /**
   * The last send main applied but could not write. Main keeps the applied
   * value and writes its whole state, so any acknowledged send after it
   * covers it; resending the value could undo what main changed since.
   */
  let unwrittenSend: number | null = null;
  const inFlight = new Set<Promise<void>>();

  const send = (
    patch: DesktopPerWindowStatePatch,
    expected: LandingSiblingSave | null,
  ): Promise<void> => {
    sendCount += 1;
    const sent = sendCount;
    for (const value of projectedValues(patch)) {
      owed.set(projectedId(value, sent), {
        value,
        send: sent,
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
        });
      }
      if ((patch.landingAdmissionId ?? null) === landingAdmission)
        unwrittenSend = Math.max(unwrittenSend ?? 0, sent);
      throw error;
    };
    const confirmations = patch.landingDraftEdits?.filter(
      ({ kind }) => kind === "confirm-recovery",
    );
    const enqueuedAt = performance.now();
    const update =
      target.project === undefined
        ? target.update(patch)
        : target.project(patch);
    const issuedAt = performance.now();
    const attempt = update.then((acknowledgement) => {
      if (!acknowledgement)
        throw new Error("main did not apply the projection");
      noteProjectionWrite({
        enqueueMs: Math.round(issuedAt - enqueuedAt),
        ipcMs: Math.round(performance.now() - issuedAt),
        writeMs: mainWriteMs(acknowledgement),
      });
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
      if (expected !== null && !confirmsSibling(acknowledgement, expected))
        throw new Error("The sibling edit is not confirmed on disk");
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
    send(patch, null).then(waiter.resolve, waiter.reject);
  };

  // A send settled during the flush's awaits can record a refusal.
  const refusalUnresolved = (): boolean => unresolvedRefusal !== null;

  // A hint can be lost or unsupported. Only the update itself can attest the save.
  const requestWrite = (): void => {
    void target.requestWrite?.().catch(() => undefined);
  };

  const flush = async (): Promise<void> => {
    const admission = landingAdmission;
    const observedRefusal = refusalVersion;
    const refusedBeforeFlush =
      unresolvedRefusal !== null &&
      sendCount <= unresolvedRefusal &&
      pendingPatch === null;
    sendPending();
    if (inFlight.size > 0) requestWrite();
    await Promise.all(inFlight);
    if (
      admission !== landingAdmission ||
      observedRefusal !== refusalVersion ||
      refusedBeforeFlush ||
      unresolvedRefusal !== null
    )
      throw new Error("landing projection admission changed or was refused");
    if (owed.size > 0 || unwrittenSend !== null) {
      const values = [...owed.values()].map((entry) => entry.value);
      owed.clear();
      const retry = send(
        {
          ...patchOf(values),
          ...(admission === null ? {} : { landingAdmissionId: admission }),
        },
        null,
      );
      requestWrite();
      await retry;
    }
    if (
      admission !== landingAdmission ||
      observedRefusal !== refusalVersion ||
      refusalUnresolved()
    )
      throw new Error("landing projection admission changed or was refused");
  };

  const bridge: DesktopPerWindowProjectionBridge & {
    setLandingAdmission(id: number | null): void;
  } = {
    setLandingAdmission: (id) => {
      if (accountScoped && id === landingAdmission) return;
      sendPending();
      accountScoped = true;
      landingAdmission = id;
      unwrittenSend = null;
      owed.clear();
      unresolvedRefusal = null;
    },
    saveSibling: async (patch, expected) => {
      if (disposed || landingAdmission === null)
        throw new Error("Draft window is no longer bound");
      sendPending();
      const write = send(
        { ...patch, landingAdmissionId: landingAdmission },
        expected,
      );
      requestWrite();
      await write;
    },
    update: (patch) => {
      if (disposed) return Promise.resolve();
      if (accountScoped && landingAdmission === null) {
        refusalVersion += 1;
        unresolvedRefusal = sendCount;
        const refusal = Promise.reject(
          new Error("The window has no admitted account"),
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
    flush,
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

import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PENDING_SEND_SURFACE_PREFIX,
  pendingSandboxRecoveryDraftId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  UNDELIVERED_SEND_TOMBSTONE,
  undeliveredSendRecordKey,
} from "@traycer-clients/shared/undelivered-sends-operations";
import type { DesktopStateAdmission } from "../../../ipc-contracts/desktop-state-types";
import {
  FakeClock,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../../desktop-state/undelivered-sends-store";
import { PendingLandingReturnMain } from "../pending-landing-return-main";
import {
  accountId,
  dispatch,
  id,
  pending,
  stage,
} from "./marked-driver-fixtures";

const WINDOW = "window-1";
const WRITE_ADMISSION = 7;
const CLEAR_REVISION = 4;
const pendingKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[2],
  id,
);
const stageKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[1],
  `${PENDING_SEND_SURFACE_PREFIX}${id}`,
);
const retryKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[2],
  `retry-request:${id}`,
);

/** The window's web contents, as the proof slots watch it. */
class Document extends EventEmitter {
  readonly mainFrame = {};
  constructor(readonly id: number) {
    super();
  }
  isDestroyed(): boolean {
    return false;
  }
}

/** A give-back's draft commit runs through the window state; these controls stop at main's record. */
function notReached(): never {
  throw new Error("outside main's driver writes");
}

let directory = "";
let store: UndeliveredSendsStore;
let main: PendingLandingReturnMain;
/** Whether the give-back's recovery draft is saved, in whatever content the person left it. */
let recoveryDraftSaved = false;
const document = new Document(1);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  directory = await mkdtemp(join(tmpdir(), "marked-driver-"));
  store = new UndeliveredSendsStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock: new FakeClock(10_000),
    logger: new RecordingLogger(),
    ledger: {
      clearFence: () => ({
        revision: CLEAR_REVISION,
        generation: 1,
        cutoff: 0,
      }),
      clearAwaitingProof: () => false,
      clearOwes: () => false,
      legacyFamilyPending: () => false,
      onChange: () => () => undefined,
    },
  });
  store.load();
  recoveryDraftSaved = false;
  const lifetime = Symbol(WINDOW);
  main = new PendingLandingReturnMain(
    {
      current: (): DesktopStateAdmission => ({
        admissionId: WRITE_ADMISSION,
        accountId,
        writeAdmissionId: WRITE_ADMISSION,
        clearRevision: CLEAR_REVISION,
      }),
      windowLifetime: (windowId) =>
        windowId === WINDOW ? lifetime : undefined,
      canWrite: (windowId, account, writeId) =>
        windowId === WINDOW &&
        account === accountId &&
        writeId === WRITE_ADMISSION,
    },
    {
      landingMoveLifetime: () => () => true,
      // Its task is confirmed, so its landing source was retired.
      stagedLandingSourceRetired: () => true,
      stagedLandingSourceAbsent: () => false,
      // A saved draft that no longer matches the give-back is held, never absent.
      checkPendingLandingReturn: () => ({ kind: "held" }),
      pendingLandingReturnDraftExists: (
        _windowId,
        _accountId,
        _clearRevision,
        draftId,
      ) => recoveryDraftSaved && draftId === pendingSandboxRecoveryDraftId(id),
      insertPendingLandingReturn: notReached,
      removeStagedLandingDraft: notReached,
      restoreKeptStagedDraft: notReached,
      restorePendingLandingReturn: notReached,
      retireStagedLandingSource: notReached,
      stagedSourceRemovalInstalled: notReached,
    },
    {
      checkPendingLandingRunPick: notReached,
      ensurePendingLandingRunPick: notReached,
    },
    store,
    { get: notReached },
    (proofDocument) => (proofDocument === document ? WINDOW : null),
    // As the bridge's notifier: a written key retires the proofs over it.
    () => (answer) => {
      main.invalidate(answer.changedKeys, false);
    },
  );
});

afterEach(async () => {
  main.dispose();
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

function put(key: string, value: string, expected: string | null): void {
  const { response } = store.call(
    {
      kind: "write",
      clearRevision: CLEAR_REVISION,
      writes: [{ kind: "put", key, value, expected }],
    },
    { windowId: WINDOW },
  );
  if (response.kind !== "written" || response.outcomes[0] !== "written")
    throw new Error(`could not seed ${key}`);
}

function served(key: string): string | null {
  const { response } = store.call({ kind: "get", key }, { windowId: WINDOW });
  return response.kind === "value" ? response.value : null;
}

function prepare(
  pendingRaw: string,
  stageRaw: string,
  unissued: boolean,
): string | null {
  const answer = main.prepareDriver(document, document.mainFrame, WINDOW, {
    kind: "prepare-driver",
    pendingId: id,
    accountId,
    clearRevision: CLEAR_REVISION,
    writeAdmissionId: WRITE_ADMISSION,
    expectedRaw: pendingRaw,
    expectedStageRaw: stageRaw,
    ...(unissued ? { unissued: true as const } : {}),
  });
  return answer.kind === "driver-ready" ? answer.token : null;
}

function proved(
  pendingRaw: string,
  stageRaw: string,
  unissued: boolean,
): string {
  const token = prepare(pendingRaw, stageRaw, unissued);
  if (token === null) throw new Error("main did not prove the served record");
  return token;
}

function returned(record: object, destination: unknown): string {
  return JSON.stringify({
    ...record,
    returnRequested: { saveInDrafts: true, destination },
  });
}

describe("marked driver writes against the real main and undelivered store", () => {
  it("claims the exact record the renderer builds once, bounded by main's clock", () => {
    const raw = JSON.stringify(pending);
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, raw, null);
    put(stageKey, stageRaw, null);
    const claim = (token: string, claimedRaw: string): string =>
      main.claimDriver(document, document.mainFrame, WINDOW, {
        kind: "claim-driver",
        pendingId: id,
        token,
        claimedRaw,
      });
    const claimedRaw = JSON.stringify({
      ...pending,
      dispatch,
      observationRequestedAt: 10_000,
    });

    expect(
      claim(
        proved(raw, stageRaw, false),
        JSON.stringify({
          ...pending,
          dispatch,
          observationRequestedAt: 10_001,
        }),
      ),
    ).toBe("held");
    expect(
      claim(
        proved(raw, stageRaw, false),
        JSON.stringify({
          ...pending,
          dispatch: { ...dispatch, blocker: "wake" },
          observationRequestedAt: 10_000,
        }),
      ),
    ).toBe("held");
    const token = proved(raw, stageRaw, false);
    expect(claim(token, claimedRaw)).toBe("claimed");
    expect(served(pendingKey)).toBe(claimedRaw);
    expect(claim(token, claimedRaw)).toBe("held");
    expect(prepare(raw, stageRaw, false)).toBeNull();
    expect(prepare(claimedRaw, stageRaw, false)).not.toBeNull();
  });

  it("names a created sandbox ahead of its creating stage, then its row, only on an unissued proof", () => {
    const raw = JSON.stringify(pending);
    const creating = JSON.stringify({
      ...stage,
      phase: "creating",
      createdHostId: null,
      createdSandboxId: null,
    });
    put(pendingKey, raw, null);
    put(stageKey, creating, null);
    const presence = (
      token: string,
      sandboxId: string,
      rowSeen: boolean,
    ): string =>
      main.presenceDriver(document, document.mainFrame, WINDOW, {
        kind: "presence-driver",
        pendingId: id,
        token,
        sandboxId,
        rowSeen,
      });

    expect(presence(proved(raw, creating, false), "sandbox-1", false)).toBe(
      "held",
    );
    expect(presence(proved(raw, creating, true), "sandbox-1", true)).toBe(
      "held",
    );
    expect(presence(proved(raw, creating, true), "sandbox-1", false)).toBe(
      "recorded",
    );
    const named = JSON.stringify({
      ...pending,
      createdSandbox: { sandboxId: "sandbox-1", rowSeen: false },
    });
    expect(served(pendingKey)).toBe(named);
    expect(presence(proved(named, creating, true), "sandbox-2", true)).toBe(
      "held",
    );
    expect(presence(proved(named, creating, true), "sandbox-1", true)).toBe(
      "recorded",
    );
    expect(JSON.parse(served(pendingKey) ?? "null")).toEqual({
      ...pending,
      createdSandbox: { sandboxId: "sandbox-1", rowSeen: true },
    });
  });

  it("gives back a record whose stage is gone with no sandbox, and writes nothing else on it", () => {
    const raw = JSON.stringify(pending);
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, raw, null);
    put(stageKey, stageRaw, null);
    put(stageKey, UNDELIVERED_SEND_TOMBSTONE, stageRaw);
    const giveBack = (token: string, returnedRaw: string): string =>
      main.returnDriver(document, document.mainFrame, WINDOW, {
        kind: "return-driver",
        pendingId: id,
        token,
        reason: "cancel",
        returnedRaw,
      });

    expect(prepare(raw, UNDELIVERED_SEND_TOMBSTONE, false)).toBeNull();
    expect(
      main.stopDriver(document, document.mainFrame, WINDOW, {
        kind: "stop-driver",
        pendingId: id,
        token: proved(raw, UNDELIVERED_SEND_TOMBSTONE, true),
      }),
    ).toBe("held");
    expect(
      giveBack(
        proved(raw, UNDELIVERED_SEND_TOMBSTONE, true),
        returned(pending, { target: stage.target, clientRequestId: null }),
      ),
    ).toBe("held");
    const returnedRaw = returned(pending, null);
    expect(
      giveBack(proved(raw, UNDELIVERED_SEND_TOMBSTONE, true), returnedRaw),
    ).toBe("recorded");
    expect(served(pendingKey)).toBe(returnedRaw);
  });

  it("records a Stop's intent strictly after the last boundary, then gives the stopped message back", () => {
    const raw = JSON.stringify(pending);
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, raw, null);
    put(stageKey, stageRaw, null);
    const stop = (token: string): string =>
      main.stopDriver(document, document.mainFrame, WINDOW, {
        kind: "stop-driver",
        pendingId: id,
        token,
      });

    expect(stop(proved(raw, stageRaw, true))).toBe("recorded");
    const stopped = {
      ...pending,
      stopRequested: true,
      stopRequestedAt: 10_000,
      observationRequestedAt: 10_000,
      stopStage: stage,
    };
    expect(JSON.parse(served(pendingKey) ?? "null")).toEqual(stopped);
    const stoppedRaw = served(pendingKey) ?? "";
    expect(stop(proved(stoppedRaw, stageRaw, true))).toBe("held");
    const returnedRaw = returned(stopped, {
      target: stage.target,
      clientRequestId: null,
    });
    expect(
      main.returnDriver(document, document.mainFrame, WINDOW, {
        kind: "return-driver",
        pendingId: id,
        token: proved(stoppedRaw, stageRaw, true),
        reason: "cancel",
        returnedRaw,
      }),
    ).toBe("recorded");
    expect(served(pendingKey)).toBe(returnedRaw);
  });

  it("holds a claim on its refused wake until the person's Retry, which main takes once", () => {
    const claimedRaw = JSON.stringify({
      ...pending,
      dispatch,
      observationRequestedAt: 9_000,
    });
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, claimedRaw, null);
    put(stageKey, stageRaw, null);
    const retry = (token: string): string =>
      main.retryDriver(document, document.mainFrame, WINDOW, {
        kind: "retry-driver",
        pendingId: id,
        token,
        requestId: "retry-1",
      });

    expect(
      main.markDriverWakeFailed(document, document.mainFrame, WINDOW, {
        kind: "wake-failed-driver",
        pendingId: id,
        token: proved(claimedRaw, stageRaw, false),
        failureCode: "credits",
      }),
    ).toBe("recorded");
    const heldRaw = served(pendingKey) ?? "";
    expect(JSON.parse(heldRaw)).toEqual({
      ...pending,
      dispatch: { ...dispatch, blocker: "wake", wakeFailureCode: "credits" },
      observationRequestedAt: 9_000,
    });
    expect(retry(proved(heldRaw, stageRaw, false))).toBe("held");
    put(
      retryKey,
      JSON.stringify({
        id: "retry-1",
        userId: accountId,
        chatId: dispatch.input.chatId,
        hostId: "host-1",
      }),
      null,
    );
    vi.setSystemTime(10_001);
    expect(retry(proved(heldRaw, stageRaw, false))).toBe("recorded");
    const retriedRaw = served(pendingKey) ?? "";
    expect(JSON.parse(retriedRaw)).toEqual({
      ...pending,
      dispatch,
      observationRequestedAt: 10_001,
      retryHandledId: "retry-1",
    });
    expect(retry(proved(retriedRaw, stageRaw, false))).toBe("held");
  });

  /** The claim the renderer builds on a start whose settings it confirmed. */
  const confirmed = {
    ...dispatch,
    confirmedStart: { lastTransitionAt: 8_000, stamp: 3, page: 1.5 },
  };

  it("claims, marks uncertain and retries a claim carrying the start it confirmed, which keeps that start", () => {
    const raw = JSON.stringify(pending);
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, raw, null);
    put(stageKey, stageRaw, null);
    const claimedRaw = JSON.stringify({
      ...pending,
      dispatch: confirmed,
      observationRequestedAt: 10_000,
    });

    expect(
      main.claimDriver(document, document.mainFrame, WINDOW, {
        kind: "claim-driver",
        pendingId: id,
        token: proved(raw, stageRaw, false),
        claimedRaw,
      }),
    ).toBe("claimed");
    expect(
      main.markDriverUncertain(document, document.mainFrame, WINDOW, {
        kind: "uncertain-driver",
        pendingId: id,
        token: proved(claimedRaw, stageRaw, false),
      }),
    ).toBe("recorded");
    const uncertainRaw = served(pendingKey) ?? "";
    expect(JSON.parse(uncertainRaw)).toEqual({
      ...pending,
      dispatch: { ...confirmed, status: "uncertain" },
      observationRequestedAt: 10_000,
    });
    put(
      retryKey,
      JSON.stringify({
        id: "retry-1",
        userId: accountId,
        chatId: dispatch.input.chatId,
        hostId: "host-1",
      }),
      null,
    );
    vi.setSystemTime(10_001);
    expect(
      main.retryDriver(document, document.mainFrame, WINDOW, {
        kind: "retry-driver",
        pendingId: id,
        token: proved(uncertainRaw, stageRaw, false),
        requestId: "retry-1",
      }),
    ).toBe("recorded");
    expect(JSON.parse(served(pendingKey) ?? "")).toEqual({
      ...pending,
      dispatch: confirmed,
      observationRequestedAt: 10_001,
      retryHandledId: "retry-1",
    });
  });

  it("records a refused wake and a host refusal on a claim carrying the start it confirmed", () => {
    const claimedRaw = JSON.stringify({
      ...pending,
      dispatch: confirmed,
      observationRequestedAt: 9_000,
    });
    const stageRaw = JSON.stringify(stage);
    put(pendingKey, claimedRaw, null);
    put(stageKey, stageRaw, null);

    expect(
      main.markDriverWakeFailed(document, document.mainFrame, WINDOW, {
        kind: "wake-failed-driver",
        pendingId: id,
        token: proved(claimedRaw, stageRaw, false),
        failureCode: "credits",
      }),
    ).toBe("recorded");
    const heldRaw = served(pendingKey) ?? "";
    expect(JSON.parse(heldRaw)).toEqual({
      ...pending,
      dispatch: { ...confirmed, blocker: "wake", wakeFailureCode: "credits" },
      observationRequestedAt: 9_000,
    });
    put(pendingKey, claimedRaw, heldRaw);
    expect(
      main.refuseDriver(document, document.mainFrame, WINDOW, {
        kind: "refuse-driver",
        pendingId: id,
        token: proved(claimedRaw, stageRaw, false),
      }),
    ).toBe("recorded");
    expect(JSON.parse(served(pendingKey) ?? "")).toEqual({
      ...pending,
      dispatch: null,
      observationRequestedAt: 9_000,
    });
    expect(JSON.parse(served(stageKey) ?? "")).toEqual({
      ...stage,
      failure: { kind: "not-sent" },
    });
  });

  it("tombstones a give-back once its recovery draft exists, whatever the person did to it", async () => {
    const returnedRaw = returned(pending, null);
    put(pendingKey, returnedRaw, null);
    const request = {
      pendingId: id,
      accountId,
      clearRevision: CLEAR_REVISION,
      expectedRaw: returnedRaw,
    };

    expect(
      await main.prepare(document, document.mainFrame, WINDOW, request),
    ).toBeNull();
    expect(served(pendingKey)).toBe(returnedRaw);

    recoveryDraftSaved = true;
    const prepared = await main.prepare(
      document,
      document.mainFrame,
      WINDOW,
      request,
    );
    if (prepared === null) throw new Error("main did not prove the give-back");
    expect(
      main.finish(document, document.mainFrame, WINDOW, id, prepared.token),
    ).toBe("committed");
    expect(served(pendingKey)).toBe(UNDELIVERED_SEND_TOMBSTONE);
  });
});

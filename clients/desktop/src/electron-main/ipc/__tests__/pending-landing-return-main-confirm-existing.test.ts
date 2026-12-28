import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingLandingConfirmExistingResult } from "@traycer-clients/shared/pending-landing-return-operations";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  UNDELIVERED_SEND_STORE_NAMES,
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
import { accountId, id, pending, stage } from "./marked-driver-fixtures";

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
/** A marked send its landing left unconfirmed although its task was created. */
const unconfirmed = {
  ...pending,
  epicConfirmed: false,
  taskHostId: "host-1",
  sourceMirrorHostId: "mirror-1",
};
const stageRaw = JSON.stringify(stage);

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

function notReached(): never {
  throw new Error("outside confirm-existing");
}

let directory = "";
let store: UndeliveredSendsStore;
let main: PendingLandingReturnMain;
/** The landing source as the window state reports it. */
let sourceState: "present" | "absent" | "retired" = "present";
let retirements: Array<{
  readonly windowId: string;
  readonly mirrorHostId: string | null;
}> = [];
const document = new Document(1);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  directory = await mkdtemp(join(tmpdir(), "confirm-existing-"));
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
  sourceState = "present";
  retirements = [];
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
      stagedLandingSourceRetired: () => sourceState === "retired",
      stagedLandingSourceAbsent: () => sourceState === "absent",
      retireStagedLandingSource: (
        windowId,
        _account,
        _writeId,
        _pendingId,
        _source,
        mirrorHostId,
        stillCurrent,
      ) => {
        retirements.push({ windowId, mirrorHostId });
        if (sourceState !== "absent" || !stillCurrent())
          return Promise.resolve(false);
        sourceState = "retired";
        return Promise.resolve(true);
      },
      checkPendingLandingReturn: notReached,
      pendingLandingReturnDraftExists: notReached,
      insertPendingLandingReturn: notReached,
      removeStagedLandingDraft: notReached,
      restoreKeptStagedDraft: notReached,
      restorePendingLandingReturn: notReached,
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

function put(key: string, value: string): void {
  const { response } = store.call(
    {
      kind: "write",
      clearRevision: CLEAR_REVISION,
      writes: [{ kind: "put", key, value, expected: null }],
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

function confirmExisting(
  expectedRaw: string,
): Promise<PendingLandingConfirmExistingResult> {
  return main.confirmExisting(document, document.mainFrame, WINDOW, {
    kind: "confirm-existing",
    pendingId: id,
    accountId,
    clearRevision: CLEAR_REVISION,
    writeAdmissionId: WRITE_ADMISSION,
    expectedRaw,
    expectedStageRaw: stageRaw,
  });
}

/** Whether the marked driver can prove the served record. */
function driverProves(raw: string): boolean {
  return (
    main.prepareDriver(document, document.mainFrame, WINDOW, {
      kind: "prepare-driver",
      pendingId: id,
      accountId,
      clearRevision: CLEAR_REVISION,
      writeAdmissionId: WRITE_ADMISSION,
      expectedRaw: raw,
      expectedStageRaw: stageRaw,
    }).kind === "driver-ready"
  );
}

describe("confirm-existing against the real main and undelivered store", () => {
  it.for([
    {
      name: "its source was already retired",
      state: "retired" as const,
      retired: [],
    },
    {
      name: "main retires its absent source",
      state: "absent" as const,
      retired: [{ windowId: WINDOW, mirrorHostId: "mirror-1" }],
    },
  ])(
    "confirms the record exactly as its landing would have when $name",
    async ({ state, retired }) => {
      const raw = JSON.stringify(unconfirmed);
      const confirmedRaw = JSON.stringify({
        ...unconfirmed,
        epicConfirmed: true,
      });
      put(pendingKey, raw);
      put(stageKey, stageRaw);
      sourceState = state;
      expect(driverProves(raw)).toBe(false);

      expect(await confirmExisting(raw)).toEqual({
        kind: "confirmed",
        raw: confirmedRaw,
      });
      expect(served(pendingKey)).toBe(confirmedRaw);
      expect(retirements).toEqual(retired);
      expect(driverProves(confirmedRaw)).toBe(true);
    },
  );

  it.for([
    { name: "its source is still present", record: unconfirmed, moved: false },
    {
      name: "the record moved since the caller read it",
      record: unconfirmed,
      moved: true,
    },
    {
      name: "the record names no task host",
      record: { ...unconfirmed, taskHostId: undefined },
      moved: false,
    },
    {
      name: "the record names no source mirror host",
      record: { ...unconfirmed, sourceMirrorHostId: undefined },
      moved: false,
    },
  ])("holds and writes nothing when $name", async ({ record, moved }) => {
    const raw = JSON.stringify(record);
    const servedRaw = moved
      ? JSON.stringify({ ...record, createdAt: 10_001 })
      : raw;
    put(pendingKey, servedRaw);
    put(stageKey, stageRaw);
    sourceState = moved
      ? "retired"
      : record === unconfirmed
        ? "present"
        : "absent";

    expect(await confirmExisting(raw)).toEqual({ kind: "held" });
    expect(served(pendingKey)).toBe(servedRaw);
    expect(retirements).toEqual([]);
  });
});

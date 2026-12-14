import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingLandingConfirmExistingResult } from "@traycer-clients/shared/pending-landing-return-operations";
import type { DraftImageRead } from "@traycer-clients/shared/platform/draft-images";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
} from "@traycer-clients/shared/undelivered-sends-operations";
import type { DesktopStateAdmission } from "../../../ipc-contracts/desktop-state-types";
import type { PerWindowLandingDraft } from "../../../ipc-contracts/window-types";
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
  source,
  stage,
} from "./marked-driver-fixtures";
import {
  annotated,
  cards,
  cropBytes,
  cropHash,
  firstCrop,
  lastCrop,
  whole,
} from "./marked-annotation-fixtures";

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
const readImage = vi.fn<(hash: unknown) => Promise<DraftImageRead>>();
let returnedDraft: PerWindowLandingDraft | null;
let runPick: unknown;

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
  readImage.mockReset();
  returnedDraft = null;
  runPick = null;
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
      checkPendingLandingReturn: (
        _window,
        _account,
        _revision,
        draftId,
        matches,
      ) => {
        if (returnedDraft === null) return { kind: "absent" };
        if (
          returnedDraft.id !== draftId ||
          !matches(returnedDraft, returnedDraft)
        )
          return { kind: "held" };
        return { kind: "match", windowId: WINDOW, ownershipEpoch: null };
      },
      pendingLandingReturnDraftExists: notReached,
      insertPendingLandingReturn: (_window, _account, _revision, draft) => {
        returnedDraft = draft;
        return Promise.resolve(true);
      },
      removeStagedLandingDraft: () => {
        sourceState = "absent";
        return Promise.resolve(true);
      },
      restorePendingLandingReturn: () => true,
      stagedSourceRemovalInstalled: notReached,
    },
    {
      checkPendingLandingRunPick: (_account, _key, _revision, matches) =>
        matches(runPick) ? "match" : "held",
      ensurePendingLandingRunPick: (
        _account,
        _key,
        _revision,
        _current,
        pick,
      ) => {
        runPick = pick;
        return Promise.resolve();
      },
    },
    store,
    { get: readImage },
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

function prepareDriver(raw: string) {
  return main.prepareDriver(document, document.mainFrame, WINDOW, {
    kind: "prepare-driver",
    pendingId: id,
    accountId,
    clearRevision: CLEAR_REVISION,
    writeAdmissionId: WRITE_ADMISSION,
    expectedRaw: raw,
    expectedStageRaw: stageRaw,
  });
}

describe("marked source and return against the real main and undelivered store", () => {
  it("requires the exact whole source and durable crop before removal", async () => {
    const raw = JSON.stringify({ ...annotated, epicConfirmed: false });
    put(pendingKey, raw);
    put(stageKey, stageRaw);
    const remove = (content: unknown) =>
      main.removeSource(document, document.mainFrame, WINDOW, {
        kind: "remove-source",
        pendingId: id,
        accountId,
        clearRevision: CLEAR_REVISION,
        writeAdmissionId: WRITE_ADMISSION,
        expectedRaw: raw,
        expectedStageRaw: stageRaw,
        command: null,
        expectedSource: {
          id: source.draftId,
          content,
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: false,
        },
      });
    for (const changed of [
      whole.content,
      { ...whole, wholeDraftOwnerId: "another" },
      { ...whole, wholeDraftAnnotations: [...cards].reverse() },
      { ...whole, extra: true },
    ])
      expect(await remove(changed)).toBeNull();
    expect(readImage).not.toHaveBeenCalled();

    const durable = { bytes: cropBytes, revision: CLEAR_REVISION };
    for (const image of [
      { ...durable, bytes: null },
      { ...durable, buffered: true as const },
      { ...durable, revision: CLEAR_REVISION - 1 },
      { ...durable, bytes: cropBytes.slice(0, 10) },
    ]) {
      readImage.mockResolvedValueOnce(image);
      expect(await remove(whole)).toBeNull();
      expect(sourceState).toBe("present");
    }
    readImage.mockResolvedValueOnce(durable);
    expect(await remove(whole)).toEqual(expect.any(String));
    expect(readImage).toHaveBeenLastCalledWith(cropHash);
    expect(sourceState).toBe("absent");
  });

  it("checks crop bytes before insertion and again before accepting a saved return", async () => {
    sourceState = "retired";
    const original = JSON.stringify(annotated);
    put(pendingKey, original);
    put(stageKey, stageRaw);
    const initial = prepareDriver(original);
    if (initial.kind !== "driver-ready") throw new Error("missing claim proof");
    const record = { ...annotated, observationRequestedAt: 10_000 };
    const message = dispatch.input.initialMessage;
    const claimedRaw = JSON.stringify({
      ...record,
      dispatch: {
        ...dispatch,
        input: {
          ...dispatch.input,
          initialMessage: {
            ...message,
            browserAnnotations: cards,
            content: {
              ...message.content,
              content: [
                ...(message.content.content ?? []),
                firstCrop,
                lastCrop,
              ],
            },
          },
        },
      },
    });
    expect(
      main.claimDriver(document, document.mainFrame, WINDOW, {
        kind: "claim-driver",
        pendingId: id,
        token: initial.token,
        claimedRaw,
      }),
    ).toBe("claimed");
    const claimed = prepareDriver(claimedRaw);
    if (claimed.kind !== "driver-ready")
      throw new Error("missing return proof");
    const raw = JSON.stringify({
      ...record,
      returnRequested: { saveInDrafts: true, destination: null },
    });
    expect(
      main.returnDriver(document, document.mainFrame, WINDOW, {
        kind: "return-driver",
        reason: "sandbox-ended",
        pendingId: id,
        token: claimed.token,
        returnedRaw: raw,
      }),
    ).toBe("recorded");
    const prepare = () =>
      main.prepare(document, document.mainFrame, WINDOW, {
        pendingId: id,
        accountId,
        clearRevision: CLEAR_REVISION,
        expectedRaw: raw,
      });
    const durable = { bytes: cropBytes, revision: CLEAR_REVISION };
    readImage.mockResolvedValue({ ...durable, bytes: null });
    expect(await prepare()).toBeNull();
    expect(returnedDraft).toBeNull();

    readImage.mockResolvedValueOnce(durable);
    expect(await prepare()).toBeNull();
    expect(returnedDraft).toMatchObject({ content: whole, closed: true });
    expect(await prepare()).toBeNull();
    expect(served(pendingKey)).toBe(raw);

    readImage.mockResolvedValue(durable);
    const proof = await prepare();
    if (proof === null) throw new Error("missing whole draft proof");
    expect(
      main.finish(document, document.mainFrame, WINDOW, id, proof.token),
    ).toBe("committed");
  });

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
      expect(prepareDriver(raw).kind).toBe("held");

      expect(await confirmExisting(raw)).toEqual({
        kind: "confirmed",
        raw: confirmedRaw,
      });
      expect(served(pendingKey)).toBe(confirmedRaw);
      expect(retirements).toEqual(retired);
      expect(prepareDriver(confirmedRaw).kind).toBe("driver-ready");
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

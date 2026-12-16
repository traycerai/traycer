import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { requestPendingStageRetry } from "@/lib/sandboxes/pending-stage-storage";
import {
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  handOverStagedSandbox,
  readStagedSandbox,
  stagedCreateKeySaved,
  stagedCreateNeedsFreshKey,
  stagedSandboxLaunchToken,
  stagedSandboxRested,
  useStagedSandboxStore,
  type StagedChatLaunch,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

const SURFACE = "landing:window-1";

const NEW_TARGET: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 10_080,
  },
  name: "",
  wakeString: "Resumes in about a second",
};

const EXISTING_TARGET: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-1",
  sandboxId: "sbx-1",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  localStorage.clear();
});

function stageOf(surfaceKey: string) {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error(`nothing staged for ${surfaceKey}`);
  return stage;
}

describe("staged sandbox store", () => {
  it("stages a pick per surface and clears it on another pick", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    store.stage("epic:e1", EXISTING_TARGET);

    expect(stageOf(SURFACE).target).toEqual(NEW_TARGET);
    expect(stageOf(SURFACE).phase).toBe("staged");
    expect(stageOf("epic:e1").target).toEqual(EXISTING_TARGET);

    store.clear(SURFACE);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(readStagedSandbox("epic:e1")).not.toBeNull();
  });

  it("restaging replaces the stage and drops the old idempotency key", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    const first = store.begin(SURFACE, false, 1_000, false);

    store.stage(SURFACE, NEW_TARGET);

    expect(stageOf(SURFACE).clientRequestId).toBeNull();
    expect(stageOf(SURFACE).phase).toBe("staged");
    expect(first).not.toBeNull();
  });

  it("mints one clientRequestId at the first send and returns the same one on a repeat", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    expect(stageOf(SURFACE).clientRequestId).toBeNull();

    const first = store.begin(SURFACE, false, 1_000, false);
    const repeat = store.begin(SURFACE, false, 2_000, false);

    expect(first).not.toBeNull();
    expect(repeat).toBe(first);
    expect(stageOf(SURFACE)).toMatchObject({
      phase: "creating",
      clientRequestId: first,
      startedAt: 2_000,
    });
  });

  it("mints a new id for Retry creation and forgets the sandbox the old one made", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    const first = store.begin(SURFACE, false, 1_000, false);
    store.report(SURFACE, {
      createdSandboxId: "sbx-9",
      createdHostId: "host-9",
      failure: {
        kind: "failed",
        code: "PROVIDER_CREATE_FAILED",
        step: "booting",
      },
    });

    const retried = store.begin(SURFACE, true, 3_000, false);

    expect(retried).not.toBeNull();
    expect(retried).not.toBe(first);
    expect(stageOf(SURFACE)).toMatchObject({
      clientRequestId: retried,
      createdSandboxId: null,
      createdHostId: null,
      failure: null,
    });
  });

  it("begins nothing when nothing is staged", () => {
    expect(
      useStagedSandboxStore.getState().begin(SURFACE, false, 1, false),
    ).toBeNull();
  });

  it("cancel returns to staged keeping the target, and the key of a create that may have been accepted", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    const id = store.begin(SURFACE, false, 1_000, false);

    store.cancel(SURFACE);

    expect(stageOf(SURFACE)).toMatchObject({
      phase: "staged",
      clientRequestId: id,
      startedAt: 1_000,
      failure: null,
      target: NEW_TARGET,
    });
    expect(stagedCreateNeedsFreshKey(stageOf(SURFACE))).toBe(false);
    expect(store.begin(SURFACE, false, 5_000, false)).toBe(id);
  });

  const FAILED = {
    kind: "failed",
    code: "PROVIDER_CREATE_FAILED",
    step: "booting",
  } as const;
  it.each([
    {
      failure: { kind: "unavailable" } as const,
      target: NEW_TARGET,
      keeps: false,
    },
    {
      failure: { kind: "credits", shortfallMc: 120 } as const,
      target: NEW_TARGET,
      keeps: false,
    },
    {
      failure: { kind: "unverified" } as const,
      target: NEW_TARGET,
      keeps: true,
    },
    // The sandbox that key made failed: naming it again answers with that row.
    { failure: FAILED, target: NEW_TARGET, keeps: false },
    // A wake has no create key to bill twice; the next one wakes again.
    { failure: FAILED, target: EXISTING_TARGET, keeps: true },
    {
      failure: { kind: "timed-out", step: "booting" } as const,
      target: NEW_TARGET,
      keeps: true,
    },
    {
      failure: { kind: "settings", code: "settings" } as const,
      target: NEW_TARGET,
      keeps: true,
    },
  ])(
    "cancel after a $failure.kind failure on a $target.kind target keeps the key: $keeps",
    ({ failure, target, keeps }) => {
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, target);
      const id = store.begin(SURFACE, false, 1_000, false);
      store.report(SURFACE, { failure });

      expect(stagedCreateNeedsFreshKey(stageOf(SURFACE))).toBe(!keeps);
      store.cancel(SURFACE);

      expect(stageOf(SURFACE).clientRequestId).toBe(keeps ? id : null);
    },
  );

  it("needs a fresh key after a refusal only while no sandbox was accepted", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    store.begin(SURFACE, false, 1_000, false);
    // Accepted, then frozen for credits on its way up.
    store.report(SURFACE, {
      createdSandboxId: "sbx-9",
      failure: { kind: "credits", shortfallMc: null },
    });

    expect(stagedCreateNeedsFreshKey(stageOf(SURFACE))).toBe(false);
  });

  it("rejoin takes the stage back to creating with its step and times as they were", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    const id = store.begin(SURFACE, false, 1_000, false);
    store.report(SURFACE, { step: "applying", stepAt: 4_000 });
    store.cancel(SURFACE);

    store.rejoin(SURFACE);

    expect(stageOf(SURFACE)).toMatchObject({
      phase: "creating",
      clientRequestId: id,
      step: "applying",
      stepAt: 4_000,
      startedAt: 1_000,
    });
  });

  it("persists only the stage of a send handed to its task, so a reload starts with nothing else staged", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    store.begin(SURFACE, false, 1_000, false);

    expect(persistedSurfaceKeys()).toEqual([]);

    store.stage(pendingSendSurfaceKey("send-1"), NEW_TARGET);
    expect(persistedSurfaceKeys()).toEqual([pendingSendSurfaceKey("send-1")]);
  });

  it("brings a handed-over stage back after a reload with its create key and the sandbox it made", async () => {
    const store = useStagedSandboxStore.getState();
    const key = pendingSendSurfaceKey("send-1");
    store.stage(key, NEW_TARGET);
    const clientRequestId = store.begin(key, false, 1_000, false);
    store.report(key, {
      createdSandboxId: "sbx-1",
      createdHostId: "host-1",
      step: "booting",
      stepAt: 4_000,
    });
    const persisted = persistedStageStorage();

    useStagedSandboxStore.setState({ bySurface: {} });
    expect(readStagedSandbox(key)).toBeNull();
    restoreStageStorage(persisted);
    await useStagedSandboxStore.persist.rehydrate();

    expect(readStagedSandbox(key)).toMatchObject({
      phase: "creating",
      clientRequestId,
      createdSandboxId: "sbx-1",
      createdHostId: "host-1",
      step: "booting",
      startedAt: 1_000,
    });
  });

  it("loads an older catalogue refusal as an unavailable selected agent", async () => {
    const store = useStagedSandboxStore.getState();
    const key = pendingSendSurfaceKey("legacy-agent");
    store.stage(key, EXISTING_TARGET);
    const clientRequestId = store.begin(key, false, 1_000, false);
    const record = {
      ...stageOf(key),
      failure: { kind: "agent-not-offered", harnessId: "codex" },
    };
    const storage = persistedStageStorage();

    useStagedSandboxStore.setState({ bySurface: {} });
    restoreStageStorage(storage);
    localStorage.setItem(
      recordMapStorageKey(STAGE_STORAGE_KEY, key),
      JSON.stringify(record),
    );
    await useStagedSandboxStore.persist.rehydrate();

    expect(readStagedSandbox(key)).toEqual({
      ...record,
      clientRequestId,
      failure: { kind: "no-provider" },
    });
  });

  it("normalizes the older catalogue refusal in a saved stop snapshot", async () => {
    const id = "legacy-stop";
    const stageKey = pendingSendSurfaceKey(id);
    useStagedSandboxStore.getState().stage(stageKey, EXISTING_TARGET);
    const stage = stageOf(stageKey);
    const send = pendingSend({ id, stopStage: stage });
    const storageKey = persistKey(STORE_KEYS.pendingSandboxSend);
    localStorage.setItem(
      recordMapStorageKey(storageKey, id),
      JSON.stringify({
        ...send,
        stopStage: {
          ...stage,
          failure: { kind: "agent-not-offered", harnessId: "codex" },
        },
      }),
    );
    await usePendingSandboxSendStore.persist.rehydrate();

    expect(usePendingSandboxSendStore.getState().sends[id]?.stopStage).toEqual({
      ...stage,
      failure: { kind: "no-provider" },
    });
  });

  it.each([
    [
      "an unverified balance refusal that proves the create did not happen",
      { kind: "unverified", freshCreateKey: true },
      true,
    ],
    [
      "a team environment preflight failure",
      { kind: "unavailable", freshCreateKey: false },
      false,
    ],
  ] as const)(
    "restores %s and uses its verdict for Retry",
    async (_name, failure, takesFreshKey) => {
      const store = useStagedSandboxStore.getState();
      const key = pendingSendSurfaceKey("send-with-create-verdict");
      store.stage(key, NEW_TARGET);
      const first = store.begin(key, false, 1_000, false);
      store.report(key, { failure });
      const persisted = persistedStageStorage();

      useStagedSandboxStore.setState({ bySurface: {} });
      restoreStageStorage(persisted);
      await useStagedSandboxStore.persist.rehydrate();

      const restored = readStagedSandbox(key);
      if (restored === null)
        throw new Error("the pending stage was not restored");
      const retry = useStagedSandboxStore
        .getState()
        .begin(key, stagedCreateNeedsFreshKey(restored), 5_000, false);

      expect(retry === first).toBe(!takesFreshKey);
    },
  );

  it.each([
    "still owned",
    "authority ended",
    "clear advanced",
    "new composer pick",
    "new pending pick",
    "publication threw",
  ] as const)(
    "restores a handed-off create only to its original surface (%s)",
    (condition) => {
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, NEW_TARGET);
      const launch: StagedChatLaunch = {
        settings: PICKED_SETTINGS,
        accountChosen: true,
        historyOverride: { profileId: null },
      };
      store.report(SURFACE, { chatLaunch: launch, sendTaken: true });
      const clientRequestId = store.begin(SURFACE, false, 1_000, false);
      expect(clientRequestId).not.toBeNull();
      store.report(SURFACE, { failure: { kind: "settings", code: "setup" } });
      const key = pendingSendSurfaceKey("send-1");
      const source = stageOf(SURFACE);
      const launchToken = stagedSandboxLaunchToken(launch);
      const replacementLaunch = { ...launch };
      const owner = new AbortController();
      let clearRevision = 1;
      const stop = useStagedSandboxStore.subscribe((state) => {
        if (
          condition === "publication threw" &&
          state.bySurface[key] !== undefined
        )
          throw new Error("stage observer failed");
      });
      try {
        const handoff = handOverStagedSandbox({
          fromSurfaceKey: SURFACE,
          toSurfaceKey: key,
          userId: null,
          stage: source,
          current: () => readStagedSandbox(SURFACE) === source,
          patch: {
            clientRequestId,
            ownerId: null,
            sendTaken: true,
            openTerminal: false,
          },
          restoreCurrent: () => !owner.signal.aborted && clearRevision === 1,
        });
        if (handoff === null) throw new Error("stage was not handed off");
        expect(handoff.uncertain).toBe(condition === "publication threw");
        expect(readStagedSandbox(SURFACE)).toBeNull();
        const pending = stageOf(key);
        expect(pending).toMatchObject({
          phase: "creating",
          clientRequestId,
          sendTaken: true,
        });
        if (condition === "authority ended") owner.abort();
        if (condition === "clear advanced") clearRevision += 1;
        if (condition === "new composer pick") {
          store.stage(SURFACE, EXISTING_TARGET);
          store.report(SURFACE, { chatLaunch: replacementLaunch });
        }
        if (condition === "new pending pick") {
          store.stage(key, EXISTING_TARGET);
          store.report(key, { chatLaunch: replacementLaunch });
        }

        const restored = handoff.restore();
        if (condition === "still owned" || condition === "publication threw") {
          expect(restored).toBe(true);
          const returned = readStagedSandbox(SURFACE);
          expect(returned).toBe(source);
          expect(readStagedSandbox(key)).toBeNull();
          expect(stagedSandboxLaunchToken(launch)).toBe(launchToken);
          expect(store.begin(SURFACE, false, 2_000, false)).toBe(
            clientRequestId,
          );
          return;
        }

        expect(restored).toBe(false);
        if (condition === "new composer pick") {
          expect(stageOf(SURFACE).target).toEqual(EXISTING_TARGET);
          expect(stagedSandboxLaunchToken(replacementLaunch)).not.toBe(
            launchToken,
          );
        } else expect(readStagedSandbox(SURFACE)).toBeNull();
        if (condition === "new pending pick") {
          expect(stageOf(key).target).toEqual(EXISTING_TARGET);
          expect(stagedSandboxLaunchToken(replacementLaunch)).not.toBe(
            launchToken,
          );
        } else expect(readStagedSandbox(key)).toBe(pending);
      } finally {
        stop();
      }
    },
  );

  it("restores an unowned hand-off to its empty source after another surface changed", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    const clientRequestId = store.begin(SURFACE, false, 1_000, false);
    const source = stageOf(SURFACE);
    const key = pendingSendSurfaceKey("send-unowned");
    const handoff = handOverStagedSandbox({
      fromSurfaceKey: SURFACE,
      toSurfaceKey: key,
      userId: null,
      stage: source,
      current: () => readStagedSandbox(SURFACE) === source,
      patch: {
        clientRequestId,
        ownerId: null,
        sendTaken: true,
        openTerminal: false,
      },
      restoreCurrent: null,
    });
    if (handoff === null) throw new Error("stage was not handed off");
    store.stage("another-surface", EXISTING_TARGET);

    expect(handoff.restore()).toBe(true);
    expect(readStagedSandbox(SURFACE)).toBe(source);
    expect(readStagedSandbox(key)).toBeNull();
    expect(store.begin(SURFACE, false, 2_000, false)).toBe(clientRequestId);
  });

  it("takes up a run a reload stopped with its step and times, while a send starts them again", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    store.begin(SURFACE, false, 1_000, false);
    store.report(SURFACE, { step: "booting", stepAt: 4_000 });

    store.begin(SURFACE, false, 9_000, true);
    expect(stageOf(SURFACE)).toMatchObject({
      step: "booting",
      stepAt: 4_000,
      startedAt: 1_000,
    });

    store.begin(SURFACE, false, 9_000, false);
    expect(stageOf(SURFACE)).toMatchObject({
      step: "creating",
      stepAt: 9_000,
      startedAt: 9_000,
    });
  });
});

const STAGE_STORAGE_KEY = persistKey(STORE_KEYS.stagedSandboxSend);

/** The surfaces the store wrote to storage. */
function persistedSurfaceKeys(): string[] {
  const prefix = recordMapStoragePrefix(STAGE_STORAGE_KEY);
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (
      key !== null &&
      key.startsWith(prefix) &&
      localStorage.getItem(key) !== "null"
    ) {
      keys.push(decodeURIComponent(key.slice(prefix.length)));
    }
  }
  return keys;
}

function persistedStageStorage(): ReadonlyArray<readonly [string, string]> {
  const prefix = recordMapStoragePrefix(STAGE_STORAGE_KEY);
  const entries: Array<readonly [string, string]> = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (
      key === null ||
      (key !== STAGE_STORAGE_KEY && !key.startsWith(prefix))
    ) {
      continue;
    }
    const value = localStorage.getItem(key);
    if (value !== null) entries.push([key, value]);
  }
  return entries;
}

function restoreStageStorage(
  entries: ReadonlyArray<readonly [string, string]>,
): void {
  const prefix = recordMapStoragePrefix(STAGE_STORAGE_KEY);
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === STAGE_STORAGE_KEY || (key !== null && key.startsWith(prefix))) {
      keys.push(key);
    }
  }
  for (const key of keys) localStorage.removeItem(key);
  for (const [key, value] of entries) localStorage.setItem(key, value);
}

describe("a stage whose sandbox rested on its own", () => {
  function stageAt(
    step: "creating" | "booting" | "applying" | "delivering",
    phase: "creating" | "handoff",
  ) {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, NEW_TARGET);
    store.begin(SURFACE, false, 1_000, false);
    store.report(SURFACE, {
      createdSandboxId: "sbx-1",
      createdHostId: "host-1",
      step,
      phase,
    });
    return stageOf(SURFACE);
  }

  it.each([
    ["applying", "creating"],
    ["delivering", "creating"],
    ["creating", "handoff"],
  ] as const)("is rested at step %s in phase %s", (step, phase) => {
    expect(stagedSandboxRested(stageAt(step, phase), true)).toBe(true);
  });

  it.each([
    ["creating", "creating"],
    ["booting", "creating"],
  ] as const)("is not rested at step %s in phase %s", (step, phase) => {
    expect(stagedSandboxRested(stageAt(step, phase), true)).toBe(false);
  });

  it("is not rested while its row is not resting", () => {
    expect(stagedSandboxRested(stageAt("creating", "handoff"), false)).toBe(
      false,
    );
  });

  it("is rested for a recorded rest at step booting, only while its row rests", () => {
    stageAt("booting", "creating");
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "rested" },
    });
    expect(stagedSandboxRested(stageOf(SURFACE), true)).toBe(true);
    expect(stagedSandboxRested(stageOf(SURFACE), false)).toBe(false);
  });

  it("leaves a settings failure to its own line, even past handoff", () => {
    stageAt("creating", "handoff");
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: { kind: "settings", code: "SBX-0520" },
    });
    expect(stagedSandboxRested(stageOf(SURFACE), true)).toBe(false);
  });
});

describe("a retry request written by a window that does not own the send", () => {
  it("survives the owner's stale progress write made before its window hydrates it", async () => {
    usePendingSandboxSendStore
      .getState()
      .add(pendingSend({ id: "mailbox-send", userId: "user-1" }));
    const surface = pendingSendSurfaceKey("mailbox-send");
    const store = useStagedSandboxStore.getState();
    store.stage(surface, NEW_TARGET);
    const clientRequestId = store.begin(surface, false, 1_000, false);

    // Another window files its request; no storage event reaches this one.
    const requestId = requestPendingStageRetry({
      name: persistKey(STORE_KEYS.stagedSandboxSend),
      surfaceKey: surface,
      userId: "user-1",
      clientRequestId,
      sendId: "mailbox-send",
      action: "send-again",
    });
    expect(requestId).not.toBeNull();
    expect(readStagedSandbox(surface)?.retryRequest).toBeUndefined();

    // The owner, still on its stale stage, writes progress.
    useStagedSandboxStore
      .getState()
      .report(surface, { step: "booting", stepAt: 2_000 });
    await useStagedSandboxStore.persist.rehydrate();

    expect(readStagedSandbox(surface)?.retryRequest).toMatchObject({
      id: requestId,
      userId: "user-1",
    });
    expect(readStagedSandbox(surface)?.step).toBe("booting");
  });
});

describe("the persisted wake-proof marker read back before a POST", () => {
  const SEND_SURFACE = pendingSendSurfaceKey("proof-send");
  const KEY = "create-key-1";
  const PENDING = { wakeProofPending: true, wakeOperationId: null } as const;

  /** Main answers a read of the stage key with this record, or with none. */
  function storedRecord(record: Record<string, unknown> | null): void {
    installDesktopUndeliveredSends({
      call: (request) =>
        request.kind === "get" &&
        request.key ===
          recordMapStorageKey(
            persistKey(STORE_KEYS.stagedSandboxSend),
            SEND_SURFACE,
          )
          ? {
              kind: "value",
              value: record === null ? null : JSON.stringify(record),
              revision: 0,
            }
          : { kind: "unavailable", reason: "unexpected read" },
      onChange: () => ({ dispose: () => undefined }),
    });
  }

  afterEach(() => {
    resetUndeliveredSendsForTests();
  });

  it("is saved only when the stored record holds the key with the pending marker and no id", () => {
    storedRecord({ clientRequestId: KEY, ...PENDING });

    expect(stagedCreateKeySaved(SEND_SURFACE, KEY, PENDING)).toBe(true);
  });

  it.each([
    { name: "no record", record: null },
    { name: "another key", record: { clientRequestId: "other", ...PENDING } },
    { name: "the key without the marker", record: { clientRequestId: KEY } },
    {
      name: "an id already recorded",
      record: {
        clientRequestId: KEY,
        wakeProofPending: true,
        wakeOperationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
      },
    },
  ])(
    "is not saved when the write was refused and main holds $name",
    ({ record }) => {
      storedRecord(record);

      expect(stagedCreateKeySaved(SEND_SURFACE, KEY, PENDING)).toBe(false);
    },
  );
});

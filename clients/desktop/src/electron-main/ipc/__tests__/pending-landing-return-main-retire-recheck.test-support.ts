import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import {
  pendingSandboxSendActionId,
  pendingSandboxSendChatId,
  pendingSandboxSendMessageId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
} from "@traycer-clients/shared/undelivered-sends-operations";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import { parseJsonValue } from "../../../ipc-contracts/window-state-parsers";
import type {
  PerWindowLandingDraft,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import {
  FakeClock,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../../desktop-state/undelivered-sends-store";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { PerWindowState } from "../../windows/per-window-state";
import {
  registerPendingLandingReturnIpc,
  type PendingLandingReturnIpcEvent,
} from "../pending-landing-return-ipc";
import { PendingLandingReturnMain } from "../pending-landing-return-main";
import { dispatch, stage } from "./marked-driver-fixtures";

export const ACCOUNT = "alice";
export const WRITER = "writer";
export const OTHER = "other";
export const THIRD = "third";
export const PENDING_ID = "pending-staged";
export const REVISION = 0;
export const pendingKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[2],
  PENDING_ID,
);
export const stageKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[1],
  `${PENDING_SEND_SURFACE_PREFIX}${PENDING_ID}`,
);

export const content = parseJsonValue(MESSAGE_CONTENT);
if (content === undefined) throw new Error("Invalid test message");
export const draft: PerWindowLandingDraft = {
  id: "staged-source",
  content,
  selection: null,
  lastTouchedAt: 1,
  settings: null,
  workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
  workspaceSeedPending: false,
  closed: false,
  runSettingsKey: "original-key",
  mirrorHostId: "mirror-1",
};
export const sentLanding = {
  accountId: ACCOUNT,
  hostId: "mirror-1",
  landing: {
    storeId: "70e92a44-6a36-49cd-8253-7c612b8d72ad",
    expectedRevision: 7,
    operationId: "f2661777-1221-49d8-88f9-c99049663fb6",
    contentFingerprint: "submitted",
  },
};
/** The unissued marked send its landing left unconfirmed, naming the staged source. */
export const unconfirmed = {
  ...pendingSend({
    id: PENDING_ID,
    userId: ACCOUNT,
    epicId: "epic-1",
    dispatch: null,
    epicConfirmed: false,
    landingSource: {
      sentLanding,
      draftId: draft.id,
      windowId: WRITER,
      ownershipEpoch: null,
      clearRevision: REVISION,
    },
  }),
  taskHostId: "host-1",
  sourceMirrorHostId: draft.mirrorHostId,
};
export const unconfirmedRaw = JSON.stringify(unconfirmed);
export const confirmedRaw = JSON.stringify({
  ...unconfirmed,
  epicConfirmed: true,
});
export const returningRaw = JSON.stringify({
  ...unconfirmed,
  returnRequested: { saveInDrafts: true, destination: null },
});
export const movedRaw = JSON.stringify({ ...unconfirmed, createdAt: 1_001 });
export const newStage = {
  ...stage,
  phase: "staged",
  createdHostId: null,
  createdSandboxId: null,
  target: {
    kind: "new",
    configuration: { kind: "personal" },
    name: "sandbox",
    wakeString: null,
    shape: {
      os: "linux",
      region: "us",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      idleMinutes: 30,
      destroyAfterRestingMinutes: null,
    },
  },
};
/** The confirmed send's create, claimed by its driver and not yet answered. */
export const claim = {
  ...dispatch,
  input: {
    ...dispatch.input,
    chatId: pendingSandboxSendChatId(PENDING_ID),
    initialMessage: {
      ...dispatch.input.initialMessage,
      messageId: pendingSandboxSendMessageId(PENDING_ID),
      clientActionId: pendingSandboxSendActionId(PENDING_ID),
      sender: { type: "user", userId: ACCOUNT },
    },
  },
  delivery: {
    ...dispatch.delivery,
    chatId: pendingSandboxSendChatId(PENDING_ID),
  },
};
export const claimed = {
  ...unconfirmed,
  epicConfirmed: true,
  dispatch: claim,
  observationRequestedAt: 9_000,
};
export const claimedRaw = JSON.stringify(claimed);

class ProofDocument extends EventEmitter {
  readonly id = 1;
  readonly mainFrame = {};
  isDestroyed(): boolean {
    return false;
  }
}

type IpcHandler = (
  event: PendingLandingReturnIpcEvent,
  ...args: unknown[]
) => unknown;

/** Real desktop stores and main behind the real IPC handlers, one set per test. */
export interface World {
  preflight(): unknown;
  readonly landingSends: LandingSendStore;
  readonly store: DesktopStateStore;
  put(key: string, value: string, expected: string | null): void;
  served(key: string): string | null;
  /** An unrelated window's save: the store is dirty, then in flight, until it lands. */
  unrelated(): Promise<PerWindowStateUpdateAcknowledgement>;
  revoke(): void;
  /** The renderer's sync recheck right after main retired the source. */
  recheck(): unknown;
  confirm(token: string): unknown;
  /** The claimed send's driver asking main to prove its exact record. */
  prepareDriver(): unknown;
  /** The driver recording the receipt of its accepted create. */
  recordReceipt(token: string): unknown;
  /** The renderer releasing its active source token. */
  cancel(token: string): unknown;
  /** The renderer asking whether the unclaimed source is absent, with the same record. */
  absence(): unknown;
  /** The landing handoff through main's removal of its source: the renderer holds its token. */
  tryRemove(): Promise<unknown>;
  writeThird(row: PerWindowLandingDraft): Promise<void>;
  writeWriter(patch: PerWindowStatePatch): Promise<void>;
  removeReturnedSource(row: PerWindowLandingDraft): Promise<boolean>;
  thirdDrafts(): readonly PerWindowLandingDraft[];
  openSibling(): Promise<void>;
  closeSibling(): Promise<void>;
  reload(): Promise<World>;
  writeSibling(row: PerWindowLandingDraft): Promise<void>;
  siblingDrafts(): readonly PerWindowLandingDraft[];
  readonly removedFrom: string[];
  remove(): Promise<string>;
  /** Main's retirement of the removed source. */
  retireSource(token: string): Promise<unknown>;
  /** The landing handoff through main's removal and retirement of its source, saved. */
  retire(): Promise<string>;
  /** Record the return intent and ask main to put the message back in Drafts. */
  prepareReturn(): Promise<unknown>;
  /** The renderer committing a prepared return. */
  finishReturn(prepared: unknown): unknown;
  /** The drafts the writer's window shows. */
  drafts(): readonly PerWindowLandingDraft[];
  close(): Promise<void>;
}

export async function openWorld(
  sibling: PerWindowLandingDraft | null | "late" | "handoff",
  owner: PerWindowLandingDraft,
): Promise<World> {
  return loadWorld(
    sibling,
    owner,
    await mkdtemp(join(tmpdir(), "retire-recheck-")),
  );
}

async function loadWorld(
  sibling: PerWindowLandingDraft | null | "late" | "handoff",
  owner: PerWindowLandingDraft,
  directory: string,
): Promise<World> {
  const stageRaw = JSON.stringify({
    ...(sibling ? newStage : stage),
    userId: ACCOUNT,
  });

  const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  const session = new DesktopAuthSession();
  session.setVerified(
    {
      status: "signed-in",
      token: "synthetic-alice",
      profile: { userId: ACCOUNT, userName: "Alice", email: "a@example.test" },
      credentialVersion: 0,
    },
    session.beginSet(),
  );
  const accounts = new DesktopStateAdmissions(session);
  const options = {
    directory: join(directory, "preferences"),
    clock: systemDesktopStateClock,
    logger,
  };
  const preferences = new DesktopStateService({
    ...options,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
  });
  const store = new DesktopStateStore({
    filePath: join(directory, "desktop-windows.json"),
    logger,
  });
  await preferences.load();
  await store.load();
  store.bindClearFence(preferences);
  const windows = new PerWindowState(store);
  windows.followAccounts(accounts);
  windows.followAcceptedClear(() => preferences.publishedClearRevision());
  const landingSends = new LandingSendStore({
    ...options,
    fs: { ...nodeUndeliveredSendsFs },
    ledger: preferences,
  });
  landingSends.bindDraftAccountSession(session);
  landingSends.load();
  windows.bindDeliveredLandingDrafts(landingSends);
  await mkdir(join(directory, "undelivered"), { recursive: true });
  const undelivered = new UndeliveredSendsStore({
    directory: join(directory, "undelivered"),
    fs: nodeUndeliveredSendsFs,
    clock: new FakeClock(10_000),
    logger: new RecordingLogger(),
    ledger: {
      clearFence: () => ({ revision: REVISION, generation: 1, cutoff: 0 }),
      clearAwaitingProof: () => false,
      clearOwes: () => false,
      legacyFamilyPending: () => false,
      onChange: () => () => undefined,
    },
  });
  undelivered.load();

  const document = new ProofDocument();
  const main: PendingLandingReturnMain = new PendingLandingReturnMain(
    accounts,
    windows,
    preferences,
    undelivered,
    {
      get: () => {
        throw new Error("this send names no image");
      },
    },
    (proofDocument) => (proofDocument === document ? WRITER : null),
    () => (answer) => {
      main.invalidate(answer.changedKeys, false);
    },
  );
  const invokes = new Map<string, IpcHandler>();
  const syncs = new Map<string, IpcHandler>();
  registerPendingLandingReturnIpc(
    {
      disposeFns: [],
      windowRegistry: {
        getRecordByWebContentsId: (id) =>
          id === document.id ? { windowId: WRITER } : null,
      },
      handleInvoke: (channel, handler) => {
        invokes.set(channel, handler);
      },
      handleSync: (channel, handler) => {
        syncs.set(channel, handler);
      },
    },
    main,
  );

  const send = (
    handlers: Map<string, IpcHandler>,
    channel: string,
    payload: object,
  ): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler on ${channel}`);
    return handler(
      { sender: document, senderFrame: document.mainFrame },
      payload,
    );
  };
  const admission = () => accounts.current().admissionId;
  const unclaimed = () => ({
    pendingId: PENDING_ID,
    accountId: ACCOUNT,
    clearRevision: REVISION,
    expectedRaw: unconfirmedRaw,
    writeAdmissionId: accounts.current().writeAdmissionId ?? admission(),
  });
  const guarded = () => ({ ...unclaimed(), expectedStageRaw: stageRaw });
  const put = (key: string, value: string, expected: string | null) => {
    const { response } = undelivered.call(
      {
        kind: "write",
        clearRevision: REVISION,
        writes: [{ kind: "put", key, value, expected }],
      },
      { windowId: WRITER },
    );
    expect(response).toMatchObject({ kind: "written" });
  };

  const removedFrom: string[] = [];
  windows.on("change", ({ windowId, snapshot }) => {
    if (snapshot.landingDraftsRemoved?.includes(draft.id))
      removedFrom.push(windowId);
  });
  const bind = async (windowId: string) => {
    expect(accounts.bind(windowId, admission(), ACCOUNT, 0)).toBe(true);
    expect(
      await windows.bindLandingAccount(windowId, ACCOUNT, admission()),
    ).toBe(true);
  };
  await bind(WRITER);
  await bind(OTHER);
  const write = async (windowId: string, row: PerWindowLandingDraft) => {
    const writing = windows.update(windowId, {
      landingAdmissionId: admission(),
      landingDraftEdits: [
        { kind: "create", draft: row, clearRevision: REVISION },
      ],
    });
    await store.flush();
    await writing;
  };
  const writeSibling = (row: PerWindowLandingDraft) => write(OTHER, row);
  const writeThird = async (row: PerWindowLandingDraft) => {
    await bind(THIRD);
    await write(THIRD, row);
  };
  const writeWriter = async (patch: PerWindowStatePatch) => {
    const writing = windows.update(WRITER, {
      ...patch,
      landingAdmissionId: admission(),
    });
    await store.flush();
    await writing;
  };
  const removeReturnedSource = (row: PerWindowLandingDraft) =>
    windows.removeStagedLandingDraft(
      PENDING_ID,
      WRITER,
      ACCOUNT,
      admission(),
      REVISION,
      row,
      () => true,
    );
  const tryRemove = async (): Promise<unknown> => {
    const savingOwner = windows.update(WRITER, {
      landingAdmissionId: admission(),
      landingDraftEdits: [
        { kind: "create", draft: owner, clearRevision: REVISION },
      ],
      landingLineageEdits: [
        { kind: "link", draftId: draft.id, predecessor: "original-key" },
      ],
    });
    await store.flush();
    await savingOwner;
    if (sibling === "handoff") {
      await writeThird({
        ...draft,
        content: lagging.content,
        localContentEditId: "synced-edit",
      });
      windows.closeWindow(THIRD, [OTHER, WRITER]);
      await store.flush();
      expect(windows.get(OTHER).landingDrafts).toMatchObject([
        {
          closedOnThisDevice: true,
          localContentEdit: true,
          content: lagging.content,
        },
      ]);
    } else if (sibling && sibling !== "late") {
      await writeSibling(sibling);
      expect(windows.get(OTHER).landingDrafts).toMatchObject([sibling]);
    }
    put(pendingKey, unconfirmedRaw, null);
    put(stageKey, stageRaw, null);
    await store.flush();
    if (sibling && typeof sibling !== "string")
      expect(store.lookupPendingLandingReturn(ACCOUNT, draft.id)).toEqual({
        kind: "held",
      });
    return send(invokes, RunnerHostInvoke.pendingLandingReturnPrepare, {
      kind: "remove-source",
      ...guarded(),
      expectedSource: windows
        .get(WRITER)
        .landingDrafts.find(({ id }) => id === draft.id),
      command: null,
    });
  };
  const remove = async (): Promise<string> => {
    const removed = await tryRemove();
    expect(removed).toEqual({
      kind: "source-removed",
      token: expect.any(String),
    });
    if (
      typeof removed !== "object" ||
      removed === null ||
      !("token" in removed) ||
      typeof removed.token !== "string"
    )
      throw new Error("main refused the staged source removal");
    return removed.token;
  };
  const retireSource = async (token: string) =>
    send(invokes, RunnerHostInvoke.pendingLandingReturnPrepare, {
      kind: "retire-source",
      pendingId: PENDING_ID,
      token,
    });

  const stop = async () => {
    main.dispose();
    landingSends.dispose();
    accounts.dispose();
    await store.flush();
    await preferences.flush();
  };
  return {
    landingSends,
    writeThird,
    writeWriter,
    removeReturnedSource,
    thirdDrafts: () => windows.get(THIRD).landingDrafts,
    async reload() {
      await stop();
      return loadWorld(sibling, owner, directory);
    },
    async closeSibling() {
      windows.closeWindow(OTHER, [WRITER]);
      await store.flush();
    },
    async openSibling() {
      const opening = windows.update(OTHER, {
        landingAdmissionId: admission(),
        activeLandingDraftId: draft.id,
        landingDraftEdits: [
          {
            kind: "set",
            draftId: draft.id,
            ownershipEpoch: null,
            clearRevision: REVISION,
            fields: { closedOnThisDevice: null },
          },
        ],
      });
      await store.flush();
      await opening;
      expect(windows.get(OTHER).activeLandingDraftId).toBeNull();
    },
    store,
    put,
    served: (key: string): string | null => {
      const { response } = undelivered.call(
        { kind: "get", key },
        { windowId: WRITER },
      );
      return response.kind === "value" ? response.value : null;
    },
    unrelated: () =>
      windows.update(OTHER, {
        landingAdmissionId: admission(),
        activeRoute: "/settings",
      }),
    revoke: () => accounts.forgetWindow(WRITER),
    preflight: () =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "source-conflict",
        accountId: ACCOUNT,
        clearRevision: REVISION,
        writeAdmissionId: admission(),
        expectedSource: draft,
      }),
    recheck: () =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "source-retired",
        ...guarded(),
      }),
    confirm: (token: string) =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "confirm-source",
        token,
        ...guarded(),
      }),
    prepareDriver: () =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "prepare-driver",
        ...guarded(),
        expectedRaw: claimedRaw,
      }),
    recordReceipt: (token: string) =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "record-driver-receipt",
        pendingId: PENDING_ID,
        token,
      }),
    cancel: (token: string) =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "cancel",
        pendingId: PENDING_ID,
        token,
      }),
    absence: () =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        kind: "unclaimed-source-absence",
        ...unclaimed(),
      }),
    drafts: () => windows.get(WRITER).landingDrafts,
    prepareReturn: async () => {
      put(pendingKey, returningRaw, unconfirmedRaw);
      return send(invokes, RunnerHostInvoke.pendingLandingReturnPrepare, {
        pendingId: PENDING_ID,
        accountId: ACCOUNT,
        clearRevision: REVISION,
        expectedRaw: returningRaw,
      });
    },
    finishReturn: (prepared: unknown) =>
      send(syncs, RunnerHostSync.pendingLandingReturn, {
        ...(prepared as object),
        kind: "finish",
        pendingId: PENDING_ID,
      }),
    tryRemove,
    writeSibling,
    removedFrom,
    siblingDrafts: () => windows.get(OTHER).landingDrafts,
    remove,
    retireSource,
    async retire(): Promise<string> {
      const token = await remove();
      expect(await retireSource(token)).toEqual({ kind: "source-retired" });
      await store.flush();
      return token;
    },
    async close() {
      await stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** One world per test, closed whatever the body does. */
export function withWorld(
  body: (world: World) => Promise<void>,
): () => Promise<void> {
  return async () => {
    const world = await openWorld(null, draft);
    try {
      await body(world);
    } finally {
      await world.close();
    }
  };
}

export const mirror: PerWindowLandingDraft = {
  ...draft,
  closedOnThisDevice: true,
};
export const lagging: PerWindowLandingDraft = {
  ...mirror,
  lastTouchedAt: 0,
  content: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "fix" }] }],
  },
};

import { log } from "../../app/logger";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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
import {
  createEmptyPerWindowSnapshot,
  PerWindowState,
} from "../../windows/per-window-state";
import {
  registerPendingLandingReturnIpc,
  type PendingLandingReturnIpcEvent,
} from "../pending-landing-return-ipc";
import { PendingLandingReturnMain } from "../pending-landing-return-main";
import { dispatch, stage } from "./marked-driver-fixtures";

const ACCOUNT = "alice";
const WRITER = "writer";
const OTHER = "other";
const THIRD = "third";
const PENDING_ID = "pending-staged";
const REVISION = 0;
const pendingKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[2],
  PENDING_ID,
);
const stageKey = undeliveredSendRecordKey(
  UNDELIVERED_SEND_STORE_NAMES[1],
  `${PENDING_SEND_SURFACE_PREFIX}${PENDING_ID}`,
);

const content = parseJsonValue(MESSAGE_CONTENT);
if (content === undefined) throw new Error("Invalid test message");
const draft: PerWindowLandingDraft = {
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
const sentLanding = {
  accountId: ACCOUNT,
  hostId: "mirror-1",
  landing: {
    storeId: "70e92a44-6a36-49cd-8253-7c612b8d72ad",
    baseRevision: 7,
    expectedRevision: 7,
    operationId: "f2661777-1221-49d8-88f9-c99049663fb6",
    contentFingerprint: "submitted",
  },
};
/** The unissued marked send its landing left unconfirmed, naming the staged source. */
const unconfirmed = {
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
const unconfirmedRaw = JSON.stringify(unconfirmed);
const confirmedRaw = JSON.stringify({ ...unconfirmed, epicConfirmed: true });
const returningRaw = JSON.stringify({
  ...unconfirmed,
  returnRequested: { saveInDrafts: true, destination: null },
});
const movedRaw = JSON.stringify({ ...unconfirmed, createdAt: 1_001 });
const newStage = {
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
const claim = {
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
const claimed = {
  ...unconfirmed,
  epicConfirmed: true,
  dispatch: claim,
  observationRequestedAt: 9_000,
};
const claimedRaw = JSON.stringify(claimed);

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
interface World {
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

async function openWorld(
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
function withWorld(body: (world: World) => Promise<void>): () => Promise<void> {
  return async () => {
    const world = await openWorld(null, draft);
    try {
      await body(world);
    } finally {
      await world.close();
    }
  };
}

const mirror: PerWindowLandingDraft = { ...draft, closedOnThisDevice: true };
const lagging: PerWindowLandingDraft = {
  ...mirror,
  lastTouchedAt: 0,
  content: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "fix" }] }],
  },
};

describe("a new sandbox send in two windows", () => {
  it.each([
    ["matching", mirror],
    ["lagging", lagging],
    ["matching with newer time", { ...mirror, lastTouchedAt: 2 }],
  ] as const)(
    "retires the %s closed host mirror on the first send",
    async (_, copy) => {
      const world = await openWorld(copy, draft);
      try {
        const token = await world.remove();
        expect(world.absence()).toBe("source-absent");
        expect(await world.retireSource(token)).toEqual({
          kind: "source-retired",
        });
        await world.store.flush();
        expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
        expect(world.served(pendingKey)).toBe(confirmedRaw);
        expect(world.drafts()).toEqual([]);
        expect(world.siblingDrafts()).toEqual([]);
        expect(world.removedFrom).toEqual([OTHER]);
        expect(
          world.store.lookupPendingLandingReturn(ACCOUNT, draft.id),
        ).toEqual({ kind: "absent" });
        await world.writeSibling(copy);
        expect(world.siblingDrafts()).toEqual([]);
      } finally {
        await world.close();
      }
    },
  );

  it("keeps the staged Send's exact delete operation after restart", async () => {
    let world = await openWorld(null, draft);
    try {
      const token = await world.retire();
      expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(world.served(pendingKey)).toBe(confirmedRaw);
      world = await world.reload();
      expect(
        world.landingSends
          .view()
          ?.deliveries.find((item) => item.draftId === draft.id)?.deleteTarget,
      ).toEqual(sentLanding);
    } finally {
      await world.close();
    }
  });
  it("sweeps a host copy arriving after source removal but before acceptance", async () => {
    const world = await openWorld("late", draft);
    try {
      const token = await world.remove();
      await world.writeSibling(lagging);
      expect(world.siblingDrafts()).toEqual([]);
      expect(world.absence()).toBe("source-absent");
      expect(await world.retireSource(token)).toEqual({
        kind: "source-retired",
      });
      await world.store.flush();
      expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(world.siblingDrafts()).toEqual([]);
      expect(world.removedFrom).toEqual([OTHER]);
      expect(world.store.lookupPendingLandingReturn(ACCOUNT, draft.id)).toEqual(
        { kind: "absent" },
      );
    } finally {
      await world.close();
    }
  });

  it("removes both passive siblings before either can hand a short copy back", async () => {
    const w = await openWorld(lagging, draft);
    try {
      await w.writeThird(mirror);
      await w.remove();
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
      expect(w.removedFrom.sort()).toEqual([OTHER, THIRD]);
      await w.closeSibling();
      expect(w.drafts()).toEqual([]);
      expect(w.absence()).toBe("source-absent");
      expect(w.served(pendingKey)).toBe(unconfirmedRaw);
      expect(w.recheck()).toBe("held");
    } finally {
      await w.close();
    }
  });
  it("retires the open mirror along with passive siblings", async () => {
    const w = await openWorld(lagging, draft);
    try {
      await w.writeThird(draft);
      await w.remove();
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
      expect(w.drafts()).toEqual([]);
      expect(w.removedFrom.sort()).toEqual([OTHER, THIRD]);
    } finally {
      await w.close();
    }
  });
  it("keeps a closing acknowledged edit under its own ID through a sibling's confirmed send", async () => {
    let w = await openWorld("handoff", draft);
    try {
      const token = await w.remove();
      const copies = w.siblingDrafts();
      expect(copies).toMatchObject([
        { content: lagging.content, closedOnThisDevice: true },
      ]);
      expect(copies[0]?.id).not.toBe(draft.id);
      expect(await w.retireSource(token)).toEqual({ kind: "source-retired" });
      await w.store.flush();
      expect(w.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      w = await w.reload();
      expect(w.drafts()).toEqual([]);
      expect(w.siblingDrafts()).toEqual(copies);
    } finally {
      await w.close();
    }
  });
  it("blocks reopening and a late host list across restart until a refused create gives the full text back once", async () => {
    let w = await openWorld(lagging, draft);
    try {
      await w.remove();
      await w.openSibling();
      expect(w.siblingDrafts()).toEqual([]);
      w = await w.reload();
      expect(w.absence()).toBe("source-absent");
      await w.writeThird(lagging);
      expect(w.thirdDrafts()).toEqual([]);
      const prepared = await w.prepareReturn();
      expect(prepared).toMatchObject({ kind: "prepared" });
      expect(w.finishReturn(prepared)).toBe("committed");
      expect(w.drafts()).toMatchObject([{ content, closed: true }]);
      expect(w.drafts()[0]?.id).not.toBe(draft.id);
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
      w = await w.reload();
      const legacy = { kind: "check-drafts" as const, draftIds: [draft.id] };
      expect(w.landingSends.call(legacy, OTHER, {}).response).toEqual({
        kind: "drafts-checked",
        allowedIds: [draft.id],
      });
      expect(
        w.landingSends.call(
          { ...legacy, includeReturns: "landing-return-v1" },
          OTHER,
          {},
        ).response,
      ).toEqual({
        kind: "drafts-checked",
        allowedIds: [draft.id],
        returns: [
          {
            kind: "landing-return-v1",
            draftId: draft.id,
            hostId: sentLanding.hostId,
            storeId: sentLanding.landing.storeId,
            revision: 7,
          },
        ],
      });
    } finally {
      await w.close();
    }
  });

  it.each([
    ["another open tab", draft, draft],
    [
      "a local edit",
      { ...lagging, localContentEdit: true, localContentEditId: "other-edit" },
      draft,
    ],
    [
      "a live acknowledged edit",
      { ...lagging, localContentEditId: "synced-edit" },
      draft,
    ],
    ["a retained edit", { ...mirror, retainedEdit: true }, draft],
  ] as const)(
    "saves authored siblings and removes mirrors for %s",
    async (_, copy, owner) => {
      const world = await openWorld(copy, owner);
      try {
        await world.remove();
        expect(world.drafts()).toEqual([]);
        if (copy === draft) expect(world.siblingDrafts()).toEqual([]);
        else {
          expect(world.siblingDrafts()).toMatchObject([
            { content: copy.content, closedOnThisDevice: true },
          ]);
          expect(world.siblingDrafts()[0]?.id).not.toBe(draft.id);
        }
      } finally {
        await world.close();
      }
    },
  );
  it.each([
    ["a moved row", { ...mirror, ownershipEpoch: "another" }, draft],
    ["another host", { ...mirror, mirrorHostId: "different" }, draft],
    ["changed owner text", mirror, { ...draft, content: lagging.content }],
  ] as const)(
    "holds %s without dropping either row",
    async (_, copy, owner) => {
      const world = await openWorld(copy, owner);
      try {
        expect(await world.tryRemove()).toEqual({ kind: "held" });
        expect(world.drafts()).toMatchObject([owner]);
        expect(world.siblingDrafts()).toMatchObject([copy]);
        expect(world.served(pendingKey)).toBe(unconfirmedRaw);
      } finally {
        await world.close();
      }
    },
  );
});

describe("a first send while its window saves something else", () => {
  it(
    "still proves its own draft gone, so the create may go out and settle",
    withWorld(async (w) => {
      const token = await w.remove();
      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("source-absent");
      const saving = w.store.flush();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("source-absent");
      await saving;
      await queued;

      const again = w.unrelated();
      expect(await w.retireSource(token)).toEqual({ kind: "source-retired" });
      await again;
    }),
  );

  it(
    "gets its message back in Drafts when it is returned",
    withWorld(async (w) => {
      expect(w.cancel(await w.remove())).toBe("cancelled");
      const queued = w.unrelated();
      const prepared = await w.prepareReturn();
      expect(prepared).toEqual({
        kind: "prepared",
        token: expect.any(String),
      });
      const again = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.finishReturn(prepared)).toBe("committed");
      expect(w.drafts()).toMatchObject([{ content, closed: true }]);
      await queued;
      await again;
    }),
  );
});

describe("source retirement recheck through the real main process", () => {
  it(
    "confirms the exact record once while an unrelated window save is queued",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.recheck()).toBe("source-retired");

      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.recheck()).toBe("source-retired");
      expect(w.confirm(token)).toEqual({
        kind: "confirmed",
        token: expect.any(String),
      });
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      expect(w.confirm(token)).toBe("held");
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      await queued;
    }),
  );

  it(
    "keeps the recovering source-absence proof held through unrelated churn until the file settles",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.cancel(token)).toBe("cancelled");
      expect(w.absence()).toBe("source-absent");

      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("held");
      await queued;
      await w.store.flush();
      expect(w.absence()).toBe("source-absent");
    }),
  );

  it(
    "rechecks the retirement while an unrelated window write is in flight",
    withWorld(async (w) => {
      await w.retire();
      const queued = w.unrelated();
      // A flush starts the write synchronously: the file is in flight, not yet saved.
      const saving = w.store.flush();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.recheck()).toBe("source-retired");
      await saving;
      await queued;
    }),
  );

  const blockers: ReadonlyArray<{
    readonly name: string;
    readonly apply: (world: World) => void;
    readonly served: string;
  }> = [
    {
      name: "the pending record moved",
      apply: (world) => {
        world.put(pendingKey, movedRaw, unconfirmedRaw);
      },
      served: movedRaw,
    },
    {
      name: "the window was revoked",
      apply: (world) => {
        world.revoke();
      },
      served: unconfirmedRaw,
    },
  ];
  for (const { name, apply, served } of blockers) {
    for (const overlap of [false, true]) {
      it(
        `stays blocked once ${name} ${overlap ? "while" : "without"} an unrelated save`,
        withWorld(async (w) => {
          const token = await w.retire();
          const queued = overlap ? w.unrelated() : Promise.resolve();
          apply(w);

          expect(w.recheck()).toBe("held");
          expect(w.confirm(token)).toBe("held");
          await queued;
          await w.store.flush();
          expect(w.recheck()).toBe("held");
          expect(w.served(pendingKey)).toBe(served);
        }),
      );
    }
  }

  it(
    "stays blocked once a sibling window holds the same draft, busy and saved",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.recheck()).toBe("source-retired");

      // Written as a whole snapshot: the renderer's edit filter never sees the row.
      const saved = w.store.setWindowSnapshot(OTHER, {
        ...createEmptyPerWindowSnapshot(),
        landingDrafts: [{ ...draft, lastTouchedAt: 2 }],
      });
      expect(w.store.lookupPendingLandingReturn(ACCOUNT, draft.id)).toEqual({
        kind: "held",
      });
      expect(w.recheck()).toBe("held");

      await saved;
      await w.store.flush();
      expect(
        w.store.lookupPendingLandingReturn(ACCOUNT, draft.id),
      ).toMatchObject({ kind: "saved", windowId: OTHER });
      expect(w.recheck()).toBe("held");
      expect(w.confirm(token)).toBe("held");
      expect(w.served(pendingKey)).toBe(unconfirmedRaw);
    }),
  );
});

/** The token of a driver proof main granted. */
function driverToken(answer: unknown): string {
  expect(answer).toEqual({
    kind: "driver-ready",
    token: expect.any(String),
    state: "claimed",
  });
  if (
    typeof answer !== "object" ||
    answer === null ||
    !("token" in answer) ||
    typeof answer.token !== "string"
  )
    throw new Error("main did not prove the claimed record");
  return answer.token;
}

describe("an accepted create's receipt while another window saves", () => {
  it.each(["queued", "running"] as const)(
    "is proved and recorded with that save %s",
    async (save) => {
      await withWorld(async (w) => {
        // The landing released its source token before the driver claimed.
        expect(w.cancel(await w.retire())).toBe("cancelled");
        w.put(pendingKey, claimedRaw, unconfirmedRaw);

        const queued = w.unrelated();
        // A flush starts the write synchronously: the file is in flight.
        const saving = save === "running" ? w.store.flush() : null;
        expect(w.store.durableWindowSnapshots()).toBeNull();
        const token = driverToken(w.prepareDriver());
        const written = vi.spyOn(log, "info");
        expect(w.recordReceipt(token)).toBe("recorded");
        expect(JSON.parse(w.served(pendingKey) ?? "null")).toEqual({
          ...claimed,
          dispatch: null,
          delivery: claim.delivery,
        });
        // The renderer is blocked until the reply: nothing is written before it.
        expect(written).not.toHaveBeenCalledWith(
          "[sandbox-delivery] receipt write",
          expect.anything(),
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(written).toHaveBeenCalledWith(
          "[sandbox-delivery] receipt write",
          {
            // This fixture uses a non-UUID pending id, which stays out of the log.
            receiptWriteMs: expect.any(Number),
            recorded: "recorded",
          },
        );
        written.mockRestore();
        await saving;
        await queued;
      })();
    },
  );
});

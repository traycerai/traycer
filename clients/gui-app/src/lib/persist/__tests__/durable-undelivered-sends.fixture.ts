/// <reference types="node" />
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatMessageDeliveryState } from "@traycer/protocol/host/agent/gui/message-delivery";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
  type WriteAtEnd,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSendDispatch } from "@/stores/sandboxes/pending-sandbox-send-store";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

// What Clear local app state reaches beyond the stores under test, as the
// wipe suite stubs it.
vi.mock("@/lib/windows/per-window-projection-debounce", () => ({
  drainActiveDesktopPerWindowProjection: () => Promise.resolve(),
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", async () => ({
  ...(
    await import("@/lib/registries/test-support/session-controller-load-stubs")
  ).DESKTOP_TABS_PERSISTENCE_LOAD_STUBS,
  drainDesktopTabsPersistence: () => Promise.resolve(),
}));
vi.mock("@/lib/tab-recovery/history", () => ({
  resetTabRecoveryHistory: () => Promise.resolve(),
}));
vi.mock("@/stores/epics/canvas/canvas-browser-storage", () => ({
  CANVAS_BROWSER_DB_NAME: "traycer-gui-app:epic-canvas",
  retireCanvasBrowserStorage: () => Promise.resolve(),
}));
vi.mock("@/lib/appearance/appearance-cache", () => ({
  APPEARANCE_DB_NAME: "traycer-gui-app:appearance",
  clearAppearanceCache: () => Promise.resolve(),
}));

export const USER = "user-1";
export const SENDS = "traycer-gui-app:pending-sandbox-sends";
export const STAGES = "traycer-gui-app:staged-sandbox-sends";
export const HANDOFFS = "traycer-gui-app:initial-chat-handoffs";
export const SANDBOX_HOST = "host-sbx";
export const COMPOSER_SURFACE = "landing:draft-1";
export const HASH = "a".repeat(64);

export const TARGET: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "api-refactor",
  wakeString: null,
};

export const IMAGE_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "imageAttachment", attrs: { id: "image-1", hash: HASH } }],
};

/** One renderer: its own module graph, reaching main through its own bridge. */
interface SendsWindow {
  readonly pending: typeof import("@/stores/sandboxes/pending-sandbox-send-store");
  readonly staged: typeof import("@/stores/composer/staged-sandbox-store");
  readonly handoffs: typeof import("@/stores/epics/initial-chat-handoff-store");
  readonly handing: typeof import("@/lib/sandboxes/pending-sandbox-send");
  readonly ownership: typeof import("@/lib/sandboxes/pending-sandbox-send-ownership");
  readonly budget: typeof import("@/lib/composer/landing-image-budget");
  readonly preferences: typeof import("@/lib/persist/preference-storage");
  readonly wipe: typeof import("@/lib/persist/wipe");
}

export async function openWindow(
  main: UndeliveredSendsTestMain,
  windowId: string,
): Promise<SendsWindow> {
  vi.resetModules();
  const port = await import("@/lib/persist/undelivered-sends-port");
  // The desktop entry installs the channel, and hands main what an earlier
  // build kept in Local Storage, before the app's stores load.
  port.installDesktopUndeliveredSends(main.bridgeFor(windowId));
  const { importLegacyLocalStorage } =
    await import("@/lib/persist/desktop-draft-import");
  await importLegacyLocalStorage(
    { importLegacy: (request) => main.service.importLegacy(request) },
    window.localStorage,
  );
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: "one", email: "one@example.com" },
    contextMetadata: { userId: USER, username: "one" },
  });
  return {
    pending: await import("@/stores/sandboxes/pending-sandbox-send-store"),
    staged: await import("@/stores/composer/staged-sandbox-store"),
    handoffs: await import("@/stores/epics/initial-chat-handoff-store"),
    handing: await import("@/lib/sandboxes/pending-sandbox-send"),
    ownership: await import("@/lib/sandboxes/pending-sandbox-send-ownership"),
    budget: await import("@/lib/composer/landing-image-budget"),
    preferences: await import("@/lib/persist/preference-storage"),
    wipe: await import("@/lib/persist/wipe"),
  };
}

/** A composer's staged create handed to its task, as Send does it. */
export function handSend(
  window: SendsWindow,
  content: JsonContent,
  epicConfirmed: boolean,
  now: number,
): string | null {
  window.staged.useStagedSandboxStore
    .getState()
    .stage(COMPOSER_SURFACE, TARGET);
  return window.handing.handPendingSandboxSend({
    fromSurfaceKey: COMPOSER_SURFACE,
    epicId: "epic-1",
    request: { kind: "chat", parentId: null, placement: null },
    content,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed,
    now,
  });
}

/** The create ran: its sandbox exists and the stage is ready to deliver. */
export function created(window: SendsWindow, id: string): string | null {
  const surface = window.pending.pendingSendSurfaceKey(id);
  const store = window.staged.useStagedSandboxStore.getState();
  const key = store.begin(surface, false, 1_000, false);
  store.report(surface, {
    phase: "handoff",
    createdSandboxId: "sbx-1",
    createdHostId: SANDBOX_HOST,
  });
  return key;
}

export function dispatchFor(chatId: string): PendingSandboxSendDispatch {
  return {
    input: {
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      parentId: null,
      title: "",
      chatId,
      workspaceMode: "folderless",
      worktreeIntent: null,
      settings: PICKED_SETTINGS,
      initialMessage: null,
    },
    status: "sending",
    delivery: {
      chatId,
      hostId: SANDBOX_HOST,
      sandboxId: "sbx-1",
      readySeconds: 1,
    },
  };
}

export async function claim(
  window: SendsWindow,
  id: string,
  chatId: string,
): Promise<boolean> {
  const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
  await ownership.ready;
  try {
    return window.pending.usePendingSandboxSendStore
      .getState()
      .beginDispatch(id, dispatchFor(chatId));
  } finally {
    ownership.release();
  }
}

/** A new chat's first message, registered before its create is sent. */
export function handoffFor(
  epicId: string,
  action: string,
): Parameters<SendsWindow["handoffs"]["registerInitialChatHandoff"]>[0] {
  return {
    hostId: "host-a",
    userId: USER,
    epicId,
    chatId: `chat-${action}`,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: `message-${action}`,
    clientActionId: action,
    createdAt: 1,
  };
}

/** A chat session on an open connection, for a mounted handoff driver. */
export async function openDriverSession(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly sent: ChatSubscribeClientFrame[];
  readonly deliveryMessageId: string;
  readonly deliveryState: ChatMessageDeliveryState;
}) {
  const chatStore = await import("@/stores/chats/chat-session-store");
  const env =
    await import("@/stores/chats/test-support/chat-store-test-environment");
  const flush = await import("@/stores/chats/stream-flush-coordinator");
  const handle = chatStore.createChatSessionStore({
    environment: env.CHAT_STORE_TEST_ENVIRONMENT,
    hostId: input.hostId,
    epicId: input.epicId,
    chatId: input.chatId,
    userId: USER,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: flush.IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: (frame) => {
        input.sent.push(frame);
      },
      sameTurnSteeringProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  handle.store.setState({
    connectionStatus: "open",
    snapshotLoaded: true,
    steerProtocolSupported: true,
    access: { role: "owner", ownerUserId: USER, canAct: true },
    chatRole: { kind: "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
    accessVerdictEpoch: handle.store.getState().connectionEpoch,
    chat: {
      id: input.chatId,
      parentId: null,
      userId: USER,
      hostId: input.hostId,
      title: "Opening Chat",
      createdAt: 1,
      updatedAt: 1,
      isTitleEditedByUser: false,
      settings: null,
      activeSessionChain: null,
      claudePendingWakes: [],
      archivedAt: null,
      pinnedUserProviderHandle: null,
    },
    messageDelivery: {
      messageId: input.deliveryMessageId,
      revision: 1,
      worktreeIntent: null,
      state: input.deliveryState,
    },
  });
  return handle;
}

export function recordKey(name: string, id: string): string {
  return `${name}:records:${encodeURIComponent(id)}`;
}

export function seedLegacyHandoff(): string {
  const id = `${USER}\x1fepic-legacy`;
  localStorage.setItem(
    HANDOFFS,
    JSON.stringify({
      version: 4,
      state: {
        handoffs: {
          [id]: {
            ...handoffFor("epic-legacy", "legacy"),
            key: id,
            status: "pending",
            failureReason: null,
            updatedAt: 1,
          },
        },
      },
    }),
  );
  return id;
}

export function stored(
  main: UndeliveredSendsTestMain,
  name: string,
  id: string,
): Record<string, unknown> | null {
  const raw = main.read(recordKey(name, id));
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed))
    : null;
}

/** Node's file calls; a test can fail the next write or every read. */
export class SwitchableFs implements UndeliveredSendsFs {
  failWrites = false;
  failRead = false;
  readonly rejectedWriteData: string[] = [];

  readFile(path: string): string {
    if (this.failRead) throw Object.assign(new Error("EIO"), { code: "EIO" });
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.failWrites) {
      this.rejectedWriteData.push(data);
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    }
    nodeUndeliveredSendsFs.writeFile(path, data);
  }

  writeUnforced(path: string, data: string): void {
    nodeUndeliveredSendsFs.writeUnforced(path, data);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    nodeUndeliveredSendsFs.writeAt(path, at, data, end);
  }

  rename(from: string, to: string): void {
    nodeUndeliveredSendsFs.rename(from, to);
  }

  syncDirectory(path: string): void {
    nodeUndeliveredSendsFs.syncDirectory(path);
  }

  unlink(path: string): void {
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
  }

  readdir(path: string): readonly string[] {
    return nodeUndeliveredSendsFs.readdir(path);
  }
}

const mains: UndeliveredSendsTestMain[] = [];

export function prepareLegacyImportRetry() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const swept = Promise.withResolvers<void>();
  const removeItem = localStorage.removeItem.bind(localStorage);
  const remove = vi
    .spyOn(Storage.prototype, "removeItem")
    .mockImplementation((key) => {
      removeItem(key);
      if (key === HANDOFFS) swept.resolve();
    });
  onTestFinished(() => {
    remove.mockRestore();
    vi.useRealTimers();
  });
  return {
    remove,
    async finish(): Promise<void> {
      await vi.advanceTimersByTimeAsync(1_000);
      await swept.promise;
    },
  };
}

export async function start(
  directory: string | null,
  fs: UndeliveredSendsFs,
): Promise<UndeliveredSendsTestMain> {
  const main = await UndeliveredSendsTestMain.start(directory, fs);
  mains.push(main);
  return main;
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, reload: vi.fn() },
  });
});

afterEach(async () => {
  const folders = new Set(mains.map((main) => main.directory));
  for (const main of mains.splice(0)) await main.close();
  for (const folder of folders) {
    await rm(folder, { recursive: true, force: true });
  }
});

/** The preference bridge a window opens, on the same service as the sends. */
export function connect(
  main: UndeliveredSendsTestMain,
): DesktopStateTestBridge {
  const session = new DesktopStateTestAuthSession();
  const admissions = new DesktopStateAdmissions(session);
  const bridge = new DesktopStateTestBridge(
    main.service,
    admissions,
    "sends-window",
    false,
  );
  const stop = main.service.onChange((change) => {
    if (change.kind === "cleared") admissions.renew(change.revision);
    bridge.receive(change);
  });
  main.disposeFns.push(() => {
    stop();
    bridge.close();
    admissions.dispose();
  });
  return bridge;
}

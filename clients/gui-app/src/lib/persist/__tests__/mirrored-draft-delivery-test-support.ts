import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/schemas";
import {
  chatDraftKey,
  scopedComposerDraftKey,
} from "@/lib/drafts/chat-draft-address";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import type { LandingSendsBridge } from "@/lib/persist/landing-sends-port";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  ManualSendsClock,
  type UndeliveredSendsTestMain,
} from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

export const identity = {
  epicId: "task",
  chatId: "chat",
  hostId: "host-a",
  snapshotHostId: "host-a",
  userId: "account-a",
};
export const address = { epicId: identity.epicId, chatId: identity.chatId };
export const base = { hasBinaryPayload: false as const, ...address };
export const target = { hostId: identity.hostId, accountId: identity.userId };
export const durableChatKey = scopedComposerDraftKey(
  target.accountId,
  chatDraftKey(address),
);

export function composerDoc(text: string) {
  return {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text }],
      },
    ],
  };
}

export interface Renderer {
  readonly landingSends: LandingSendsBridge;
  readonly session: import("@/stores/chats/__tests__/chat-session-test-support").LegacyChatSessionHarness;
  readonly chat: typeof import("@/stores/chats/__tests__/chat-session-test-support");
  readonly port: typeof import("@/lib/persist/landing-sends-port");
  readonly composer: typeof import("@/stores/composer/composer-draft-store");
  readonly interview: typeof import("@/stores/composer/interview-draft-store");
  readonly landingDrafts: typeof import("@/stores/home/landing-draft-store");
  readonly mirror: typeof import("@/lib/drafts/draft-mirror-coordinator");
}

export function createMirroredDraftDeliveryHarness() {
  const cleanup: Array<() => void> = [];
  const harness = {
    preferences: null as DesktopStateTestMain | null,
    retirements: null as LandingSendsTestMain | null,
    cleanup,
    openRenderer,
    openRendererForAccount,
    openRendererBeforeSnapshot,
    alignRendererLaunchTime,
    start,
  };
  afterEach(async () => {
    for (const dispose of cleanup.splice(0).reverse()) dispose();
    await harness.retirements?.close();
    await harness.preferences?.close();
    harness.retirements = null;
    harness.preferences = null;
  });

  function alignRendererLaunchTime(clock: ManualSendsClock): void {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock.now());
    cleanup.push(() => vi.useRealTimers());
  }

  async function openRenderer(
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
  ): Promise<Renderer> {
    return openRendererForAccount(main, ledger, windowId, target.accountId);
  }

  async function openRendererForAccount(
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
    accountId: string,
  ): Promise<Renderer> {
    const opened = await openRendererBeforeSnapshotForAccount({
      main,
      ledger,
      windowId,
      sends: null,
      accountId,
    });
    opened.chat.emitLegacySnapshot(
      opened.session.callbacks(),
      { ...identity, userId: accountId },
      {
        pendingFallback: undefined,
        pendingReturn: undefined,
      },
    );
    return opened;
  }

  async function openRendererBeforeSnapshot(
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
    sends: UndeliveredSendsTestMain | null,
  ): Promise<Renderer> {
    return openRendererBeforeSnapshotForAccount({
      main,
      ledger,
      windowId,
      sends,
      accountId: target.accountId,
    });
  }

  async function openRendererBeforeSnapshotForAccount(input: {
    readonly main: DesktopStateTestMain;
    readonly ledger: LandingSendsTestMain;
    readonly windowId: string;
    readonly sends: UndeliveredSendsTestMain | null;
    readonly accountId: string;
  }): Promise<Renderer> {
    const { main, ledger, windowId, sends, accountId } = input;
    const userName = accountId === target.accountId ? "tester" : accountId;
    const email =
      accountId === target.accountId
        ? "tester@example.test"
        : `${accountId}@example.test`;
    await launchDesktopDraftWindow(main, windowId, null);
    if (sends !== null) {
      const { installDesktopUndeliveredSends } =
        await import("@/lib/persist/undelivered-sends-port");
      installDesktopUndeliveredSends(sends.bridgeFor(windowId));
    }
    const port = await import("@/lib/persist/landing-sends-port");
    const { landingSends } = ledger.openWindow(windowId);
    port.installDesktopLandingSends(landingSends);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: accountId, username: userName },
      profile: {
        userId: accountId,
        userName,
        email,
      },
    });
    const chat =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const session = chat.createLegacyChatSessionHarness({
      ...identity,
      userId: accountId,
    });
    cleanup.push(() => session.handle.dispose());
    return {
      landingSends,
      session,
      chat,
      port,
      composer: await import("@/stores/composer/composer-draft-store"),
      interview: await import("@/stores/composer/interview-draft-store"),
      landingDrafts: await import("@/stores/home/landing-draft-store"),
      mirror: await import("@/lib/drafts/draft-mirror-coordinator"),
    };
  }

  async function start() {
    window.localStorage.clear();
    const main = await DesktopStateTestMain.create();
    harness.preferences = main;
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = ledger;
    return { main, ledger, renderer: await openRenderer(main, ledger, "w1") };
  }

  return harness;
}

export function dispatchCaptured(first: Renderer) {
  const dispatched = first.session.handle.store.getState().sendMessage({
    content: MESSAGE_CONTENT,
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
      ...first.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  if (dispatched === null) throw new Error("expected a chat send");
  return dispatched.messageId;
}

/** The host withdraws the opening `messageId` before it started, handing `restore` back. */
export function withdrawOpening(
  renderer: Renderer,
  messageId: string,
  restore: JsonContent,
): void {
  renderer.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "withdrawn",
        code: "MESSAGE_START_INTERRUPTED",
        reason: "The opening message was not sent. Retry when ready.",
        missingHashes: [],
        restore: { content: restore },
        restoreClaimed: false,
      },
      worktreeIntent: null,
    },
  });
}

/** The host's `setup.failed` for `messageId`, in a workspace. */
export function setupFailedEvent(messageId: string): ChatEvent {
  return {
    eventId: `setup-failed-${messageId}`,
    type: "setup.failed",
    timestamp: 5,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "error",
    metadata: { workspacePath: "/repo", setupExitCode: 2 },
  };
}

export function holdComposerProjections(
  main: DesktopStateTestMain,
  windowId: string,
) {
  const pending: Array<() => void> = [];
  let holding = false;
  const open = main.openWindow.bind(main);
  const spy = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const bridge = open(id);
    if (id !== windowId) return bridge;
    const receive = bridge.receive.bind(bridge);
    bridge.receive = (change) => {
      if (
        holding &&
        change.kind === "record" &&
        change.id.key === "traycer-gui-app:composer-drafts-by-task"
      ) {
        pending.push(() => receive(change));
        return;
      }
      receive(change);
    };
    return bridge;
  });
  return {
    hold(): void {
      holding = true;
    },
    count(): number {
      return pending.length;
    },
    deliver(count: number): void {
      for (const apply of pending.splice(0, count)) apply();
    },
    release(): void {
      holding = false;
      spy.mockRestore();
      for (const apply of pending.splice(0)) apply();
    },
  };
}

/**
 * A host session for `hostId` on `renderer`'s mirror that lists nothing, echoes
 * each upsert at one revision above the last it gave that id, and deletes. The
 * returned `emitDelete` is the stream's delete frame.
 */
export function mountEchoHost(renderer: Renderer, hostId: string) {
  const deletes: string[] = [];
  const upserts: DraftWrite[] = [];
  const revisions = new Map<string, number>();
  const subscribed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(() => {
    subscribed.resolve();
  });
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        if (method === "drafts.upsert") {
          const write = (params as { draft: DraftWrite }).draft;
          upserts.push(write);
          const revision = (revisions.get(write.draftId) ?? 0) + 1;
          revisions.set(write.draftId, revision);
          const document: DraftDocument = {
            ...write,
            ownerHostId: hostId,
            origin: "own",
            adoption: { state: "adopted", hostId },
            publication: {
              status: "unpublished",
              lastPublishedAt: null,
              publishedRevision: null,
              halted: null,
            },
            revision,
          };
          return Promise.resolve({ draft: document });
        }
        if (method === "drafts.delete") {
          deletes.push((params as { draftId: string }).draftId);
          return Promise.resolve({ deleted: true });
        }
        return Promise.reject(new Error(`unexpected ${String(method)}`));
      },
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return {
    session,
    upserts,
    deletes,
    subscribed: subscribed.promise,
    emitDelete: (draftId: string, revision: number) => {
      revisions.set(draftId, revision);
      stream.emitFrame({
        kind: "delete",
        hasBinaryPayload: false,
        storeSeq: revision + 10,
        draftId,
        revision,
      });
    },
  };
}

export function parkComposerProjection(
  main: DesktopStateTestMain,
  windowId: string,
) {
  const held = holdComposerProjections(main, windowId);
  held.hold();
  return () => held.release();
}

/**
 * Makes main publish an authoritative projection of the drafts record to every
 * other window: a second window authors an edit of an unrelated chat's draft.
 * Nothing about the slot the caller restores into changes.
 */
export async function publishDraftProjection(
  harness: {
    openRenderer: (
      main: DesktopStateTestMain,
      ledger: LandingSendsTestMain,
      windowId: string,
    ) => Promise<Renderer>;
  },
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<void> {
  const other = await harness.openRenderer(main, ledger, windowId);
  const elsewhere = { epicId: identity.epicId, chatId: "unrelated-chat" };
  other.composer.useComposerDraftStore
    .getState()
    .replaceDraft(elsewhere, composerDoc("unrelated"), null);
  other.composer.recordComposerAuthoredEdit(elsewhere);
  await main.flush();
}

export interface SavedComposerState {
  readonly drafts: Record<string, string | undefined>;
  readonly draftSlotsByAddress: Record<
    string,
    { draftId: string; used: boolean; released?: boolean } | undefined
  >;
}

/** The composer record state main has saved, once main has written what it holds. */
export async function savedComposerState(main: {
  flush: () => Promise<void>;
  directory: string;
}): Promise<SavedComposerState> {
  await main.flush();
  const record = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ) as { body: { state: SavedComposerState } };
  return record.body.state;
}

/** The lease main's saved composer record holds for the test's chat. */
export async function savedLease(
  main: Parameters<typeof savedComposerState>[0],
) {
  return (await savedComposerState(main)).draftSlotsByAddress[durableChatKey];
}

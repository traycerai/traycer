import { afterEach, vi } from "vitest";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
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
    const opened = await openRendererBeforeSnapshot(
      main,
      ledger,
      windowId,
      null,
    );
    opened.chat.emitLegacySnapshot(opened.session.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    return opened;
  }

  async function openRendererBeforeSnapshot(
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
    sends: UndeliveredSendsTestMain | null,
  ): Promise<Renderer> {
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
      contextMetadata: { userId: target.accountId, username: "tester" },
      profile: {
        userId: target.accountId,
        userName: "tester",
        email: "tester@example.test",
      },
    });
    const chat =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const session = chat.createLegacyChatSessionHarness(identity);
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
  return mountSharedEchoHost(renderer, hostId, null);
}

export function mountSharedEchoHost(
  renderer: Renderer,
  hostId: string,
  live: Map<string, DraftDocument> | null,
) {
  let pause: ((signal: AbortSignal) => Promise<void>) | null = null;
  const deletes: string[] = [];
  const retracts: string[] = [];
  const upserts: DraftWrite[] = [];
  const revisions = new Map<string, number>();
  const subscribed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(() => {
    subscribed.resolve();
  });
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (
        method: string,
        params: unknown,
        options: { signal: AbortSignal },
      ) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: live === null ? [] : [...live.values()],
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
          if (pause !== null) {
            const wait = pause;
            pause = null;
            return wait(options.signal).then(() => {
              live?.set(write.draftId, document);
              return { draft: document };
            });
          }
          live?.set(write.draftId, document);
          return Promise.resolve({ draft: document });
        }
        if (method === "drafts.retract") {
          const { draftId } = params as { draftId: string };
          retracts.push(draftId);
          return Promise.resolve({ retracted: false });
        }
        if (method === "drafts.delete") {
          const { draftId } = params as { draftId: string };
          deletes.push(draftId);
          return Promise.resolve({ deleted: live?.delete(draftId) ?? true });
        }
        return Promise.reject(new Error(`unexpected ${String(method)}`));
      },
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return {
    session,
    parkUpsert() {
      const sent = Promise.withResolvers<AbortSignal>();
      const reply = Promise.withResolvers<void>();
      pause = (signal) => {
        sent.resolve(signal);
        signal.addEventListener("abort", () => reply.reject(signal.reason), {
          once: true,
        });
        return reply.promise;
      };
      return { sent: sent.promise, finish: reply.resolve };
    },
    upserts,
    deletes,
    retracts,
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

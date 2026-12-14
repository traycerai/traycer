/**
 * A live chat body mounted for one tile occurrence, as the #4406 chip, route and
 * focus tests need it: a real session held by the registry or a pane, its
 * baseline committed on an open connection, the serving lease ready, and the
 * real `useChatTileLiveSurface` publishing what the body shows.
 */
import { onTestFinished } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  readChatOpenExpectation,
  subscribeChatOpenExpectations,
} from "@/lib/chats/chat-open-expectations";
import {
  type ChatTileOpening,
  useChatTileCopySurface,
  useChatTileLiveSurface,
} from "@/lib/chats/chat-tile-surface-owner";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  hasActiveTestSelectionAuthority,
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";

let authority: SelectionAuthorityFixture | null = null;
const fleetHosts = new Set<string>();

function remoteComputer(hostId: string) {
  return {
    hostId,
    kind: "remote",
    teamOwned: false,
    route: "relay",
  } as const;
}

/**
 * The selection authority serving `hostId` with a ready lease, driven through
 * the engine's own fixture. The authority lives for one test.
 */
export function readyHost(hostId: string): SelectionAuthorityFixture {
  if (!hasActiveTestSelectionAuthority() || authority === null) {
    fleetHosts.clear();
    fleetHosts.add(hostId);
    authority = mountTestSelectionAuthority({
      hosts: [remoteComputer(hostId)],
      readyComputers: [hostId],
    });
    return authority;
  }
  if (!fleetHosts.has(hostId)) {
    fleetHosts.add(hostId);
    authority.publishFleet(
      [...fleetHosts].map((id) => remoteComputer(id)),
      null,
    );
    authority.connectComputer(hostId);
  }
  return authority;
}

export interface MountedLiveSurface {
  /** Ends the body's life: its surface is retracted. */
  readonly unmount: () => void;
}

function scopeKeyUnder(token: string | null): string {
  return `scope\u0000${token ?? "no-expectation"}`;
}

/**
 * `viewerUserId` must be the signed-in user. The session is built under the
 * expectation held at the address when it mounts and, as the registry does,
 * rebuilt under whichever token is held after that: the filing's own scan reads
 * the session as it stood, and every later read finds it rebuilt. A bound
 * opening stays pinned to the supplied token for its entire mount.
 */
export function mountLiveSurface(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerTag: string | undefined;
  readonly shownOwnerUserId: string;
  readonly viewerUserId: string;
  readonly opening?: ChatTileOpening;
}): MountedLiveSurface {
  const { epicId, chatId, hostId, instanceId } = args;
  const address = { chatId, tileInstanceId: instanceId };
  const registry = __getChatSessionRegistryForTests();
  readyHost(hostId);
  const heldToken = (): string | null =>
    readChatOpenExpectation({ epicId, chatId, hostId })?.token ?? null;

  let token = heldToken();
  let view: { readonly unmount: () => void } | null = null;
  function mountUnder(builtUnder: string | null): void {
    view?.unmount();
    const built = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId,
      servingHostId: hostId,
      epicId,
      chatId,
      userId: args.viewerUserId,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        close: () => undefined,
      }),
    });
    const handle =
      args.opening !== undefined
        ? built
        : registry.acquire(
            {
              epicId,
              chatId,
              hostId,
              scopeKey: scopeKeyUnder(builtUnder),
              tileInstanceId: instanceId,
            },
            () => built,
          );
    act(() => {
      handle.store.setState({
        connectionStatus: "open",
        snapshotLoaded: true,
        connectionEpoch: 1,
        transcriptBaselineEpoch: 1,
        access: {
          role: "owner",
          ownerUserId: args.shownOwnerUserId,
          canAct: false,
        },
      });
    });
    const body = renderHook(() => {
      useChatTileLiveSurface({
        epicId,
        chatId,
        hostId,
        instanceId,
        ownerTag: args.ownerTag,
        handle,
        address,
        ...(args.opening === undefined ? {} : { opening: args.opening }),
      });
    });
    view = {
      unmount: () => {
        body.unmount();
        if (args.opening !== undefined) handle.dispose();
      },
    };
  }
  mountUnder(token);
  let unmounted = false;
  const stopFollowing = subscribeChatOpenExpectations(() => {
    if (args.opening !== undefined) return;
    const next = heldToken();
    if (next === token) return;
    token = next;
    // A filing made while React is rendering (a route callback) cannot start a
    // root of its own: the rebuild then lands in the microtask that follows.
    try {
      mountUnder(next);
    } catch {
      queueMicrotask(() => {
        if (!unmounted && token === next) mountUnder(next);
      });
    }
  });
  const unmount = (): void => {
    unmounted = true;
    stopFollowing();
    view?.unmount();
    view = null;
  };
  onTestFinished(() => {
    unmount();
    registry.disposeForEpic(epicId);
  });
  return { unmount };
}

/** The tab body renders `ref`, a published copy, in place of the chat tile `instanceId`. */
export function mountCopySurface(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerTag: string | undefined;
  readonly ref: PublishedChatTileRef;
}): MountedLiveSurface {
  const view = renderHook(() => {
    useChatTileCopySurface({ ...args, hidden: false, enabled: true });
  });
  onTestFinished(() => {
    view.unmount();
  });
  return { unmount: view.unmount };
}

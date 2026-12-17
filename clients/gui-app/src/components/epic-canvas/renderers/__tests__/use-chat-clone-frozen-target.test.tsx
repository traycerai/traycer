import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatCloneOnHostSwitch } from "../use-chat-clone-on-host-switch";
import { PeerMessenger } from "./peer-messenger-test-support";

/**
 * The clone's create goes through the REAL create mutation over a messenger
 * that answers per computer. The effective computer moves between the fork
 * attempt and the settings-only retry; the retry must still go to the computer
 * Clone was pressed for, and not be refused before it is sent. A test that
 * mocks the mutation cannot see either.
 */

interface Mocks {
  readonly effectiveHostId: { current: string };
  readonly spine: { current: HostClient<HostRpcRegistry> | null };
}

const mocks = vi.hoisted((): Mocks => ({
  effectiveHostId: { current: "target-host" },
  spine: { current: null },
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    directory: DIRECTORY,
    hostClient: mocks.spine.current,
  }),
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mocks.effectiveHostId.current,
  useDerivedEffectiveHostId: () => mocks.effectiveHostId.current,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null || mocks.spine.current === null
      ? null
      : mocks.spine.current.createRequesterForHostId(hostId),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const SOURCE_HOST = "source-host";
const TARGET_HOST = "target-host";
const MOVED_TO_HOST = "moved-to-host";

function hostEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: MINIMUM_HOST_VERSION,
    transportDialability: "dialable",
  };
}
const KNOWN_HOSTS = [SOURCE_HOST, TARGET_HOST, MOVED_TO_HOST].map(hostEntry);

const DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  getLocalHostId: () => null,
  list: () => Promise.resolve(KNOWN_HOSTS),
  findById: (hostId: string) =>
    KNOWN_HOSTS.find((entry) => entry.hostId === hostId) ?? null,
  refresh: () => Promise.resolve(KNOWN_HOSTS),
  refreshForEra: () => Promise.resolve(KNOWN_HOSTS),
  invalidateInFlightRefresh: () => undefined,
};

interface ReachedCreate {
  readonly hostId: string;
  readonly forked: boolean;
}

/** Every create request each computer was sent, and a promise for the
 *  settings-only retry reaching the computer Clone was pressed for. */
function installComputers(): {
  readonly created: ReachedCreate[];
  readonly retryReachedTarget: Promise<void>;
} {
  const created: ReachedCreate[] = [];
  let retryReached: () => void = () => undefined;
  const retryReachedTarget = new Promise<void>((resolve) => {
    retryReached = resolve;
  });
  const messenger = new PeerMessenger();
  for (const hostId of [TARGET_HOST, MOVED_TO_HOST]) {
    messenger.addPeer(
      hostId,
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `req-${hostId}`,
        handlers: {
          "epic.createChat": (request) => {
            const forked = (request.forkSource ?? null) !== null;
            created.push({ hostId, forked });
            if (forked) {
              throw new HostRpcError({
                code: "E_FORK_CHECKPOINT_UNAVAILABLE",
                message: "no assistant checkpoint yet",
                requestId: "req-fork",
                method: "epic.createChat",
                fatalDetails: null,
              });
            }
            if (hostId === TARGET_HOST) retryReached();
            return { chatId: "cloned-chat" };
          },
        },
      }),
    );
  }
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) => DIRECTORY.findById(hostId),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  mocks.spine.current = spine;
  return { created, retryReachedTarget };
}

let queryClient = createAppQueryClient();

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = createAppQueryClient();
  mocks.effectiveHostId.current = TARGET_HOST;
  useAuthStore.setState({
    contextMetadata: { userId: "viewer-1", username: "viewer-1" },
  });
});

afterEach(() => {
  cleanup();
  mocks.spine.current = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a clone whose effective computer moves between the fork attempt and the retry", () => {
  it("sends the retry to the computer Clone was pressed for, through the real create mutation, and is not refused before it is sent", async () => {
    const { created, retryReachedTarget } = installComputers();
    const rendered = renderHook(
      () =>
        useChatCloneOnHostSwitch({
          epicId: EPIC_ID,
          tabId: "tab-1",
          chatId: CHAT_ID,
          sourceHostId: SOURCE_HOST,
          askSourceComputer: false,
          documentSettings: null,
          sourceTitle: "",
          sourceOwnerUserId: "user-1",
        }),
      { wrapper: Wrapper },
    );

    act(() => {
      rendered.result.current.clone();
    });
    // The app's effective computer moves while the fork attempt is out.
    mocks.effectiveHostId.current = MOVED_TO_HOST;
    rendered.rerender();
    await retryReachedTarget;

    expect(created).toEqual([
      { hostId: TARGET_HOST, forked: true },
      { hostId: TARGET_HOST, forked: false },
    ]);
  });
});

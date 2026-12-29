import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRunSettingsOverrideValues } from "@traycer/protocol/host/epic/unary-schemas";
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

vi.mock("@/hooks/epic/use-chat-target-attachment", () => ({
  useChatTargetAttachment: () => null,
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
const VIEWER = AUTHENTICATED_USER_FIXTURE_ID;
const STALE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "stale-model",
  permissionMode: "full_access",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
let sourceOnline = true;

function contextFor(userId: string) {
  const base = createAuthenticatedUserFixture(undefined);
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "tok-1",
    user: createAuthenticatedUserFixture({
      user: { ...base.user, id: userId },
    }),
  });
}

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
    hostId === SOURCE_HOST && !sourceOnline
      ? null
      : (KNOWN_HOSTS.find((entry) => entry.hostId === hostId) ?? null),
  refresh: () => Promise.resolve(KNOWN_HOSTS),
  awaitsFirstListing: () => false,
  refreshForEra: () => Promise.resolve(KNOWN_HOSTS),
  invalidateInFlightRefresh: () => undefined,
};

interface ReachedCreate {
  readonly hostId: string;
  readonly forked: boolean;
  readonly settings: ChatRunSettingsOverrideValues | null;
}

/** Every create request each computer was sent, and a promise for the
 *  settings-only retry reaching the computer Clone was pressed for. */
function installComputers(deferCatalog: boolean): {
  readonly created: ReachedCreate[];
  readonly retryReachedTarget: Promise<void>;
  readonly catalogReached: Promise<void>;
  readonly releaseCatalog: () => void;
  readonly sourceReads: () => number;
} {
  const created: ReachedCreate[] = [];
  let retryReached: () => void = () => undefined;
  const retryReachedTarget = new Promise<void>((resolve) => {
    retryReached = resolve;
  });
  let markCatalogReached: () => void = () => undefined;
  const catalogReached = new Promise<void>((resolve) => {
    markCatalogReached = resolve;
  });
  let releaseCatalog: () => void = () => undefined;
  let sourceReads = 0;
  const messenger = new PeerMessenger();
  messenger.addPeer(
    SOURCE_HOST,
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-source",
      handlers: {
        "epic.getChatRunSettings": () => {
          sourceReads += 1;
          if (!sourceOnline) throw new Error("source is offline");
          return { settings: STALE_SETTINGS };
        },
      },
    }),
  );
  for (const hostId of [TARGET_HOST, MOVED_TO_HOST]) {
    messenger.addPeer(
      hostId,
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `req-${hostId}`,
        handlers: {
          "agent.gui.listHarnesses": () => {
            if (!deferCatalog) throw new Error("catalog unavailable");
            markCatalogReached();
            return new Promise<never>((_resolve, reject) => {
              releaseCatalog = () => reject(new Error("catalog unavailable"));
            });
          },
          "epic.createChat": (request) => {
            const forked = (request.forkSource ?? null) !== null;
            created.push({
              hostId,
              forked,
              settings: request.settings ?? null,
            });
            if (forked) {
              const error = new HostRpcError({
                code: "E_FORK_CHECKPOINT_UNAVAILABLE",
                message: "no assistant checkpoint yet",
                requestId: "req-fork",
                method: "epic.createChat",
                fatalDetails: null,
              });
              throw error;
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
  spine.setRequestContext(contextFor(VIEWER));
  mocks.spine.current = spine;
  return {
    created,
    retryReachedTarget,
    catalogReached,
    releaseCatalog: () => releaseCatalog(),
    sourceReads: () => sourceReads,
  };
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
  sourceOnline = true;
  recordNegotiatedHostMethods(SOURCE_HOST, ["epic.getChatRunSettings"]);
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
});

afterEach(() => {
  cleanup();
  mocks.spine.current = null;
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a clone whose effective computer moves between the fork attempt and the retry", () => {
  it("sends the retry to the computer Clone was pressed for, through the real create mutation, and is not refused before it is sent", async () => {
    const { created, retryReachedTarget, sourceReads } =
      installComputers(false);
    const reader = renderHook(
      () =>
        useChatRunSettings({
          client:
            mocks.spine.current?.createRequesterForHostId(SOURCE_HOST) ?? null,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          enabled: true,
        }),
      { wrapper: Wrapper },
    );
    await waitFor(() =>
      expect(reader.result.current.data?.settings).toEqual(STALE_SETTINGS),
    );
    sourceOnline = false;
    const rendered = renderHook(
      () =>
        useChatCloneOnHostSwitch({
          epicId: EPIC_ID,
          tabId: "tab-1",
          chatId: CHAT_ID,
          sourceHostId: SOURCE_HOST,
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
    expect(sourceReads()).toBe(1);

    expect(created).toEqual([
      { hostId: TARGET_HOST, forked: true, settings: null },
      {
        hostId: TARGET_HOST,
        forked: false,
        settings: { ...STALE_SETTINGS, permissionMode: "supervised" },
      },
    ]);
  });

  it("sends no create or source read when the target credential differs at click", async () => {
    const { created, sourceReads } = installComputers(false);
    mocks.spine.current?.setRequestContext(contextFor("other-viewer"));
    const rendered = renderHook(
      () =>
        useChatCloneOnHostSwitch({
          epicId: EPIC_ID,
          tabId: "tab-1",
          chatId: CHAT_ID,
          sourceHostId: SOURCE_HOST,
          sourceTitle: "",
          sourceOwnerUserId: "user-1",
        }),
      { wrapper: Wrapper },
    );
    act(() => {
      rendered.result.current.clone();
    });
    await waitFor(() => expect(rendered.result.current.cloning).toBe(false));
    expect(created).toEqual([]);
    expect(sourceReads()).toBe(0);
  });

  it("sends only the fork when the RPC credential changes before the retry", async () => {
    const { created, catalogReached, releaseCatalog } = installComputers(true);
    const rendered = renderHook(
      () =>
        useChatCloneOnHostSwitch({
          epicId: EPIC_ID,
          tabId: "tab-1",
          chatId: CHAT_ID,
          sourceHostId: SOURCE_HOST,
          sourceTitle: "",
          sourceOwnerUserId: "user-1",
        }),
      { wrapper: Wrapper },
    );
    act(() => {
      rendered.result.current.clone();
    });
    await catalogReached;
    mocks.spine.current?.setRequestContext(contextFor("other-viewer"));
    releaseCatalog();
    await waitFor(() => expect(rendered.result.current.cloning).toBe(false));
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(VIEWER);
    expect(created).toEqual([
      { hostId: TARGET_HOST, forked: true, settings: null },
    ]);
  });
});

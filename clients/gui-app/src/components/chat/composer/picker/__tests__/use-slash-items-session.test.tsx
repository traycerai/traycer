import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";

import type { SlashCommand } from "@/lib/composer/types";
import { AsleepSandboxContext } from "@/lib/host/asleep-sandbox-context";

import {
  createComposerPickerStore,
  type ComposerPickerStore,
  type ComposerSlashScope,
} from "../composer-picker-store";
import { useSlashItems } from "../use-slash-items";

// Hoisted alongside the `vi.mock` that closes over it. Only the returned hook
// reads `CATALOG`, and it is not called until a test renders, so a plain
// top-level const would also work - but reading it in the factory body itself
// would throw, and keeping the fixture hoisted removes that edge entirely.
const { CATALOG } = vi.hoisted(
  (): { CATALOG: ReadonlyArray<SlashCommand> } => ({
    CATALOG: [
      {
        harnessId: "claude",
        name: "plan",
        description: "",
        argumentHint: null,
        kind: "slash-command",
        metadata: {},
        source: "provider",
        preview: { kind: "text", primary: "", secondary: null, mono: false },
      },
    ],
  }),
);

// The catalog is deliberately constant across renders: the bug under test is
// about the hook not re-running, so any per-render identity change would mask
// it by re-triggering the effect for the wrong reason.
vi.mock("@/hooks/composer/use-slash-commands", async (importOriginal) => ({
  // Spread the real module rather than listing exports, so an export added
  // later (e.g. `NO_LOCAL_SLASH_COMMANDS`) cannot silently break this suite.
  ...(await importOriginal<
    typeof import("@/hooks/composer/use-slash-commands")
  >()),
  useSlashCommands: () => ({
    data: CATALOG,
    isLoading: slashLoad.isLoading,
    isFetching: false,
    error: slashLoad.error,
    refetch: slashLoad.refetch,
  }),
}));

// Whether the catalog read failed, and the refetch its Retry asks for.
const slashLoad = vi.hoisted(() => ({
  error: null as Error | null,
  isLoading: false,
  refetch: vi.fn(),
}));

const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

afterEach(() => {
  slashLoad.error = null;
  slashLoad.isLoading = false;
  slashLoad.refetch.mockReset();
  redialRemoteSessionsFor.mockReset();
});

function openSession(
  store: ComposerPickerStore,
  sessionId: number,
  query: string,
  slashScope: ComposerSlashScope,
): void {
  store.getState().openPicker({
    sessionId,
    kind: "slash",
    slashScope,
    slashTrigger: "/",
    range: { from: 1, to: 2 },
    query,
    commit: () => undefined,
    dismiss: null,
    focusEditor: null,
    clientRect: null,
  });
}

function renderItems(store: ComposerPickerStore) {
  return renderHook(() =>
    useSlashItems({
      pickerStore: store,
      hostClient: null,
      harnessId: "claude",
      workingDirectories: [],
      profileId: null,
      agentSkills: null,
      localCommands: [],
    }),
  );
}

/**
 * Tiptap swaps suggestion sessions without ever closing the picker - typing `/`
 * over a selection ends one session and starts another in the same transaction.
 * `openPicker` clears the published rows for the incoming session, so something
 * has to republish them. Every input the item effect watches (`query`,
 * `slashScope`, the catalog) can be identical across that swap, which leaves the
 * session id as the only evidence that a republish is owed.
 */
describe("useSlashItems across a session swap", () => {
  it("republishes rows when a new session reopens on the same query", () => {
    const store = createComposerPickerStore();
    const view = renderItems(store);

    act(() => {
      openSession(store, 1, "", "all");
    });
    view.rerender();
    expect(store.getState().items).toHaveLength(1);

    // Same query, same scope, same catalog - only the session differs.
    act(() => {
      openSession(store, 2, "", "all");
    });
    view.rerender();

    expect(store.getState().items).toHaveLength(1);
  });

  it("publishes under the incoming session so the rows are not disowned", () => {
    const store = createComposerPickerStore();
    const view = renderItems(store);

    act(() => {
      openSession(store, 1, "", "all");
    });
    view.rerender();
    act(() => {
      openSession(store, 2, "", "all");
    });
    view.rerender();

    expect(store.getState().sessionId).toBe(2);
    expect(store.getState().itemsForQuery).toBe("");
  });
});

describe("useSlashItems retry", () => {
  it("asks the composer's host to redial before reloading a failed catalog", () => {
    slashLoad.error = new Error("host unreachable");
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "slash-retry",
        handlers: {},
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    const store = createComposerPickerStore();
    const view = renderHook(() =>
      useSlashItems({
        pickerStore: store,
        hostClient: spine.createRequester(mockLocalHostEntry),
        harnessId: "claude",
        workingDirectories: [],
        profileId: null,
        agentSkills: null,
        localCommands: [],
      }),
    );
    act(() => {
      openSession(store, 1, "", "all");
    });
    view.rerender();

    store.getState().retryLoad?.();

    expect(redialRemoteSessionsFor).toHaveBeenCalledWith(
      mockLocalHostEntry.hostId,
      "user-retry",
    );
    expect(slashLoad.refetch).toHaveBeenCalledOnce();
  });
});

describe("useSlashItems over a sleeping sandbox", () => {
  function AsleepHost(props: { readonly children: ReactNode }) {
    return (
      <AsleepSandboxContext
        value={{
          hostId: mockLocalHostEntry.hostId,
          name: "test-box",
          listsFromIt: true,
          start: () => undefined,
        }}
      >
        {props.children}
      </AsleepSandboxContext>
    );
  }

  it.each([
    { read: "still loading", isLoading: true, error: null },
    { read: "failed", isLoading: false, error: new Error("host unreachable") },
  ])(
    "shows neither a load nor a failure to retry for a read that $read",
    ({ isLoading, error }) => {
      slashLoad.isLoading = isLoading;
      slashLoad.error = error;
      const spine = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        invalidator: { invalidateHostScope: () => undefined },
        findHostById: (hostId) =>
          hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
        messenger: new MockHostMessenger<HostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => "slash-asleep",
          handlers: {},
        }),
      });
      const store = createComposerPickerStore();
      const view = renderHook(
        () =>
          useSlashItems({
            pickerStore: store,
            hostClient: spine.createRequester(mockLocalHostEntry),
            harnessId: "claude",
            workingDirectories: [],
            profileId: null,
            agentSkills: null,
            localCommands: [],
          }),
        { wrapper: AsleepHost },
      );
      act(() => {
        openSession(store, 1, "", "all");
      });
      view.rerender();

      expect(store.getState()).toMatchObject({
        loading: false,
        loadFailed: false,
        retryLoad: null,
      });
    },
  );
});

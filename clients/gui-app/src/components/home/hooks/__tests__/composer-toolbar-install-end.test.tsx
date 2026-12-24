/**
 * When the composer lets go of a pick it held through an install: only once a
 * harness list read begun after the install ended has answered. The list query
 * is the real one, and the test answers each of its reads.
 */
import { useLayoutEffect, type ReactNode } from "react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import type * as GuiHarnessCatalog from "@/hooks/harnesses/use-gui-harness-catalog";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";

const providerList: { value: Pick<ProvidersListResponse, "providers"> } = {
  value: { providers: [] },
};

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: providerList.value,
    isError: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));
vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<typeof GuiHarnessCatalog>()),
    useGuiHarnessModelsQueryForClient: () => ({
      data: undefined,
      isError: false,
    }),
  }),
);
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useSettingsStore } from "@/stores/settings/settings-store";

/** One `agent.gui.listHarnesses` read, waiting for the test's answer. */
interface HarnessRead {
  readonly hostId: string;
  readonly answer: (codexAvailable: boolean) => void;
  readonly fail: () => void;
}

const reads: HarnessRead[] = [];

function buildHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  let requests = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requests += 1;
        return `${hostId}-${String(requests)}`;
      },
      handlers: {
        "agent.gui.listHarnesses": () =>
          new Promise((resolve, reject) => {
            reads.push({
              hostId,
              answer: (codexAvailable) =>
                resolve({
                  harnesses: [
                    harnessRow("claude", {}),
                    harnessRow("codex", { available: codexAvailable }),
                  ],
                }),
              fail: () => reject(new Error("the list read failed")),
            });
          }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  return spine.createRequester(entry);
}

/**
 * Resolves once an answer given to a read has been handled and the queries
 * have told their observers: the answer's promises run first, then a turn of
 * the query notifier, queued behind their notifications.
 */
function queriesNotified(): Promise<void> {
  return act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
}

function setCodexPack(state: ProviderManagedInstallState): void {
  providerList.value = { providers: [providerRow("codex", state)] };
}

/** The composer with codex picked and still downloading. */
function mountHeldPick() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const clients = {
    "host-a": buildHostClient("host-a"),
    "host-b": buildHostClient("host-b"),
  };
  const surface: {
    hostId: keyof typeof clients;
    active: boolean;
    /** Runs once, between a commit and that commit's effects. */
    beforeEffects: (() => void) | null;
  } = { hostId: "host-a", active: true, beforeEffects: null };

  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    useLayoutEffect(() => {
      const run = surface.beforeEffects;
      surface.beforeEffects = null;
      run?.();
    });
    return (
      <QueryClientProvider client={queryClient}>
        <SurfaceActivityProvider active={surface.active}>
          {props.children}
        </SurfaceActivityProvider>
      </QueryClientProvider>
    );
  }

  setCodexPack({ status: "downloading", percent: 40 });
  const hook = renderHook(
    () =>
      useComposerToolbarStore(null, fallbackSeedSource(null, null), null, {
        hostClient: clients[surface.hostId],
        hostId: surface.hostId,
        chatLineCarriesAutoMode: null,
        ultracodeCarried: false,
        stagedSurfaceKey: null,
        sendsToRestingSandbox: false,
      }),
    { wrapper: Wrapper },
  );
  const toolbar = () => hook.result.current.getState();
  return {
    queryClient,
    surface,
    rerender: () => hook.rerender(),
    shown: () => toolbar().selection.harnessId,
    held: () => toolbar().catalog.keepsUnavailablePick,
    listed: () => toolbar().catalog.harnesses !== undefined,
  };
}

/** {@link mountHeldPick} once its list has answered: codex cannot run yet. */
async function mountHeldPickWithList() {
  const composer = mountHeldPick();
  await waitFor(() => expect(reads).toHaveLength(1));
  act(() => reads[0].answer(false));
  await waitFor(() => expect(composer.listed()).toBe(true));
  return composer;
}

describe("the composer's hold on a pick after its install ends", () => {
  beforeEach(() => {
    reads.length = 0;
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "saved-model",
        profileId: null,
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("does not take the answer of a first read already under way when the install ends", async () => {
    const composer = mountHeldPick();
    await waitFor(() => expect(reads).toHaveLength(1));

    setCodexPack({ status: "installed" });
    composer.rerender();
    act(() => reads[0].answer(false));
    await queriesNotified();

    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(true));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("does not take an old answer that lands before it has asked again", async () => {
    const composer = await mountHeldPickWithList();
    const [list] = composer.queryClient.getQueryCache().findAll();

    setCodexPack({ status: "installed" });
    composer.surface.beforeEffects = () => {
      composer.queryClient.setQueryData(list.queryKey, list.state.data, {
        updatedAt: list.state.dataUpdatedAt + 1,
      });
    };
    composer.rerender();
    await queriesNotified();

    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(true));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("keeps holding when the read after the end fails, until a later read answers", async () => {
    const composer = await mountHeldPickWithList();
    setCodexPack({ status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));

    act(() => reads[1].fail());
    await waitFor(() => expect(composer.queryClient.isFetching()).toBe(0));
    await queriesNotified();
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("codex");

    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer(false));

    await waitFor(() => expect(composer.shown()).toBe("claude"));
    expect(composer.held()).toBe(false);
  });

  it("asks nothing while the composer is inactive, and asks once it is active", async () => {
    const composer = await mountHeldPickWithList();
    composer.surface.active = false;
    composer.rerender();

    setCodexPack({ status: "installed" });
    composer.rerender();
    await queriesNotified();
    expect(reads).toHaveLength(1);
    expect(composer.held()).toBe(true);

    composer.surface.active = true;
    composer.rerender();
    await waitFor(() => expect(composer.queryClient.isFetching()).toBe(1));
    await queriesNotified();
    act(() => reads[reads.length - 1].answer(true));

    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it.each([
    { codexAvailable: true, shown: "codex" },
    { codexAvailable: false, shown: "claude" },
  ])(
    "holds the pick until the list is read again: available $codexAvailable shows $shown",
    async ({ codexAvailable, shown }) => {
      const composer = await mountHeldPickWithList();
      expect(reads).toHaveLength(1);

      setCodexPack({ status: "installed" });
      composer.rerender();
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(composer.held()).toBe(true);
      expect(composer.shown()).toBe("codex");

      act(() => reads[1].answer(codexAvailable));

      await waitFor(() => expect(composer.held()).toBe(false));
      expect(composer.shown()).toBe(shown);
      expect(reads).toHaveLength(2);
    },
  );

  it("reads the list again when a failed install goes straight to installed", async () => {
    const composer = await mountHeldPickWithList();
    setCodexPack({
      status: "error",
      reason: "disk-full",
      message: "ENOSPC",
      retryAtMs: null,
    });
    composer.rerender();
    expect(composer.shown()).toBe("claude");

    setCodexPack({ status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(true));

    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
    expect(reads).toHaveLength(2);
  });

  it("ends the hold when the composer moves to another host", async () => {
    const composer = await mountHeldPickWithList();
    setCodexPack({ status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));

    composer.surface.hostId = "host-b";
    composer.rerender();

    expect(composer.held()).toBe(false);
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2].hostId).toBe("host-b");
    act(() => reads[2].answer(false));
    await waitFor(() => expect(composer.shown()).toBe("claude"));
  });
});

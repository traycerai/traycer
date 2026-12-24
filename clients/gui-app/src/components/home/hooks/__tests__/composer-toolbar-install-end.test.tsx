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
import {
  hostRpcRegistry,
  type GuiHarnessId,
} from "@traycer/protocol/host/index";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import type * as GuiHarnessCatalog from "@/hooks/harnesses/use-gui-harness-catalog";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";

/** The composer's host's providers list; `undefined` while not read yet. */
const providerList: {
  value: Pick<ProvidersListResponse, "providers"> | undefined;
} = { value: { providers: [] } };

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
import {
  fallbackSeedSource,
  type ComposerSeedSource,
} from "@/lib/composer/composer-seed-source";
import {
  harnessRow,
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/** One `agent.gui.listHarnesses` read, waiting for the test's answer. */
interface HarnessRead {
  readonly hostId: string;
  /** Answers with every agent available except those named. */
  readonly answer: (cannotRun: ReadonlyArray<GuiHarnessId>) => void;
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
              answer: (cannotRun) =>
                resolve({
                  harnesses: [
                    harnessRow("claude", {}),
                    harnessRow("codex", {
                      available: !cannotRun.includes("codex"),
                    }),
                    harnessRow(
                      "cursor",
                      cannotRun.includes("cursor")
                        ? { available: false, authStatus: "unauthenticated" }
                        : {},
                    ),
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

/** Sets one agent's install, leaving the other agents' as they are. */
function setPack(
  providerId: "codex" | "cursor",
  state: ProviderManagedInstallState,
): void {
  providerList.value = {
    providers: [
      ...(providerList.value?.providers ?? []).filter(
        (row) => row.providerId !== providerId,
      ),
      providerRow(providerId, state),
    ],
  };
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
    seed: ComposerSeedSource;
    /** Runs once, between a commit and that commit's effects. */
    beforeEffects: (() => void) | null;
  } = {
    hostId: "host-a",
    active: true,
    seed: fallbackSeedSource(null, null),
    beforeEffects: null,
  };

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

  setPack("codex", { status: "downloading", percent: 40 });
  const hook = renderHook(
    () =>
      useComposerToolbarStore(null, surface.seed, null, {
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
    /** The person's own pick, which may not be the agent shown. */
    picked: () => toolbar().values.selection.harnessId,
    shown: () => toolbar().selection.harnessId,
    held: () => toolbar().catalog.keepsUnavailablePick,
    listed: () => toolbar().catalog.harnesses !== undefined,
    pick: (harnessId: GuiHarnessId) =>
      act(() => {
        commitSelection(hook.result.current, harnessId, null, null);
      }),
    /** A draft's saved settings arrive as the composer's new seed. */
    restoreDraft: (harnessId: GuiHarnessId) => {
      surface.seed = fallbackSeedSource(
        { ...PICKED_SETTINGS, harnessId },
        clients[surface.hostId],
      );
      hook.rerender();
    },
  };
}

/** The two ways the composer's pick changes. */
interface PickChanges {
  readonly pick: (harnessId: GuiHarnessId) => void;
  readonly restoreDraft: (harnessId: GuiHarnessId) => void;
}

/** {@link mountHeldPick} once its list has answered with who cannot run. */
async function mountHeldPickWithList(cannotRun: ReadonlyArray<GuiHarnessId>) {
  const composer = mountHeldPick();
  await waitFor(() => expect(reads).toHaveLength(1));
  act(() => reads[0].answer(cannotRun));
  await waitFor(() => expect(composer.listed()).toBe(true));
  return composer;
}

/** {@link mountHeldPickWithList} with cursor downloading beside codex. */
async function mountBothDownloading() {
  const composer = await mountHeldPickWithList(["codex", "cursor"]);
  setPack("cursor", { status: "downloading", percent: 10 });
  composer.rerender();
  return composer;
}

describe("the composer's hold on a pick after its install ends", () => {
  beforeEach(() => {
    reads.length = 0;
    providerList.value = { providers: [] };
    useComposerHarnessMemoryStore.getState().resetForTests();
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

    setPack("codex", { status: "installed" });
    composer.rerender();
    act(() => reads[0].answer(["codex"]));
    await queriesNotified();

    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer([]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("does not take an old answer that lands before it has asked again", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    const [list] = composer.queryClient.getQueryCache().findAll();

    setPack("codex", { status: "installed" });
    composer.surface.beforeEffects = () => {
      composer.queryClient.setQueryData(list.queryKey, list.state.data, {
        updatedAt: list.state.dataUpdatedAt + 1,
      });
    };
    composer.rerender();
    await queriesNotified();

    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer([]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("keeps holding when the read after the end fails, until a later read answers", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", { status: "installed" });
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
    act(() => reads[2].answer(["codex"]));

    await waitFor(() => expect(composer.shown()).toBe("claude"));
    expect(composer.held()).toBe(false);
  });

  it("asks nothing while the composer is inactive, and asks once it is active", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    composer.surface.active = false;
    composer.rerender();

    setPack("codex", { status: "installed" });
    composer.rerender();
    await queriesNotified();
    expect(reads).toHaveLength(1);
    expect(composer.held()).toBe(true);

    composer.surface.active = true;
    composer.rerender();
    await waitFor(() => expect(composer.queryClient.isFetching()).toBe(1));
    await queriesNotified();
    act(() => reads[reads.length - 1].answer([]));

    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("asks nothing once active when the list was read while the composer was inactive", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    composer.surface.active = false;
    composer.rerender();
    setPack("codex", { status: "installed" });
    composer.rerender();

    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(["codex"]));
    await queriesNotified();

    composer.surface.active = true;
    composer.rerender();
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("claude");
    expect(reads).toHaveLength(2);
  });

  it.each([
    { codexAvailable: true, shown: "codex" },
    { codexAvailable: false, shown: "claude" },
  ])(
    "holds the pick until the list is read again: available $codexAvailable shows $shown",
    async ({ codexAvailable, shown }) => {
      const composer = await mountHeldPickWithList(["codex"]);
      expect(reads).toHaveLength(1);

      setPack("codex", { status: "installed" });
      composer.rerender();
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(composer.held()).toBe(true);
      expect(composer.shown()).toBe("codex");

      act(() => reads[1].answer(codexAvailable ? [] : ["codex"]));

      await waitFor(() => expect(composer.held()).toBe(false));
      expect(composer.shown()).toBe(shown);
      expect(reads).toHaveLength(2);
    },
  );

  it("reads the list again when a failed install goes straight to installed", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", {
      status: "error",
      reason: "disk-full",
      message: "ENOSPC",
      retryAtMs: null,
    });
    composer.rerender();
    expect(composer.shown()).toBe("claude");

    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer([]));

    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
    expect(reads).toHaveLength(2);
  });

  it("ends the hold when the composer moves to another host", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));

    composer.surface.hostId = "host-b";
    composer.rerender();

    expect(composer.held()).toBe(false);
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2].hostId).toBe("host-b");
    act(() => reads[2].answer(["codex"]));
    await waitFor(() => expect(composer.shown()).toBe("claude"));
  });

  it.each([
    {
      how: "the person picks another agent",
      change: (composer: PickChanges) => composer.pick("cursor"),
    },
    {
      how: "a restored draft brings another agent",
      change: (composer: PickChanges) => composer.restoreDraft("cursor"),
    },
  ])(
    "shows a ready agent at once when $how that cannot run, even if the reread fails",
    async ({ change }) => {
      const composer = await mountHeldPickWithList(["codex", "cursor"]);
      setPack("codex", { status: "installed" });
      composer.rerender();
      await waitFor(() => expect(reads).toHaveLength(2));

      change(composer);

      expect(composer.picked()).toBe("cursor");
      expect(composer.held()).toBe(false);
      expect(composer.shown()).toBe("claude");

      act(() => reads[1].fail());
      await waitFor(() => expect(composer.queryClient.isFetching()).toBe(0));
      await queriesNotified();
      expect(composer.held()).toBe(false);
      expect(composer.shown()).toBe("claude");
    },
  );

  it("does not hold, or reread the list for, an agent picked during another's download", async () => {
    const composer = await mountHeldPickWithList(["codex", "cursor"]);

    composer.pick("cursor");
    await queriesNotified();

    expect(reads).toHaveLength(1);
    expect(composer.queryClient.isFetching()).toBe(0);
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("claude");
  });

  it("holds the installed agent again when it is picked back before a newer list answers", async () => {
    const composer = await mountHeldPickWithList(["codex", "cursor"]);
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    composer.pick("cursor");
    expect(composer.shown()).toBe("claude");

    composer.pick("codex");
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("codex");

    // The read under way when codex was picked back.
    act(() => reads[1].answer(["codex", "cursor"]));
    await queriesNotified();
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer(["cursor"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("holds a downloading agent picked during a reread until a read after its own install answers", async () => {
    const composer = await mountHeldPickWithList(["codex", "cursor"]);
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));

    setPack("cursor", { status: "downloading", percent: 10 });
    composer.rerender();
    composer.pick("cursor");
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("cursor");

    setPack("cursor", { status: "installed" });
    composer.rerender();
    // The read begun before cursor's install ended.
    act(() => reads[1].answer(["cursor"]));
    await queriesNotified();
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("cursor");

    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer(["cursor"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });

  it("asks nothing when an unpicked agent's install ends, and rereads once it is picked", async () => {
    const composer = await mountBothDownloading();
    setPack("cursor", { status: "installed" });
    composer.rerender();
    await queriesNotified();
    expect(reads).toHaveLength(1);
    expect(composer.queryClient.isFetching()).toBe(0);

    composer.pick("cursor");
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("cursor");

    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(["codex", "cursor"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("claude");
  });

  it("releases both installed agents on the one read begun after the second install ends", async () => {
    const composer = await mountBothDownloading();
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    setPack("cursor", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(3));

    // The read the second install replaced.
    act(() => reads[1].answer(["cursor"]));
    await queriesNotified();
    expect(composer.held()).toBe(true);

    act(() => reads[2].answer(["cursor"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");

    composer.pick("cursor");
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("codex");
    expect(reads).toHaveLength(3);
  });

  it("does not hold an unpicked agent once a list read begun after its install has answered", async () => {
    const composer = await mountBothDownloading();
    setPack("cursor", { status: "installed" });
    composer.rerender();

    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer(["codex", "cursor"]));
    await queriesNotified();

    composer.pick("cursor");
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("claude");
    expect(reads).toHaveLength(2);
  });

  it("still holds an unpicked agent after a list read already under way when its install ended", async () => {
    const composer = await mountBothDownloading();
    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(2));

    setPack("cursor", { status: "installed" });
    composer.rerender();
    act(() => reads[1].answer(["codex", "cursor"]));
    await queriesNotified();

    composer.pick("cursor");
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("cursor");

    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer(["codex", "cursor"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("claude");
  });

  it("does not hold the installed agent picked back after the reread answered under another pick", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    composer.pick("cursor");
    await queriesNotified();
    act(() => reads[1].answer(["codex"]));
    await queriesNotified();

    composer.pick("codex");
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("claude");
    expect(reads).toHaveLength(2);
  });

  it("does not hold an unpicked agent when the read after the failed one has answered", async () => {
    const composer = await mountBothDownloading();
    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(2));
    setPack("cursor", { status: "installed" });
    composer.rerender();
    act(() => reads[1].fail());
    await waitFor(() => expect(composer.queryClient.isFetching()).toBe(0));

    act(() => {
      void composer.queryClient.refetchQueries();
    });
    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer(["codex", "cursor"]));
    await queriesNotified();

    composer.pick("cursor");
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(composer.shown()).toBe("claude");
    expect(reads).toHaveLength(3);
  });

  it("holds the installed agent again after a visit to a host where it is downloading", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", { status: "installed" });
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));

    setPack("codex", { status: "downloading", percent: 10 });
    composer.surface.hostId = "host-b";
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2].hostId).toBe("host-b");

    setPack("codex", { status: "installed" });
    composer.surface.hostId = "host-a";
    composer.rerender();
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("codex");

    await waitFor(() => expect(reads).toHaveLength(4));
    expect(reads[3].hostId).toBe("host-a");
    act(() => reads[3].answer(["codex"]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("claude");
  });

  it("treats no install as ended while the list of the host come back to is not read", async () => {
    const composer = await mountHeldPickWithList(["codex"]);
    setPack("codex", { status: "installed" });
    composer.surface.hostId = "host-b";
    composer.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer([]));
    await queriesNotified();

    providerList.value = undefined;
    composer.surface.hostId = "host-a";
    composer.rerender();
    await queriesNotified();
    expect(composer.held()).toBe(false);
    expect(reads).toHaveLength(2);

    setPack("codex", { status: "downloading", percent: 60 });
    composer.rerender();
    await queriesNotified();
    expect(composer.held()).toBe(true);
    expect(composer.shown()).toBe("codex");
    expect(reads).toHaveLength(2);

    setPack("codex", { status: "installed" });
    composer.rerender();
    expect(composer.held()).toBe(true);
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2].hostId).toBe("host-a");
    act(() => reads[2].answer([]));
    await waitFor(() => expect(composer.held()).toBe(false));
    expect(composer.shown()).toBe("codex");
  });
});

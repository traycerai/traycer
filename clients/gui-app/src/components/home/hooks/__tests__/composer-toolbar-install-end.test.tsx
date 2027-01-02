import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
/**
 * When the composer lets go of a pick it held through an install: only once a
 * harness list read begun after the install ended has answered. The list query
 * is the real one, and the test answers each of its reads.
 */
import { useLayoutEffect, type ReactNode } from "react";
import {
  queryOptions,
  hashKey,
  useQuery,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type GuiHarnessId,
} from "@traycer/protocol/host/index";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  earlyStartSettings,
  stillReadyAfterCapture,
} from "@/stores/composer/composer-toolbar-store";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";

/** The composer's host's providers list; `undefined` while not read yet. */
const providerList: {
  cached?: boolean;
  blocked?: Promise<void> | null;
  value: Pick<ProvidersListResponse, "providers"> | undefined;
  reads: number;
} = { value: { providers: [] }, reads: 0 };

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: (client: HostClient<HostRpcRegistry>) => {
    // The test delivers changes directly. Reconnect also requires a real
    // query entry so the host sweep can read this computer's providers.
    const queryKey = ["host", client.getActiveHostId(), "providers.list", null];
    const { refetch } = useQuery(
      queryOptions({
        queryKey,
        enabled: false,
        queryFn: async () => {
          providerList.reads += 1;
          await providerList.blocked;
          return providerList.value ?? null;
        },
      }),
    );
    return {
      isFetchedAfterMount: !providerList.cached,
      data: providerList.value,
      isError: false,
      refetch,
      entryHash: hashKey(queryKey),
    };
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));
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
  readonly probingPi: () => void;
  readonly fail: () => void;
}

const reads: HarnessRead[] = [];
const models: Array<(available: boolean | Error) => void> = [];
const saved = guiAgentModelOptionSchema.parse({
  harnessId: "pi",
  slug: "saved-model",
  label: "Saved model",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: { supportsImages: true },
});

function buildHostClient(
  hostId: string,
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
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
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requests += 1;
        return `${hostId}-${String(requests)}`;
      },
      handlers: {
        "agent.gui.listModels": ({ harnessId }) =>
          harnessId !== "pi"
            ? { harnessId, models: [] }
            : new Promise((resolve, reject) => {
                models.push((available) =>
                  available instanceof Error
                    ? reject(available)
                    : resolve({ harnessId, models: available ? [saved] : [] }),
                );
              }),
        "agent.gui.listHarnesses": () =>
          new Promise((resolve, reject) => {
            reads.push({
              hostId,
              probingPi: () =>
                resolve({
                  harnesses: [
                    harnessRow("pi", {
                      available: false,
                      availabilityPending: true,
                    }),
                  ],
                }),
              answer: (cannotRun) =>
                resolve({
                  harnesses: [
                    harnessRow("claude", {}),
                    harnessRow("pi", {
                      available: !cannotRun.includes("pi"),
                    }),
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

async function warmNewBotAndReconnect(blockProviderRead: boolean) {
  providerList.value = {
    providers: [providerRow("pi", { status: "installed" })],
  };
  const providerAnswer = Promise.withResolvers<void>();
  providerList.blocked = blockProviderRead ? providerAnswer.promise : null;
  const bot = mountHeldPick(true);
  await waitFor(() => expect(models).toHaveLength(1));
  act(() => {
    reads[0].answer([]);
    models[0](true);
  });
  await waitFor(() =>
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
  );
  act(() =>
    bot.clients["host-a"].notifyHostAvailabilityRecovered(
      "host-a",
      "reconnect",
    ),
  );
  await waitFor(() => {
    expect(reads).toHaveLength(2);
    expect(models).toHaveLength(2);
    if (blockProviderRead) expect(providerList.reads).toBe(1);
  });
  return { bot, providerAnswer };
}

function queryForMethod(queryClient: QueryClient, method: string) {
  const entry = queryClient
    .getQueryCache()
    .findAll({ fetchStatus: "fetching" })
    .find((query) => query.queryKey.includes(method));
  if (!entry) throw new Error("Missing in-flight " + method);
  return entry;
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
function mountHeldPick(newBot: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const clients = {
    "host-a": buildHostClient("host-a", queryClient),
    "host-b": buildHostClient("host-b", queryClient),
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
    seed: fallbackSeedSource(
      newBot
        ? { ...PICKED_SETTINGS, harnessId: "pi", model: "saved-model" }
        : null,
      null,
    ),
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

  if (!newBot) setPack("codex", { status: "downloading", percent: 40 });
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
    toolbar,
    clients,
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
    pickModel: (slug: string) =>
      act(() => {
        commitSelection(
          hook.result.current,
          toolbar().selection.harnessId,
          slug,
          null,
        );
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
  const composer = mountHeldPick(false);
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
    providerList.reads = 0;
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
    const composer = mountHeldPick(false);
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

describe("New bot with a remembered Pi model", () => {
  beforeEach(() => {
    reads.length = 0;
    models.length = 0;
    providerList.blocked = null;
    providerList.cached = false;
    providerList.value = undefined;
    providerList.reads = 0;
  });
  afterEach(cleanup);
  it("keeps the pick if the harness and empty models answer before providers, including failure", async () => {
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer(["pi"]);
      models[0](false);
    });
    await queriesNotified();
    expect(bot.toolbar().selection).toMatchObject({
      harnessId: "pi",
      modelSlug: "saved-model",
    });
    for (const row of [
      {
        ...providerRow("pi", { status: "downloading", percent: null }),
        availabilityPending: true,
      },
      providerRow("pi", {
        status: "error",
        reason: "network",
        message: "offline",
        retryAtMs: null,
      }),
    ]) {
      providerList.value = { providers: [row] };
      bot.rerender();
      expect(bot.toolbar().selection).toMatchObject({
        harnessId: "pi",
        modelSlug: "saved-model",
      });
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
    }
    bot.pick("codex");
    expect(bot.shown()).toBe("codex");
  });
  async function startVersionCheck() {
    const installed = (version: string) => ({
      providers: [providerRow("pi", { status: "installed", version })],
    });
    providerList.value = installed("1.0.0");
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");

    providerList.value = installed("2.0.0");
    bot.rerender();
    await waitFor(() => expect(models).toHaveLength(2));
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    return bot;
  }

  it.each(["visible", "hidden"] as const)(
    "waits for the new account's providers when switching during an installation check while %s",
    async (visibility) => {
      const bot = await startVersionCheck();
      act(() => reads[1].answer([]));
      await queriesNotified();
      expect(providerList.reads).toBe(0);
      if (visibility === "hidden") {
        bot.surface.active = false;
        bot.rerender();
      }

      const providers = Promise.withResolvers<void>();
      providerList.blocked = providers.promise;
      const context = createRequestContextFixture({ origin: "renderer" });
      act(() =>
        bot.clients["host-a"].setRequestContext(
          createRequestContextFixture({
            origin: "renderer",
            identity: { ...context.identity, userId: "other" },
          }),
        ),
      );
      if (visibility === "hidden") {
        await queriesNotified();
        expect([reads.length, models.length, providerList.reads]).toEqual([
          2, 2, 0,
        ]);
        bot.surface.active = true;
        bot.rerender();
      }

      await waitFor(() => expect(models).toHaveLength(3));
      act(() => {
        reads[2].answer([]);
        models[2](true);
      });
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      expect(providerList.reads).toBe(1);
      providers.resolve();
      await waitFor(() =>
        expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
      );
    },
  );

  it("requires a new verdict and catalog when the installed version changes", async () => {
    const bot = await startVersionCheck();
    // Activation clears the old verdict. The first probe has no answer yet.
    act(() => {
      reads[1].probingPi();
      models[1](true);
    });
    await queriesNotified();
    expect(bot.toolbar().checkingNewBot).toBe(false);
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    act(() => {
      void bot.queryClient.refetchQueries({
        predicate: (query) =>
          query.queryHash.includes("agent.gui.listHarnesses"),
      });
    });
    await waitFor(() => expect(reads).toHaveLength(3));
    act(() => reads[2].answer([]));
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });

  it("reads Pi once after activation and ignores the pre-install model answer", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "downloading", percent: 20 })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => reads[0].answer(["pi"]));
    await queriesNotified();
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    bot.rerender();
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => reads[1].answer([]));
    await queriesNotified();
    await waitFor(() => expect(models).toHaveLength(2));
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    act(() => models[1](true));
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
    act(() => models[0](false));
    await queriesNotified();
    expect(bot.toolbar().selectedModel?.label).toBe("Saved model");
    expect(models).toHaveLength(2);
  });

  it("checks again if the first provider answer already has the pack after an empty catalog", async () => {
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer(["pi"]);
      models[0](false);
    });
    await queriesNotified();
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    bot.rerender();
    await waitFor(() => expect(models).toHaveLength(2));
    act(() => {
      reads[1].answer([]);
      models[1](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
  });
  it.each([true, false])(
    "rejects a late model response (%s) when providers first answers installed",
    async (available) => {
      const bot = mountHeldPick(true);
      await waitFor(() => expect(models).toHaveLength(1));
      act(() => reads[0].answer([]));
      await queriesNotified();
      providerList.value = {
        providers: [providerRow("pi", { status: "installed" })],
      };
      bot.rerender();
      act(() => models[0](available));
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      await waitFor(() => expect(models).toHaveLength(2));
      act(() => {
        reads[1].answer([]);
        models[1](true);
      });
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
    },
  );

  it.each([true, false])(
    "requires the next computer's provider answer even with cached models (%s)",
    async (listed) => {
      providerList.value = {
        providers: [providerRow("pi", { status: "installed" })],
      };
      const bot = mountHeldPick(true);
      await waitFor(() => expect(models).toHaveLength(1));
      act(() => {
        reads[0].answer([]);
        models[0](true);
      });
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
      for (const query of bot.queryClient.getQueryCache().getAll()) {
        const [scope, host, method, ...rest] = query.queryKey;
        if (host !== "host-a" || !query.state.data) continue;
        const data =
          method === "agent.gui.listModels" && !listed
            ? { harnessId: "pi", models: [] }
            : query.state.data;
        const key = [scope, "host-b", method, ...rest];
        if (query.meta)
          bot.queryClient.setQueryDefaults(key, { meta: query.meta });
        bot.queryClient.setQueryData(key, data);
      }
      providerList.cached = true;
      const stalled = Promise.withResolvers<void>();
      providerList.blocked = stalled.promise;
      bot.surface.hostId = "host-b";
      bot.rerender();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      await waitFor(() => expect(models.length).toBeGreaterThan(1));
      await queriesNotified();
      act(() => {
        for (const read of reads) read.answer([]);
        for (const model of models) model(true);
      });
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      stalled.resolve();
      await waitFor(() =>
        expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
      );
    },
  );
  it("keeps recovery evidence when a poll started before reconnect reports installed", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "downloading", percent: null })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](false);
    });
    await queriesNotified();
    const stalled = Promise.withResolvers<void>();
    providerList.blocked = stalled.promise;
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-a",
        "reconnect",
      ),
    );
    await queriesNotified();
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    bot.rerender();
    await waitFor(() => expect(models).toHaveLength(2));
    act(() => {
      for (const read of reads) read.answer([]);
      models[1](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    stalled.resolve();
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });
  it("rechecks a warm pick on reveal after reconnecting off screen", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
    bot.surface.active = false;
    bot.rerender();
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-a",
        "reconnect",
      ),
    );
    await queriesNotified();
    expect(models).toHaveLength(1);
    bot.surface.active = true;
    bot.rerender();
    await waitFor(() => expect(models).toHaveLength(2));
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    act(() => {
      reads.at(-1)?.answer([]);
      models[1](true);
    });
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });
  it("blocks capture custody on the reconnect event before React commits", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](true);
    });
    await queriesNotified();
    const before = bot.toolbar();
    expect(earlyStartSettings(before)?.model).toBe("saved-model");
    let ready: boolean | undefined;
    const stop = bot.clients["host-a"].onChange((event) => {
      if (event.reason === "availability-recovered")
        ready = stillReadyAfterCapture(before, bot.toolbar());
    });
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-a",
        "reconnect",
      ),
    );
    await queriesNotified();
    stop();
    expect(ready).toBe(false);
  });
  it("keeps the reconnect provider check while changing accounts", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](true);
    });
    await queriesNotified();
    const stalled = Promise.withResolvers<void>();
    providerList.blocked = stalled.promise;
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-a",
        "reconnect",
      ),
    );
    await waitFor(() => expect(models).toHaveLength(2));
    bot.surface.seed = fallbackSeedSource(
      {
        ...PICKED_SETTINGS,
        harnessId: "pi",
        profileId: "work",
        model: "saved-model",
      },
      bot.clients["host-a"],
    );
    bot.rerender();
    await waitFor(() => expect(models.length).toBeGreaterThan(2));
    await queriesNotified();
    act(() => {
      for (const read of reads) read.answer([]);
      for (const model of models) model(true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    stalled.resolve();
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.profileId).toBe("work"),
    );
  });
  it("checks only the selected computer on reconnect and rejects a retained list with an error", async () => {
    providerList.value = {
      providers: [providerRow("pi", { status: "installed" })],
    };
    const bot = mountHeldPick(true);
    await waitFor(() => expect(models).toHaveLength(1));
    act(() => {
      reads[0].answer([]);
      models[0](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-b",
        "reconnect",
      ),
    );
    await queriesNotified();
    expect(models).toHaveLength(1);
    act(() =>
      bot.clients["host-a"].notifyHostAvailabilityRecovered(
        "host-a",
        "reconnect",
      ),
    );
    await waitFor(() => expect(models).toHaveLength(2));
    await queriesNotified();
    expect(reads).toHaveLength(2);
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    act(() => {
      reads[1].fail();
      models[1](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    expect(bot.toolbar().selection.modelSlug).toBe("saved-model");
  });

  it.each([
    "providers.list",
    "agent.gui.listHarnesses",
    "agent.gui.listModels",
  ] as const)("recovers a cancelled %s read once", async (method) => {
    const { bot, providerAnswer } = await warmNewBotAndReconnect(
      method === "providers.list",
    );
    const entry = queryForMethod(bot.queryClient, method);
    await entry.cancel({ revert: true });
    act(() => {
      reads[1].answer([]);
      models[1](true);
    });
    await queriesNotified();
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    expect(bot.toolbar().checkingNewBot).toBe(true);
    await waitFor(() => {
      expect(reads).toHaveLength(method === "agent.gui.listHarnesses" ? 3 : 2);
      expect(models).toHaveLength(method === "agent.gui.listModels" ? 3 : 2);
      expect(providerList.reads).toBe(method === "providers.list" ? 2 : 1);
    });
    act(() => {
      if (method === "agent.gui.listHarnesses") reads[2].answer([]);
      else if (method === "agent.gui.listModels") models[2](true);
      else providerAnswer.resolve();
    });
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });

  it("keeps a refused model read visible until a later successful read", async () => {
    const { bot } = await warmNewBotAndReconnect(false);
    const entry = queryForMethod(bot.queryClient, "agent.gui.listModels");
    act(() => {
      reads[1].answer([]);
      models[1](
        new HostRpcError({
          code: "FORBIDDEN",
          message: "No access",
          method: "agent.gui.listModels",
          requestId: "test",
          fatalDetails: null,
        }),
      );
    });
    await queriesNotified();
    expect(models).toHaveLength(2);
    expect(entry.state).toMatchObject({
      status: "error",
      fetchStatus: "idle",
      error: { code: "FORBIDDEN" },
    });
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    const later = entry.fetch();
    await waitFor(() => expect(models).toHaveLength(3));
    act(() => models[2](true));
    await later;
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });

  it("keeps the same catalog reads when another model is picked", async () => {
    const { bot } = await warmNewBotAndReconnect(true);
    bot.pickModel("other-model");
    await queriesNotified();
    expect(bot.toolbar().values.selection.modelSlug).toBe("other-model");
    expect([reads.length, models.length, providerList.reads]).toEqual([
      2, 2, 1,
    ]);
  });

  it.each(["switching accounts", "signing out and back in"] as const)(
    "requires fresh answers on the same computer after %s",
    async (change) => {
      const { bot } = await warmNewBotAndReconnect(false);
      const client = bot.clients["host-a"];
      // Only the model read is still pending when the account changes.
      act(() => reads[1].answer([]));
      await queriesNotified();
      const context = createRequestContextFixture({ origin: "renderer" });
      if (change === "signing out and back in") {
        act(() => client.setRequestContext(null));
        await queriesNotified();
        expect([reads.length, models.length, providerList.reads]).toEqual([
          2, 2, 1,
        ]);
      }
      const freshProvider = Promise.withResolvers<void>();
      providerList.blocked = freshProvider.promise;
      const next =
        change === "switching accounts"
          ? createRequestContextFixture({
              origin: "renderer",
              identity: { ...context.identity, userId: "other" },
            })
          : context;
      act(() => client.setRequestContext(next));
      await queriesNotified();
      await waitFor(() =>
        expect([reads.length, models.length, providerList.reads]).toEqual([
          3, 3, 2,
        ]),
      );
      act(() => {
        models[1](true);
        if (change === "switching accounts") models[2](true);
      });
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      act(() => reads[2].answer([]));
      await queriesNotified();
      expect(earlyStartSettings(bot.toolbar())).toBeNull();
      freshProvider.resolve();
      await queriesNotified();
      if (change === "signing out and back in") {
        expect(earlyStartSettings(bot.toolbar())).toBeNull();
        act(() => models[2](true));
        await queriesNotified();
      }
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model");
    },
  );

  it("waits for a replacement already in flight and ignores manual writes", async () => {
    const { bot } = await warmNewBotAndReconnect(false);
    const entry = queryForMethod(bot.queryClient, "agent.gui.listModels");
    await entry.cancel({ revert: true });
    const replacement = entry.fetch();
    act(() => {
      reads[1].answer([]);
      bot.queryClient.setQueryData(entry.queryKey, {
        harnessId: "pi",
        models: [saved],
      });
    });
    await queriesNotified();
    expect(models).toHaveLength(3);
    expect(earlyStartSettings(bot.toolbar())).toBeNull();
    act(() => models[2](true));
    await replacement;
    await waitFor(() =>
      expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
    );
  });

  it("does not request a third model read when the replacement is cancelled", async () => {
    const { bot } = await warmNewBotAndReconnect(false);
    const entry = queryForMethod(bot.queryClient, "agent.gui.listModels");
    // Without a revert, the query reports cancellation as an error.
    await entry.cancel({ revert: false });
    await waitFor(() => expect(models).toHaveLength(3));
    await entry.cancel({ revert: true });
    await queriesNotified();
    expect(models).toHaveLength(3);
    expect(bot.toolbar().checkingNewBot).toBe(true);
  });

  it.each(["hide", "computer", "sign out"] as const)(
    "drops a queued model read on %s",
    async (change) => {
      const { bot } = await warmNewBotAndReconnect(false);
      const entry = queryForMethod(bot.queryClient, "agent.gui.listModels");
      await entry.cancel({ revert: true });
      if (change === "sign out")
        act(() => bot.clients["host-a"].setRequestContext(null));
      else {
        if (change === "hide") bot.surface.active = false;
        else bot.surface.hostId = "host-b";
        bot.rerender();
      }
      await queriesNotified();
      expect(entry.state.fetchStatus).toBe("idle");
      if (change !== "computer") expect(models).toHaveLength(2);
      else {
        await waitFor(() => expect(reads[2]?.hostId).toBe("host-b"));
        expect(models).toHaveLength(3);
        act(() => {
          reads[2].answer([]);
          models[2](true);
        });
        await waitFor(() =>
          expect(earlyStartSettings(bot.toolbar())?.model).toBe("saved-model"),
        );
      }
    },
  );
});

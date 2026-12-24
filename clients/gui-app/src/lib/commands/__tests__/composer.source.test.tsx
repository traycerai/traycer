import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useMemo } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providerCliStateSchema,
  type ProviderAuthStatus,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  registerFocusedComposerControls as registerFocusedComposerControlsWithCatalog,
  resetFocusedComposerControlsForTests,
  type ComposerControls,
  type FocusedComposerEntry,
} from "@/lib/commands/composer-controls-registry";
import {
  registerActiveModelPicker,
  resetActiveModelPickerForTests,
} from "@/lib/commands/active-model-picker-registry";
import {
  buildCmdkValue,
  paletteFilter,
} from "@/components/command-palette/palette-cmdk-controller";
import {
  registerActiveDraftsControl,
  resetActiveDraftsControlForTests,
} from "@/lib/commands/active-drafts-control-registry";
import { resolveSavedRows } from "@/lib/commands/grouping";
import { composerSource } from "@/lib/commands/sources/composer.source";
import { useRegisterActiveModelPicker } from "@/hooks/command-palette/use-register-active-model-picker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
  FocusedComposerKind,
} from "@/lib/commands/types";
import type { HostRpcRegistry } from "@/lib/host";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";

/**
 * Minimal shape this fixture needs - not the full `GuiHarnessCatalogEntry`,
 * which requires fields (`modes`, `requiresApiKey`, `enabled`, …) this
 * suite's mocked `useGuiHarnessCatalog` never reads. `authStatus` is
 * explicit and optional here so a test can add a signed-out row without
 * TS inferring the array's element type from the first literal alone (which
 * would then reject a later literal that adds the field).
 */
interface ComposerCatalogHarnessFixture {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly authStatus?: GuiHarnessOption["authStatus"];
  readonly error: string | null;
  readonly models: ReadonlyArray<{
    readonly harnessId: string;
    readonly slug: string;
    readonly label: string;
    readonly description: string | null;
    readonly isDefault: boolean;
    readonly contextWindow: number | null;
    readonly maxOutputTokens: number | null;
    readonly defaultReasoningEffort: string;
    readonly supportedReasoningEfforts: ReadonlyArray<{
      readonly id: string;
      readonly label: string;
      readonly description: string | null;
    }>;
    readonly defaultServiceTier: string | null;
    readonly supportedServiceTiers: ReadonlyArray<string>;
    readonly metadata: Record<string, unknown>;
  }>;
  readonly modelsLoading: boolean;
  readonly modelsError: null;
}

const catalogMock: {
  harnesses: ComposerCatalogHarnessFixture[];
  profileCatalogs: Map<string, ComposerCatalogHarnessFixture[]>;
} = vi.hoisted(() => ({
  harnesses: [
    {
      id: "codex",
      label: "Codex",
      available: true,
      error: null,
      models: [
        {
          harnessId: "codex",
          slug: "gpt-live",
          label: "GPT Live",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
      modelsLoading: false,
      modelsError: null,
    },
  ],
  profileCatalogs: new Map(),
}));

/**
 * Minimal shape the mocked binding / `useGuiHarnessCatalogForClient`
 * need: only object identity matters to the assertions below (which host's
 * catalog the subpages asked for), never any real RPC behavior.
 */
interface FakeCatalogHostClient {
  readonly getActiveHostId: () => string | null;
}

const focusedComposerCatalogMock = vi.hoisted(() => ({
  defaultClient: { getActiveHostId: () => "default-host" },
  clientCalls: [] as Array<{ getActiveHostId: () => string | null } | null>,
  lineCalls: [] as Array<1 | 2 | null>,
  modelProfileCalls: [] as Array<{
    readonly harnessId: string;
    readonly profileId: string | null;
  } | null>,
}));

const latestConversationWorkspaceSeedMock = vi.hoisted(() => ({
  seed: null as { readonly intent: WorktreeIntent | null } | null,
}));

const providersListMock = vi.hoisted(() => ({
  providers: [] as ProviderCliState[],
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: providersListMock.providers },
  }),
}));

// The app-wide client the palette falls back to with no focused composer. It
// used to come from this file's `use-gui-harness-catalog` mock, as
// `useDefaultHostClient`; that export was deleted once a binding could name its
// own host, and the source resolves a client from the BINDING now - so the
// fixture moves to where the question is actually asked. Spread rather than
// replaced: `@/lib/host` has many other exports this graph pulls in.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    // A binding that NAMES a host, so `resolveSubtreeHostClient` hands back
    // this client verbatim instead of rebuilding a requester off it - which a
    // fake with no `createRequesterForHostId` could not survive.
    hostClient: focusedComposerCatalogMock.defaultClient,
    hostId: "default-host",
  }),
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessCatalog: () => ({
    harnesses: catalogMock.harnesses,
    harnessesLoading: false,
    harnessesError: null,
    modelsLoading: false,
  }),
  // Records the `client` and OpenCode line each call was invoked with, so
  // tests can assert the composer subpages resolve the FOCUSED composer's host
  // client (not the default host's) and its chat's line - regardless of which
  // were passed, this returns the same fixture catalog `useGuiHarnessCatalog`
  // above does, since none of this file's cases need per-host catalog
  // content, only per-host routing.
  useGuiHarnessCatalogForClientLine: (
    client: FakeCatalogHostClient | null,
    _workingDirectory: string | null,
    opencodeLine: 1 | 2 | null,
    activity: {
      readonly modelProfile?: {
        readonly harnessId: string;
        readonly profileId: string | null;
      };
    },
  ) => {
    focusedComposerCatalogMock.clientCalls.push(client);
    focusedComposerCatalogMock.lineCalls.push(opencodeLine);
    const modelProfile = activity.modelProfile ?? null;
    focusedComposerCatalogMock.modelProfileCalls.push(modelProfile);
    const profileCatalog =
      modelProfile?.profileId === null || modelProfile === null
        ? catalogMock.harnesses
        : (catalogMock.profileCatalogs.get(modelProfile.profileId) ?? []);
    return {
      harnesses: profileCatalog,
      harnessesLoading: false,
      harnessesError: null,
      modelsLoading: false,
    };
  },
}));

vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({
    seed: latestConversationWorkspaceSeedMock.seed,
    pending: false,
  }),
}));

// The row itself is a boundary: what happens once `openDrafts` is called
// (registry-then-dialog-store routing) is `active-drafts-control-registry`'s
// own test file's job. This file is only about the row's shape and that it
// calls the seam with the right entry point.
const openDraftsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/keybindings/dispatch", () => ({
  openDrafts: openDraftsMock,
}));

function ctx(
  activeEpicId: string | null,
  focusedComposerKind: FocusedComposerKind | null,
): CommandContext {
  return {
    pathname:
      activeEpicId === null ? "/" : `/epics/${activeEpicId}/${activeEpicId}`,
    router: {
      getPathname: () => "/",
      navigateHome: () => undefined,
      navigateSettings: () => undefined,
      navigateToEpic: () => undefined,
      navigateToEpicTab: () => undefined,
      navigateToEpicList: () => undefined,
      navigateSettingsSection: () => undefined,
      navigateToTabIntent: () => undefined,
      goBack: () => undefined,
      goForward: () => undefined,
      isHistoryNavAvailable: () => false,
      canGoBack: () => false,
      canGoForward: () => false,
    },
    activeTabId: activeEpicId,
    activeEpicId,
    focusedComposerKind,
    targetGroupId: null,
  };
}

function captureItems(
  activeEpicId: string | null,
  focusedComposerKind: FocusedComposerKind | null,
): ReadonlyArray<CommandItem> {
  let captured: ReadonlyArray<CommandItem> = [];
  function Probe() {
    captured = composerSource.useItems(ctx(activeEpicId, focusedComposerKind));
    return null;
  }
  render(<Probe />);
  return captured;
}

/**
 * Same idea as `renderSubpageItems`, but returns the collected items instead
 * of discarding them. Takes `subpage` as a plain (non-nullable) parameter so
 * the caller's own narrowing of an `x | undefined` lookup carries through -
 * a nested `Probe` closure capturing the outer optional directly does not
 * narrow across that boundary.
 */
function collectSubpageItems(
  subpage: CommandSubpage,
  focusedComposerKind: FocusedComposerKind,
): ReadonlyArray<CommandItem> {
  let captured: ReadonlyArray<CommandItem> = [];
  function Probe() {
    captured = subpage.useItems(ctx(null, focusedComposerKind));
    return null;
  }
  render(<Probe />);
  return captured;
}

function renderSubpageItems(
  subpage: CommandSubpage,
  focusedComposerKind: FocusedComposerKind,
): void {
  function SubProbe() {
    subpage.useItems(ctx(null, focusedComposerKind));
    return null;
  }
  render(<SubProbe />);
}

function stubControls(overrides: Partial<ComposerControls>): ComposerControls {
  return {
    setReasoning: () => undefined,
    setServiceTier: () => undefined,
    setPermission: () => undefined,
    switchHarness: () => undefined,
    selectModel: () => undefined,
    ...overrides,
  };
}

const DEFAULT_CATALOG_SELECTION: FocusedComposerEntry["catalogSelection"] = {
  harnessId: "codex",
  profileId: null,
};

function registerFocusedComposerControls(
  kind: FocusedComposerKind,
  controls: ComposerControls,
  hostClient: HostClient<HostRpcRegistry> | null,
  opencodeLine: 1 | 2 | null,
): () => void {
  return registerFocusedComposerControlsWithCatalog({
    kind,
    controls,
    hostClient,
    opencodeLine,
    catalogSelection: DEFAULT_CATALOG_SELECTION,
  });
}

/**
 * A real, distinct `HostClient` instance (never a cast) so identity
 * assertions on `FocusedComposerEntry.hostClient` compare the exact object a
 * test registered, not some other host's client. Never actually dispatched -
 * `registerFocusedComposerControls`'s consumers here only read it back
 * (nothing in this file issues a real RPC through it).
 */
function buildTestHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
  });
  return spine.createRequester(entry);
}

// The host client every pre-existing test in this file registers a focused
// composer with - non-null, so the composer subpages list a resolved host's
// catalog exactly as they did before `hostClient` became part of the entry.
// Its identity is irrelevant to those tests; only the tests that assert
// per-host routing below construct their own distinct clients.
const TEST_HOST_CLIENT = buildTestHostClient("test-host");

function resetCanvasStore(): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
    selfDeletedArtifactIds: new Set<string>(),
    preAckRootCreatesByEpic: {},
    pendingRootCreatesByEpic: {},
  });
}

/** A Claude Code catalog row whose Terminal login reads signed out. */
function signedOutClaude(): ComposerCatalogHarnessFixture {
  return {
    id: "claude",
    label: "Claude Code",
    available: true,
    authStatus: "unauthenticated",
    error: null,
    models: [
      {
        harnessId: "claude",
        slug: "opus",
        label: "Opus",
        description: null,
        isDefault: true,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { id: "high", label: "High", description: null },
        ],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        metadata: {},
      },
    ],
    modelsLoading: false,
    modelsError: null,
  };
}

function profileRow(
  profileId: string,
  kind: "ambient" | "managed",
  status: ProviderAuthStatus,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label: profileId,
    auth: { status, badgeText: null, label: null, detail: null },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function providerRow(
  providerId: ProviderId,
  hiddenModelProviders: ReadonlyArray<string>,
): ProviderCliState {
  return providerCliStateSchema.parse({
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    hiddenModelProviders,
  });
}

describe("composerSource", () => {
  beforeEach(() => {
    latestConversationWorkspaceSeedMock.seed = null;
    focusedComposerCatalogMock.clientCalls.length = 0;
    focusedComposerCatalogMock.lineCalls.length = 0;
    focusedComposerCatalogMock.modelProfileCalls.length = 0;
    catalogMock.profileCatalogs.clear();
    providersListMock.providers = [];
    resetCanvasStore();
    resetFocusedComposerControlsForTests();
    resetActiveModelPickerForTests();
    resetActiveDraftsControlForTests();
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.getState().resetForTests();
    openDraftsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    latestConversationWorkspaceSeedMock.seed = null;
    focusedComposerCatalogMock.clientCalls.length = 0;
    focusedComposerCatalogMock.lineCalls.length = 0;
    focusedComposerCatalogMock.modelProfileCalls.length = 0;
    catalogMock.profileCatalogs.clear();
    providersListMock.providers = [];
    resetCanvasStore();
    resetFocusedComposerControlsForTests();
    resetActiveModelPickerForTests();
    resetActiveDraftsControlForTests();
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.getState().resetForTests();
    openDraftsMock.mockReset();
  });

  // H13: Drafts stays in the palette with no composer focused, but Cmd+S
  // is not advertised because it only opens the start-page control.
  it("emits only the Drafts row when no composer is registered", () => {
    const items = captureItems(null, null);
    expect(items.map((i) => i.id)).toEqual(["composer:drafts"]);
    expect(items[0]?.shortcut).toBe(null);
  });

  it("landing composer shows provider / model; no new-chat items", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const ids = captureItems(null, "landing").map((i) => i.id);
    expect(ids).toContain("composer:switch-provider");
    expect(ids).toContain("composer:switch-model");
    // Host switching now lives on the chip; the Select PC palette
    // entry was removed alongside the dormant DeviceStore.
    expect(ids).not.toContain("composer:select-pc");
    expect(ids).not.toContain("composer:new-chat:replace");
  });

  it("emits a Drafts row with no actionId, whose run() opens the avatar Drafts dialog", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const item = captureItems(null, "landing").find(
      (row) => row.id === "composer:drafts",
    );
    expect(item).toBeDefined();
    // `null`, not `"composer.drafts"`: the row does not route through the
    // central dispatcher (Cmd+S opens only the start-page control) - it
    // calls the shared `openDrafts` seam directly, entry point "palette".
    expect(item?.actionId).toBe(null);
    expect(item?.label).toBe("Open drafts");
    expect(item?.shortcut).toBe(null);

    void item?.run(ctx(null, "landing"));

    expect(openDraftsMock).toHaveBeenCalledWith("palette");
  });

  it("advertises Cmd+S on the Drafts row only while a start-page control is registered", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    registerActiveDraftsControl(() => undefined);
    const item = captureItems(null, "landing").find(
      (row) => row.id === "composer:drafts",
    );
    expect(item?.shortcut).toBe("mod+s");
  });

  // H13: unlike every other row here, Drafts does not depend on a focused
  // composer - the palette still opens the avatar dialog when no start-page
  // control is active, without advertising Cmd+S.
  it("keeps the Drafts row on a non-landing composer", () => {
    registerFocusedComposerControls(
      "chat-tile",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const item = captureItems("epic-1", "chat-tile").find(
      (row) => row.id === "composer:drafts",
    );
    expect(item).toBeDefined();
    expect(item?.shortcut).toBe(null);
  });

  it("ends the model page with the composer's full picker, under its live chord, only where one is registered", () => {
    const fixtures = catalogMock.harnesses;
    catalogMock.harnesses = [
      ...fixtures,
      { ...signedOutClaude(), authStatus: undefined, models: [] },
    ];
    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({}),
        TEST_HOST_CLIENT,
        null,
      );
      const page = (): ReadonlyArray<CommandItem> => {
        const subpage = captureItems(null, "landing").find(
          (item) => item.id === "composer:switch-model",
        )?.subpage;
        if (subpage === null || subpage === undefined) {
          throw new Error("expected a model subpage");
        }
        return collectSubpageItems(subpage, "landing");
      };
      expect(page().map((item) => item.id)).not.toContain(
        "composer:all-models",
      );

      registerActiveModelPicker({
        toggle: () => undefined,
        getSelectionSummary: () => "base",
      });

      const last = page().at(-1);
      expect(last).toMatchObject({
        id: "composer:all-models",
        label: "Browse all models…",
        actionId: "composer.model-picker.toggle",
        description: "Claude Code",
      });
      expect(last?.shortcut).toBeTruthy();
      expect(last?.keywords).toContain("Claude Code");
    } finally {
      catalogMock.harnesses = fixtures;
    }
  });

  it("finds Change model… by harness and reasoning, and gives it no chord", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    registerActiveModelPicker({
      toggle: () => undefined,
      getSelectionSummary: () => "base",
    });
    const item = captureItems(null, "landing").find(
      (row) => row.id === "composer:switch-model",
    );
    if (item === undefined) throw new Error("expected the model row");

    expect(item.shortcut).toBeNull();
    for (const query of ["harness", "reasoning"]) {
      expect(
        paletteFilter(buildCmdkValue(item), query, [...item.keywords]),
      ).toBeGreaterThan(0);
    }
  });

  it("shows Change model… with the active selection when a picker is registered", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    registerActiveModelPicker({
      toggle: () => undefined,
      getSelectionSummary: () => "Claude Opus 4.8",
    });
    const item = captureItems(null, "landing").find(
      (i) => i.id === "composer:switch-model",
    );
    expect(item?.description).toBe("Claude Opus 4.8");
    // The palette lists the models itself, with a way back.
    expect(item?.subpage).not.toBeNull();
  });

  it("shows a pin saved as the composer's own picker on the model row", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    expect([
      ...resolveSavedRows(
        ["composer:open-model-picker"],
        captureItems(null, "landing"),
      ).savedIdsByRowId.keys(),
    ]).toEqual(["composer:switch-model"]);
  });

  it("refreshes the Change model… summary when the top picker is swapped", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    registerActiveModelPicker({
      toggle: () => undefined,
      getSelectionSummary: () => "base",
    });

    let captured: ReadonlyArray<CommandItem> = [];
    function Probe() {
      captured = composerSource.useItems(ctx(null, "landing"));
      return null;
    }
    render(<Probe />);
    const description = () =>
      captured.find((i) => i.id === "composer:switch-model")?.description;
    expect(description()).toBe("base");

    // Push an overlay picker on top (non-empty -> non-empty): the snapshot is
    // the controller itself, so the row re-renders and the summary follows.
    act(() => {
      registerActiveModelPicker({
        toggle: () => undefined,
        getSelectionSummary: () => "overlay",
      });
    });
    expect(description()).toBe("overlay");
  });

  // The registered controller stays the same object while the picker's
  // selection moves (it reads the latest through a ref), so a row memoized on
  // the controller kept the summary it first read: an open palette kept
  // offering "Change model…" under the model the composer had already left.
  // The picker lives in its own root here, as it does in the app, so only the
  // registry's own announcement can reach the palette.
  it("follows the Change model… summary when the same picker's selection changes", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    function ModelPicker(props: { readonly summary: string }) {
      const { summary } = props;
      const controller = useMemo(
        () => ({
          toggle: () => undefined,
          getSelectionSummary: () => summary,
        }),
        [summary],
      );
      useRegisterActiveModelPicker(true, controller);
      return null;
    }
    const picker = render(<ModelPicker summary="Claude Opus 4.8" />);

    let captured: ReadonlyArray<CommandItem> = [];
    function Probe() {
      captured = composerSource.useItems(ctx(null, "landing"));
      return null;
    }
    render(<Probe />);
    const description = () =>
      captured.find((i) => i.id === "composer:switch-model")?.description;
    expect(description()).toBe("Claude Opus 4.8");

    picker.rerender(<ModelPicker summary="GPT-5.5" />);

    expect(description()).toBe("GPT-5.5");
  });

  it("chat-tile composer with an active epic shows the new-chat item; no Select PC", () => {
    registerFocusedComposerControls(
      "chat-tile",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const ids = captureItems("epic-1", "chat-tile").map((i) => i.id);
    expect(ids).toContain("composer:switch-provider");
    expect(ids).toContain("composer:switch-model");
    expect(ids).not.toContain("composer:select-pc");
    expect(ids).toContain("composer:new-chat:replace");
    // The split rows are gone - one "New bot" row honours the
    // configured conversation placement instead of naming an edge.
    expect(ids).not.toContain("composer:new-chat:split:right");
    expect(ids).not.toContain("composer:new-chat:split:bottom");
  });

  it("new-chat command opens the modal with no explicit placement", () => {
    registerFocusedComposerControls(
      "chat-tile",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const items = captureItems("epic-1", "chat-tile");
    const item = items.find((candidate) => {
      return candidate.id === "composer:new-chat:replace";
    });
    expect(item).not.toBeUndefined();
    if (item === undefined) return;
    expect(item.label).toBe("New bot");

    void item.run(ctx("epic-1", "chat-tile"));

    // The command no longer creates directly; it opens the shared modal which
    // owns the compose-then-create flow.
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "epic-1",
      // `null` - the conversation tile-placement setting decides.
      placement: null,
      parentId: null,
      hostId: null,
    });
  });

  it("chat-tile without an active epic hides new-chat items", () => {
    registerFocusedComposerControls(
      "chat-tile",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const ids = captureItems(null, "chat-tile").map((i) => i.id);
    expect(ids).not.toContain("composer:new-chat:replace");
  });

  it("provider / model entry items carry a subpage", () => {
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const items = captureItems(null, "landing");
    const provider = items.find((i) => i.id === "composer:switch-provider");
    const model = items.find((i) => i.id === "composer:switch-model");
    expect(provider?.subpage?.id).toBe("composer:provider");
    expect(model?.subpage?.id).toBe("composer:model");
  });

  it("model leaf item dispatches the memory-aware selectModel control", () => {
    const picks: Array<{ harnessId: string; modelSlug: string }> = [];
    registerFocusedComposerControls(
      "landing",
      stubControls({
        selectModel: (harnessId, modelSlug) =>
          picks.push({ harnessId, modelSlug }),
      }),
      TEST_HOST_CLIENT,
      null,
    );

    const items = captureItems(null, "landing");
    const modelEntry = items.find((i) => i.id === "composer:switch-model");
    expect(modelEntry?.subpage).not.toBeNull();
    if (modelEntry?.subpage === null || modelEntry?.subpage === undefined) {
      return;
    }
    // Drive the subpage hook directly via a probe.
    let subItems: ReadonlyArray<CommandItem> = [];
    const subpage = modelEntry.subpage;
    function SubProbe() {
      subItems = subpage.useItems(ctx(null, "landing"));
      return null;
    }
    render(<SubProbe />);
    expect(subItems.length).toBeGreaterThan(0);
    if (subItems.length === 0) return;
    const firstModel = subItems[0];
    void firstModel.run(ctx(null, "landing"));
    // The leaf funnels through `selectModel` (memory-aware), NOT bare
    // `setSelection`, so the pick restores that pair's remembered effort/tier.
    expect(picks).toEqual([{ harnessId: "codex", modelSlug: "gpt-live" }]);
  });

  it("omits models from hidden providers only in the matching harness", () => {
    const original = catalogMock.harnesses;
    const codex = original[0];
    const hiddenOpenCodeModel = {
      ...codex.models[0],
      harnessId: "opencode",
      slug: "hidden-provider-model",
      label: "Hidden Provider Model",
      metadata: { openCodeProviderId: "openrouter" },
    };
    const visibleOpenCodeModel = {
      ...hiddenOpenCodeModel,
      slug: "visible-provider-model",
      label: "Visible Provider Model",
      metadata: { openCodeProviderId: "anthropic" },
    };
    catalogMock.harnesses = [
      codex,
      {
        ...codex,
        id: "opencode",
        label: "OpenCode",
        models: [hiddenOpenCodeModel, visibleOpenCodeModel],
      },
    ];
    providersListMock.providers = [providerRow("opencode", ["openrouter"])];

    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({}),
        TEST_HOST_CLIENT,
        null,
      );
      const modelSubpage = captureItems(null, "landing").find(
        (item) => item.id === "composer:switch-model",
      )?.subpage;
      if (modelSubpage === null || modelSubpage === undefined) {
        throw new Error("expected a model subpage");
      }
      const modelIds = collectSubpageItems(modelSubpage, "landing").map(
        (item) => item.id,
      );

      expect(modelIds).toContain(
        "composer:model:opencode:visible-provider-model",
      );
      expect(modelIds).not.toContain(
        "composer:model:opencode:hidden-provider-model",
      );
      expect(modelIds).toContain("composer:model:codex:gpt-live");
    } finally {
      catalogMock.harnesses = original;
    }
  });

  it("shows Claude's default model as plain Default while search keywords and the pick stay raw", () => {
    const original = catalogMock.harnesses;
    const codex = original[0];
    const claudeDefault = {
      ...codex.models[0],
      harnessId: "claude",
      slug: "default",
      label: "Default (Sonnet 4.6)",
    };
    const codexDefault = {
      ...codex.models[0],
      slug: "default",
      label: "Default (GPT-5.5)",
    };
    // Grouped-provider rows keep their full "<Provider>: <Model>" label.
    const groupedRows = [
      ["opencode", "Anthropic", "Anthropic: Claude Opus"],
      ["kilocode", "Amazon Bedrock", "Amazon Bedrock: Claude Opus"],
      ["opencode", "GitHub Copilot", "GitHub Copilot: Claude Opus"],
      ["openrouter", "OpenRouter", "OpenRouter: Claude Opus"],
    ].map(([harnessId, providerLabel, label]) => ({
      harnessId,
      label,
      model: {
        ...codex.models[0],
        harnessId,
        slug: `grouped-${providerLabel}`,
        label,
        metadata: {
          ...codex.models[0].metadata,
          openCodeProviderLabel: providerLabel,
        },
      },
    }));
    const groupedHarness = (harnessId: string) => ({
      ...codex,
      id: harnessId,
      label: harnessId,
      models: groupedRows
        .filter((row) => row.harnessId === harnessId)
        .map((row) => row.model),
    });
    catalogMock.harnesses = [
      { ...codex, models: [codexDefault] },
      {
        ...codex,
        id: "claude",
        label: "Claude Code",
        models: [claudeDefault],
      },
      groupedHarness("opencode"),
      groupedHarness("kilocode"),
      groupedHarness("openrouter"),
    ];
    const picks: Array<{ harnessId: string; modelSlug: string }> = [];

    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({
          selectModel: (harnessId, modelSlug) =>
            picks.push({ harnessId, modelSlug }),
        }),
        TEST_HOST_CLIENT,
        null,
      );
      const modelSubpage = captureItems(null, "landing").find(
        (item) => item.id === "composer:switch-model",
      )?.subpage;
      if (modelSubpage === null || modelSubpage === undefined) {
        throw new Error("expected a model subpage");
      }
      const modelItems = collectSubpageItems(modelSubpage, "landing");
      for (const row of groupedRows) {
        const item = modelItems.find(
          (candidate) =>
            candidate.id ===
            `composer:model:${row.harnessId}:${row.model.slug}`,
        );
        expect(item?.label).toBe(row.label);
        expect(item?.keywords).toEqual([
          row.label.toLowerCase(),
          row.harnessId,
        ]);
      }
      const claudeItem = modelItems.find(
        (item) => item.id === "composer:model:claude:default",
      );
      const codexItem = modelItems.find(
        (item) => item.id === "composer:model:codex:default",
      );

      expect(claudeItem?.label).toBe("Default");
      expect(claudeItem?.keywords).toEqual([
        "default (sonnet 4.6)",
        "claude code",
      ]);
      // Only Claude's default is neutralised.
      expect(codexItem?.label).toBe("Default (GPT-5.5)");

      void claudeItem?.run(ctx(null, "landing"));
      expect(picks).toEqual([{ harnessId: "claude", modelSlug: "default" }]);
    } finally {
      catalogMock.harnesses = original;
    }
  });

  it("lists only the focused managed profile's cached models and dispatches its row", () => {
    const ambientCodex = catalogMock.harnesses.find(
      (harness) => harness.id === "codex",
    );
    if (ambientCodex === undefined) {
      throw new Error("expected the ambient Codex fixture");
    }
    const profileOnlyModel = {
      ...ambientCodex.models[0],
      slug: "profile-b-only",
      label: "Profile B Only",
    };
    catalogMock.profileCatalogs.set("profile-b", [
      { ...ambientCodex, models: [profileOnlyModel] },
    ]);
    const picks: Array<{ harnessId: string; modelSlug: string }> = [];
    registerFocusedComposerControlsWithCatalog({
      kind: "landing",
      controls: stubControls({
        selectModel: (harnessId, modelSlug) =>
          picks.push({ harnessId, modelSlug }),
      }),
      hostClient: TEST_HOST_CLIENT,
      opencodeLine: null,
      catalogSelection: { harnessId: "codex", profileId: "profile-b" },
    });

    const modelSubpage = captureItems(null, "landing").find(
      (item) => item.id === "composer:switch-model",
    )?.subpage;
    if (modelSubpage === null || modelSubpage === undefined) {
      throw new Error("expected a model subpage");
    }
    const modelItems = collectSubpageItems(modelSubpage, "landing");

    expect(focusedComposerCatalogMock.modelProfileCalls.at(-1)).toEqual({
      harnessId: "codex",
      profileId: "profile-b",
    });
    expect(modelItems.map((item) => item.id)).toEqual([
      "composer:model:codex:profile-b-only",
    ]);
    void modelItems[0]?.run(ctx(null, "landing"));
    expect(picks).toEqual([
      { harnessId: "codex", modelSlug: "profile-b-only" },
    ]);
  });

  it("provider leaf item dispatches the memory-aware switchHarness control", () => {
    const switches: Array<string> = [];
    registerFocusedComposerControls(
      "landing",
      stubControls({
        switchHarness: (harnessId) => switches.push(harnessId),
      }),
      TEST_HOST_CLIENT,
      null,
    );

    const items = captureItems(null, "landing");
    const providerEntry = items.find(
      (i) => i.id === "composer:switch-provider",
    );
    expect(providerEntry?.subpage).not.toBeNull();
    if (
      providerEntry?.subpage === null ||
      providerEntry?.subpage === undefined
    ) {
      return;
    }
    let subItems: ReadonlyArray<CommandItem> = [];
    const subpage = providerEntry.subpage;
    function SubProbe() {
      subItems = subpage.useItems(ctx(null, "landing"));
      return null;
    }
    render(<SubProbe />);
    expect(subItems.length).toBeGreaterThan(0);
    if (subItems.length === 0) return;
    void subItems[0].run(ctx(null, "landing"));
    // Switch-provider funnels through `switchHarness` (restores the harness's
    // remembered model/effort/tier), never the old `setSelection(firstModel…)`.
    // (`setSelection` is no longer part of `ComposerControls` at all.)
    expect(switches).toEqual(["codex"]);
  });

  it("the provider and model subpages resolve the FOCUSED composer's host client, not the default host's", () => {
    const hostClientB = buildTestHostClient("host-b");
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      hostClientB,
      null,
    );

    const items = captureItems(null, "landing");
    const providerSubpage = items.find(
      (i) => i.id === "composer:switch-provider",
    )?.subpage;
    const modelSubpage = items.find(
      (i) => i.id === "composer:switch-model",
    )?.subpage;
    if (providerSubpage === null || providerSubpage === undefined) {
      throw new Error("expected a provider subpage");
    }
    if (modelSubpage === null || modelSubpage === undefined) {
      throw new Error("expected a model subpage");
    }

    renderSubpageItems(providerSubpage, "landing");
    expect(focusedComposerCatalogMock.clientCalls.at(-1)).toBe(hostClientB);

    renderSubpageItems(modelSubpage, "landing");
    expect(focusedComposerCatalogMock.clientCalls.at(-1)).toBe(hostClientB);
  });

  it("the model subpage lists the focused chat's OpenCode line, which the palette cannot read from the tile", () => {
    registerFocusedComposerControls(
      "chat-tile",
      stubControls({}),
      TEST_HOST_CLIENT,
      1,
    );
    const modelSubpage = captureItems(null, "chat-tile").find(
      (i) => i.id === "composer:switch-model",
    )?.subpage;
    if (modelSubpage === null || modelSubpage === undefined) {
      throw new Error("expected a model subpage");
    }

    renderSubpageItems(modelSubpage, "chat-tile");
    expect(focusedComposerCatalogMock.lineCalls.at(-1)).toBe(1);
  });

  it("demotes a signed-out provider to the end of both subpages and badges it, but never removes it - the ambient verdict is not the send gate's verdict", () => {
    const original = catalogMock.harnesses;
    catalogMock.harnesses = [...original, signedOutClaude()];
    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({}),
        TEST_HOST_CLIENT,
        null,
      );
      const items = captureItems(null, "landing");
      const providerSubpage = items.find(
        (i) => i.id === "composer:switch-provider",
      )?.subpage;
      const modelSubpage = items.find(
        (i) => i.id === "composer:switch-model",
      )?.subpage;
      if (providerSubpage === null || providerSubpage === undefined) {
        throw new Error("expected a provider subpage");
      }
      if (modelSubpage === null || modelSubpage === undefined) {
        throw new Error("expected a model subpage");
      }

      const providerItems = collectSubpageItems(providerSubpage, "landing");
      const providerIds = providerItems.map((item) => item.id);
      // Still listed. The row's `authStatus` is the provider's AMBIENT
      // verdict; a composer pinned to a signed-in managed profile runs turns
      // on this provider perfectly well, and the send gate - which has the
      // profile in hand and this palette does not - is what decides.
      expect(providerIds).toContain("composer:provider:claude");
      // codex (from the base fixture, no authStatus) still lists, and sorts
      // ahead of the signed-out row.
      expect(providerIds).toContain("composer:provider:codex");
      expect(providerIds.indexOf("composer:provider:codex")).toBeLessThan(
        providerIds.indexOf("composer:provider:claude"),
      );
      // ...and it says WHY it is demoted, which is the whole point of reading
      // `authStatus` here: the subpage is no longer auth-blind.
      expect(
        providerItems.find((item) => item.id === "composer:provider:claude")
          ?.statusBadge,
      ).toBe("Signed out");
      // No answer about sign-in is not an answer that it is signed in.
      expect(
        providerItems.find((item) => item.id === "composer:provider:codex")
          ?.statusBadge,
      ).toBeUndefined();
      // Demoted, never inert: a disabled row would re-create the same false
      // negative one layer down.
      expect(
        providerItems.find((item) => item.id === "composer:provider:claude")
          ?.disabled ?? false,
      ).toBe(false);

      const modelItems = collectSubpageItems(modelSubpage, "landing");
      const claudeModels = modelItems.filter((item) =>
        item.id.startsWith("composer:model:claude"),
      );
      expect(claudeModels.length).toBeGreaterThan(0);
      expect(
        claudeModels.every((item) => item.statusBadge === "Signed out"),
      ).toBe(true);
      // The signed-out provider's models trail every live provider's.
      const firstClaudeModel = modelItems.findIndex((item) =>
        item.id.startsWith("composer:model:claude"),
      );
      const lastCodexModel = modelItems.findLastIndex((item) =>
        item.id.startsWith("composer:model:codex"),
      );
      expect(lastCodexModel).toBeLessThan(firstClaudeModel);
    } finally {
      catalogMock.harnesses = original;
    }
  });

  it("orders Antigravity ahead of OpenCode in both subpages regardless of host catalog order", () => {
    const original = catalogMock.harnesses;
    const codex = original[0];
    const antigravityModel = {
      ...codex.models[0],
      harnessId: "antigravity",
      slug: "gemini-pro",
      label: "Gemini Pro",
    };
    const opencodeModel = {
      ...codex.models[0],
      harnessId: "opencode",
      slug: "glm",
      label: "GLM",
    };
    catalogMock.harnesses = [
      {
        ...codex,
        id: "opencode",
        label: "OpenCode",
        models: [opencodeModel],
      },
      {
        ...codex,
        id: "antigravity",
        label: "Antigravity",
        models: [antigravityModel],
      },
    ];
    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({}),
        TEST_HOST_CLIENT,
        null,
      );
      const items = captureItems(null, "landing");
      const providerSubpage = items.find(
        (i) => i.id === "composer:switch-provider",
      )?.subpage;
      const modelSubpage = items.find(
        (i) => i.id === "composer:switch-model",
      )?.subpage;
      if (providerSubpage === null || providerSubpage === undefined) {
        throw new Error("expected a provider subpage");
      }
      if (modelSubpage === null || modelSubpage === undefined) {
        throw new Error("expected a model subpage");
      }

      expect(
        collectSubpageItems(providerSubpage, "landing").map((item) => item.id),
      ).toEqual([
        "composer:provider:antigravity",
        "composer:provider:opencode",
      ]);
      expect(
        collectSubpageItems(modelSubpage, "landing").map((item) => item.id),
      ).toEqual([
        "composer:model:antigravity:gemini-pro",
        "composer:model:opencode:glm",
      ]);
    } finally {
      catalogMock.harnesses = original;
    }
  });

  it.each([
    ["one", ["work-uuid"]],
    ["two", ["work-uuid", "side-uuid"]],
  ])(
    "reads as signed in, and does not demote, a signed-out-Terminal provider with %s signed-in managed profile(s)",
    (_count, managedIds) => {
      const original = catalogMock.harnesses;
      const codex = original[0];
      const opencodeRow: ComposerCatalogHarnessFixture = {
        ...codex,
        id: "opencode",
        label: "OpenCode",
        models: [{ ...codex.models[0], harnessId: "opencode" }],
      };
      // Claude before OpenCode canonically: demotion is the only thing that could move it behind opencode.
      catalogMock.harnesses = [opencodeRow, signedOutClaude()];
      providersListMock.providers = [
        {
          ...providerRow("claude-code", []),
          profiles: [
            profileRow("ambient", "ambient", "unauthenticated"),
            ...managedIds.map((id) =>
              profileRow(id, "managed", "authenticated"),
            ),
          ],
        },
      ];
      try {
        registerFocusedComposerControls(
          "landing",
          stubControls({}),
          TEST_HOST_CLIENT,
          null,
        );
        const items = captureItems(null, "landing");
        const providerSubpage = items.find(
          (i) => i.id === "composer:switch-provider",
        )?.subpage;
        const modelSubpage = items.find(
          (i) => i.id === "composer:switch-model",
        )?.subpage;
        if (providerSubpage === null || providerSubpage === undefined) {
          throw new Error("expected a provider subpage");
        }
        if (modelSubpage === null || modelSubpage === undefined) {
          throw new Error("expected a model subpage");
        }

        const providerItems = collectSubpageItems(providerSubpage, "landing");
        expect(
          providerItems.find((item) => item.id === "composer:provider:claude")
            ?.statusBadge,
        ).toBe("Signed in");
        expect(providerItems.map((item) => item.id)).toEqual([
          "composer:provider:claude",
          "composer:provider:opencode",
        ]);

        const modelItems = collectSubpageItems(modelSubpage, "landing");
        const claudeModels = modelItems.filter((item) =>
          item.id.startsWith("composer:model:claude"),
        );
        expect(claudeModels.length).toBeGreaterThan(0);
        expect(
          claudeModels.every((item) => item.statusBadge === undefined),
        ).toBe(true);
        expect(modelItems[0]?.id.startsWith("composer:model:claude")).toBe(
          true,
        );
      } finally {
        catalogMock.harnesses = original;
      }
    },
  );

  it.each([
    ["the signed-out account it is on", "work-uuid", "Signed out"],
    ["the signed-in account it is on", "side-uuid", "Signed in"],
    ["the signed-out Terminal login it is on", null, "Signed out"],
  ])(
    "answers for %s on the composer's own provider",
    (_account, profileId, badge) => {
      const original = catalogMock.harnesses;
      catalogMock.harnesses = [signedOutClaude()];
      if (profileId !== null) {
        catalogMock.profileCatalogs.set(profileId, catalogMock.harnesses);
      }
      providersListMock.providers = [
        {
          ...providerRow("claude-code", []),
          profiles: [
            profileRow("ambient", "ambient", "unauthenticated"),
            profileRow("work-uuid", "managed", "unauthenticated"),
            profileRow("side-uuid", "managed", "authenticated"),
          ],
        },
      ];
      try {
        registerFocusedComposerControlsWithCatalog({
          kind: "landing",
          controls: stubControls({}),
          hostClient: TEST_HOST_CLIENT,
          opencodeLine: null,
          catalogSelection: { harnessId: "claude", profileId },
        });
        const subpage = captureItems(null, "landing").find(
          (item) => item.id === "composer:switch-provider",
        )?.subpage;
        if (subpage === null || subpage === undefined) {
          throw new Error("expected a provider subpage");
        }
        expect(collectSubpageItems(subpage, "landing")).toMatchObject([
          {
            id: "composer:provider:claude",
            current: true,
            statusBadge: badge,
          },
        ]);
      } finally {
        catalogMock.harnesses = original;
      }
    },
  );

  it("excludes a provider with available: false from both subpages regardless of authStatus", () => {
    const original = catalogMock.harnesses;
    catalogMock.harnesses = [
      {
        id: "codex",
        label: "Codex",
        available: false,
        authStatus: "authenticated",
        error: null,
        models: original[0].models,
        modelsLoading: false,
        modelsError: null,
      },
    ];
    try {
      registerFocusedComposerControls(
        "landing",
        stubControls({}),
        TEST_HOST_CLIENT,
        null,
      );
      const items = captureItems(null, "landing");
      const providerSubpage = items.find(
        (i) => i.id === "composer:switch-provider",
      )?.subpage;
      if (providerSubpage === null || providerSubpage === undefined) {
        throw new Error("expected a provider subpage");
      }
      const providerItems = collectSubpageItems(providerSubpage, "landing");
      expect(providerItems).toEqual([]);
    } finally {
      catalogMock.harnesses = original;
    }
  });

  it("with a host that reports no authStatus at all, both subpages list exactly what they list today", () => {
    // The base fixture's `codex` entry already has no `authStatus` key - an
    // old host below agent.gui.listHarnesses@7.1. Confirms the predicate is
    // false for every row on such a host rather than excluding everything.
    expect(catalogMock.harnesses[0]).not.toHaveProperty("authStatus");
    registerFocusedComposerControls(
      "landing",
      stubControls({}),
      TEST_HOST_CLIENT,
      null,
    );
    const items = captureItems(null, "landing");
    const providerSubpage = items.find(
      (i) => i.id === "composer:switch-provider",
    )?.subpage;
    if (providerSubpage === null || providerSubpage === undefined) {
      throw new Error("expected a provider subpage");
    }
    const providerItems = collectSubpageItems(providerSubpage, "landing");
    expect(providerItems.map((item) => item.id)).toContain(
      "composer:provider:codex",
    );
  });

  it("with no focused composer registered, the provider subpage resolves the default host's client", () => {
    // `ctx.focusedComposerKind` (below) only decides which top-level items
    // render; `useFocusedComposerCatalog` reads the REGISTRY instead - never
    // populated in this test - to decide "focused or not". This models a
    // palette rendered while no composer has registered itself as focused.
    const items = captureItems(null, "landing");
    const providerSubpage = items.find(
      (i) => i.id === "composer:switch-provider",
    )?.subpage;
    if (providerSubpage === null || providerSubpage === undefined) {
      throw new Error("expected a provider subpage");
    }

    renderSubpageItems(providerSubpage, "landing");

    expect(focusedComposerCatalogMock.clientCalls.at(-1)).toBe(
      focusedComposerCatalogMock.defaultClient,
    );
  });

  it("a focused composer whose host client hasn't resolved yet is passed through as null, never the default host's", () => {
    registerFocusedComposerControls("landing", stubControls({}), null, null);

    const items = captureItems(null, "landing");
    const modelSubpage = items.find(
      (i) => i.id === "composer:switch-model",
    )?.subpage;
    if (modelSubpage === null || modelSubpage === undefined) {
      throw new Error("expected a model subpage");
    }

    renderSubpageItems(modelSubpage, "landing");

    expect(focusedComposerCatalogMock.clientCalls.at(-1)).toBeNull();
  });
});

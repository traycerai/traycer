import { useState, type ComponentProps, type ReactNode } from "react";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { modLabel } from "@/lib/keybindings/platform";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";

interface SenderTestPerson {
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

const teamDirectoryPeople = new Map<string, SenderTestPerson>();

function resolveTeamDirectoryPerson(userId: string): SenderTestPerson | null {
  return teamDirectoryPeople.get(userId) ?? null;
}

interface ForkCreateRequest {
  readonly forkSource: {
    readonly interviewBlockId: string | null;
  };
}

const loadingSurfaceTestState = vi.hoisted(() => ({
  unresolvedWorkspaceRenderCount: 0,
}));
const workspaceSelectorTestState = vi.hoisted<{
  hostIds: string[];
  ownerIds: string[];
  inFlightWorktreeIntent: WorktreeIntent | null;
  failedWorktreePaths: readonly string[];
  isOwnerActive: boolean | null;
  hasActiveTurn: boolean | null;
}>(() => ({
  hostIds: [],
  ownerIds: [],
  inFlightWorktreeIntent: null,
  failedWorktreePaths: [],
  isOwnerActive: null,
  hasActiveTurn: null,
}));
const workspaceRpcTestState = vi.hoisted(() => ({
  methods: [] as string[],
  settingsWrites: [] as Array<{
    readonly hostId: string;
    readonly chatId: string;
  }>,
  writtenRunSettings: [] as ChatRunSettings[],
  prestartSettings: [] as ChatRunSettings[],
}));
const forkCreateTestState = vi.hoisted(() => ({
  mutate: vi.fn<(input: ForkCreateRequest, options: object) => void>(),
  reset: vi.fn<() => void>(),
}));
const cloudChatListTestState = vi.hoisted(() => ({
  knownChatIds: new Set<string>(),
  /**
   * The owner host of a COLLABORATOR's row listing every known id, or `null`
   * for the viewer's own rows on this suite's host.
   */
  collaboratorRowHostId: null as string | null,
}));
// The tile's own next-step/compact/implement-plan sends read this catalog to
// clamp a sticky `auto` permission to what the selected harness row actually
// honors (chat-tile.tsx's `nextStepSettings`). `MOCK_HOST_CLIENT.request`
// below never resolves, so the real `agent.gui.listHarnesses` query is
// permanently pending - this test state is the only way to hand the tile a
// settled row. Left empty, it reproduces the suite's pre-existing "catalog
// never answers" default for every other test in this file.
const harnessCatalogTestState = vi.hoisted<{
  harnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  toolbarModelsReady: boolean;
  pendingModelsProfileId: string | null;
  failedModelsProfileId: string | null;
}>(() => ({
  harnesses: [],
  toolbarModelsReady: false,
  pendingModelsProfileId: null,
  failedModelsProfileId: null,
}));
// The one host this suite runs on. The mocked binding/directory, the tile
// fixtures, and the per-host run-settings buckets all key off it, so they
// cannot drift apart into a fixture that tests a host the tile never sees.
// Hoisted because the module mocks below read it from their factories.
const { HOST_ID } = vi.hoisted(() => ({ HOST_ID: "host-test" }));

const EMPTY_BROWSER_SESSIONS_STATE: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: true,
  canMaterializeElectron: false,
  connectionGeneration: 0,
  items: [],
  viewports: {},
  setViewport: () => Promise.reject(new Error("not used")),
  reportViewport: () => undefined,
  errorMessage: null,
  retry: () => undefined,
  openTab: () => Promise.reject(new Error("not used")),
  prepareOpenTab: () => {
    throw new Error("not used");
  },
  closeTab: () => Promise.resolve(),
  attachTab: () => Promise.reject(new Error("not used")),
  moveTab: () => Promise.reject(new Error("not used")),
};

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: (props: {
      readonly surface: {
        readonly hostId: string;
        readonly ownerId: string;
        readonly bindingResolved: boolean;
        readonly inFlightWorktreeIntent: WorktreeIntent | null;
        readonly failedWorktreePaths: readonly string[];
        readonly isOwnerActive: boolean;
        readonly hasActiveTurn: boolean;
      };
    }) => {
      workspaceSelectorTestState.hostIds.push(props.surface.hostId);
      workspaceSelectorTestState.ownerIds.push(props.surface.ownerId);
      workspaceSelectorTestState.inFlightWorktreeIntent =
        props.surface.inFlightWorktreeIntent;
      workspaceSelectorTestState.failedWorktreePaths =
        props.surface.failedWorktreePaths;
      workspaceSelectorTestState.isOwnerActive = props.surface.isOwnerActive;
      workspaceSelectorTestState.hasActiveTurn = props.surface.hasActiveTurn;
      if (!props.surface.bindingResolved) {
        loadingSurfaceTestState.unresolvedWorkspaceRenderCount += 1;
      }
      return (
        <div
          data-testid="host-workspace-selector"
          data-binding-resolved={String(props.surface.bindingResolved)}
        />
      );
    },
    ActiveHostWorkspaceControls: () => null,
  }),
);

const MOCK_HOST_CLIENT = {
  request: (
    method: string,
    params:
      | { readonly chatId?: string; readonly settings?: ChatRunSettings }
      | undefined,
  ) => {
    workspaceRpcTestState.methods.push(method);
    if (method === "chat.prestartRuntime" && params?.settings !== undefined) {
      workspaceRpcTestState.prestartSettings.push(params.settings);
    }
    if (
      method === "epic.updateChatRunSettings" &&
      params?.chatId !== undefined
    ) {
      workspaceRpcTestState.settingsWrites.push({
        hostId: HOST_ID,
        chatId: params.chatId,
      });
      if (params.settings !== undefined) {
        workspaceRpcTestState.writtenRunSettings.push(params.settings);
      }
      return Promise.resolve({ updated: true });
    }
    return new Promise(() => {});
  },
  requestWithSignal: <Method extends keyof HostRpcRegistry & string>(
    method: Method,
    _params: RequestOfMethod<HostRpcRegistry, Method>,
    _signal: AbortSignal | undefined,
  ) => {
    workspaceRpcTestState.methods.push(method);
    return new Promise<never>(() => {});
  },
  getActiveHostId: () => HOST_ID,
  // The merged render tree reaches `client?.getActiveHost()` (owner-identity /
  // stream-runtime seam x #1227's in-tile fork dialog) - a partial client
  // mock fails every case in this file at once through the error boundary.
  getActiveHost: () => MOCK_HOST_ENTRY,
  getRequestContextUserId: () => "user-test",
  onChange: () => () => undefined,
};
const MOCK_HOST_ENTRY = {
  hostId: HOST_ID,
  label: "Test host",
  kind: "local" as const,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  streamUrl: "ws://127.0.0.1:1/stream",
};
const MOCK_HOST_DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  findById: (hostId: string) =>
    hostId === MOCK_HOST_ENTRY.hostId ? MOCK_HOST_ENTRY : null,
};

// The directory list the reachability hook reads. `null` leaves the real hook
// in charge (this file mounts no host binding, so it answers nothing); a case
// that needs the directory to name a host sets it and `afterEach` clears it.
// What the task says of the chat's host, and the viewer's sandbox list, when
// a case sets them; otherwise the real reads answer.
const taskSandboxTestState = vi.hoisted(
  (): {
    task: TaskSandboxHost | null;
    sandboxes: SandboxSummary[] | null;
    personalEnvironmentId: string | null;
  } => ({
    task: null,
    sandboxes: null,
    personalEnvironmentId: null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: () => {
      const real = actual.useSandboxList();
      const sandboxes = taskSandboxTestState.sandboxes;
      return sandboxes === null
        ? real
        : { ...real, data: { sandboxes }, isLoading: false };
    },
  };
});
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-subscription", () => ({
  useSandboxSetupSubscription: (
    _hostId: string,
    _epicId: string,
    _enabled: boolean,
  ) => ({ lastEvent: null }),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-sandbox-end")>();
  return {
    ...actual,
    useTaskSandboxHost: (epicId: string, hostId: string | null) => {
      const real = actual.useTaskSandboxHost(epicId, hostId);
      return taskSandboxTestState.task ?? real;
    },
  };
});

const PERSONAL_SANDBOX_ENVIRONMENT = "env-personal";

const directoryListTestState = vi.hoisted(() => ({
  entries: null as readonly HostDirectoryEntry[] | null,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/host/use-host-directory-list-query")
    >();
  const useHostDirectoryList = () => {
    const real = actual.useHostDirectoryList();
    const entries = directoryListTestState.entries;
    if (entries === null) return real;
    return { ...real, data: entries, fetchStatus: "idle" as const };
  };
  return {
    ...actual,
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data:
      taskSandboxTestState.personalEnvironmentId === null
        ? undefined
        : {
            environments: [
              {
                environmentId: taskSandboxTestState.personalEnvironmentId,
                ownerKind: "user",
              },
            ],
          },
    error: null,
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));

// ENUMERATES deliberately - do NOT convert to an `importOriginal` spread.
// `@/lib/host` is a barrel of provider-coupled hooks, so the un-overridden
// residue is not inert: spreading leaks the real `useAuthService` into
// `EpicSessionProvider` -> `useStreamAuthRevalidator`, which throws "Host
// runtime hooks must be used inside a <HostRuntimeProvider>" from deep inside
// an unrelated component (~55 tests across these files). Enumeration fails the
// useful way instead: vitest names the missing export and the module.
// The cloud catalogue: the real read, unless a test says what it answered.
const sandboxCatalogueTestState = vi.hoisted(() => ({
  catalogue: null as SandboxCatalogue | null,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
      >();
    return {
      ...actual,
      useSandboxCatalogue: (enabled: boolean) => {
        const result = actual.useSandboxCatalogue(enabled);
        return sandboxCatalogueTestState.catalogue === null
          ? result
          : { ...result, data: sandboxCatalogueTestState.catalogue };
      },
    };
  },
);

// Spy on the sanitising markup parser every file icon runs on render, so a
// test can count how many rows re-rendered without reading component internals.
const trustedMarkupSpy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/trusted-markup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trusted-markup")>();
  return {
    ...actual,
    trustedMarkupToReactNodes: (
      ...args: Parameters<typeof actual.trustedMarkupToReactNodes>
    ) => {
      trustedMarkupSpy.calls += 1;
      return actual.trustedMarkupToReactNodes(...args);
    },
  };
});

// Same idea for the dock's todo rows: they draw one pending-status icon each.
const pendingTodoIconSpy = vi.hoisted(() => ({ renders: 0 }));
vi.mock("lucide-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react")>();
  const ActualCircleDashed = actual.CircleDashed;
  return {
    ...actual,
    CircleDashed: (props: ComponentProps<typeof ActualCircleDashed>) => {
      pendingTodoIconSpy.renders += 1;
      return <ActualCircleDashed {...props} />;
    },
  };
});

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => null,
  useHostDirectory: () => MOCK_HOST_DIRECTORY,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostClient: () => MOCK_HOST_CLIENT,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => MOCK_HOST_CLIENT,
}));

// useEpicCreateChatForHost (called inside ChatForkDialog) uses
// useTabHostClient, which calls useHostClient from @/lib/host/runtime
// directly (bypassing the barrel mock above). Mocking the hook directly avoids
// having to replicate the full @/lib/host/runtime export surface.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => MOCK_HOST_CLIENT,
}));

// The plan card's modal reads the resolved theme; this tree mounts no
// ThemeProvider. Same stub as plan-segment's own suite.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

// The composer's send button places Stop beside Send on a phone-width
// viewport; jsdom is desktop-width, so the phone case flips this explicitly.
const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.mobile,
}));

// The tile subscribes to the command catalog itself, because its next-step /
// compact / implement-plan sends bypass the composer and its picker store. The
// mocked host client above never resolves a request, so without this the
// catalog would stay loading forever and every `$` prompt would (correctly) be
// left as prose. Serve one skill so the gated conversion has something to
// resolve; unknown names still fall through to the ungated `/` fallback.
vi.mock("@/hooks/composer/use-slash-commands", async (importOriginal) => ({
  // Spread the real module rather than listing exports: the tile also imports
  // `NO_LOCAL_SLASH_COMMANDS` from here, and a hand-listed factory silently
  // breaks every test in this file the next time an export is added.
  ...(await importOriginal<
    typeof import("@/hooks/composer/use-slash-commands")
  >()),
  useSlashCommands: () => ({
    data: [
      {
        harnessId: "claude",
        name: "traycer-implement",
        description: "Implement a ticket",
        argumentHint: null,
        kind: "skill",
        metadata: { path: "/repo/.agents/skills/traycer-implement/SKILL.md" },
        source: "provider",
        preview: {
          kind: "text",
          primary: "Implement a ticket",
          secondary: null,
          mono: false,
        },
      },
    ],
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(undefined),
  }),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicCreateChatForHost: () => ({
    mutate: forkCreateTestState.mutate,
    isPending: false,
  }),
  // The fork dialog creates on the SELECTED host's client, not the tab's, so
  // the tab-scoped wrapper above no longer intercepts its submit. Stubbing
  // only that wrapper left the spread's REAL client hook in place: the fork
  // ran for real, the spy recorded nothing, and the assertion read `[0]` off
  // an undefined call.
  //
  // Unlike the wrapper above - which the tile tree reads for `mutate` and
  // `isPending` alone - this hook has consumers that call `reset()` and read
  // the result channel, so the stub carries the WHOLE `UseMutationResult`
  // surface. A partial one type-checks (the factory is untyped) and then
  // fails every case in the file at once on a member the test never mentions.
  useEpicCreateChatForHostClient: () => ({
    mutate: forkCreateTestState.mutate,
    isPending: false,
    reset: forkCreateTestState.reset,
    error: null,
    variables: null,
    data: null,
    isError: false,
    isSuccess: false,
    isIdle: true,
    status: "idle",
    failureCount: 0,
    failureReason: null,
    isPaused: false,
    submittedAt: 0,
    context: null,
    mutateAsync: () => Promise.resolve(undefined),
  }),
}));

// HarnessModelPickerImpl (mounted inside the tile tree via the composer
// toolbar) resolves the create-profile gate's client through
// useHostClientForHostId, which unconditionally calls useHostClientFor,
// which calls useHostClient from @/lib/host/runtime directly (same barrel
// bypass as useTabHostClient above). Stub the hook directly, mirroring
// harness-model-picker.test.tsx's convention for this exact hook - null is a
// production-legitimate value (useProvidersListForClient/useHostQuery own the
// client === null disabled gate) so no consumer downstream needs a real
// client here.
//
// The fork dialog is the exception, and only since it began creating on the
// SELECTED host's client: its submit reads `getActiveHostId()` back off that
// client and RETURNS EARLY when it cannot resolve one, so a blanket `null`
// turned every fork submit in this file into a silent no-op. This suite's own
// host therefore resolves; every other id still answers null, leaving the
// gate's downstream queries disabled exactly as before.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: (hostId: string | null) =>
    hostId === HOST_ID ? MOCK_HOST_CLIENT : null,
}));

// The chat registry now OWNS its transport (built in its factory) and drives
// tests through the `__setChatStreamClientFactoryForTests` override, so it no
// longer consumes these per-tile hooks. They're stubbed only so any other
// consumer in the tile tree never builds a real socket under jsdom.
vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

// Dictation reads the person's selected host through its own surface binding;
// these tiles do not exercise it.
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  // No stream client means nothing has been negotiated yet, which is what
  // `null` says - the tile's Shells menu reads this and stays quiet.
  useStreamMethodSupport: () => null,
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

// The Epic session resolves its host through the selection authority's derived
// pointer, not the active-host projection above - seed the
// decider at its own name (the convention in epic-shell-usage-entry-point).
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
}));

// The tile's record gate consults `epic.listCloudChats` for a chat with no
// local doc record (post-sweep that is the ordinary
// state of a healthy owned chat, so the published row is the only local
// evidence left that it exists). Driven from test state at the hook boundary
// so a test can put this suite's chat in or out of the cloud list; `data` is
// always DEFINED so "not cloud-known" is a settled answer rather than a
// pending one.
//
// Rows are built as WHOLE `CloudChatSummary` values: the consumer reads
// `isOwnedByViewer` as well as `identity`, and an enumerating factory answers
// `undefined` for whatever it forgot - which a boolean predicate reads as
// "not the viewer's", silently re-closing the gate this exists to open. The
// return annotation is the gate: the next field the row gains fails
// `compile` here instead of quietly turning these tests red in CI.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({
    data: {
      chats: [...cloudChatListTestState.knownChatIds].map(
        (chatId): CloudChatSummary => ({
          identity: {
            taskId: EPIC_ID,
            chatId,
            ownerUserId:
              cloudChatListTestState.collaboratorRowHostId === null
                ? "owner-1"
                : "collaborator-1",
          },
          ownerHostId: cloudChatListTestState.collaboratorRowHostId ?? HOST_ID,
          createdAt: 1,
          visibility: "task",
          title: null,
          isTitleEditedByUser: false,
          parentChatId: null,
          isArchived: false,
          runSettingsSummary: null,
          metadataUpdatedAt: 1,
          headSha256: null,
          publishedAt: null,
          throughRecordSeq: null,
          isOwnedByViewer:
            cloudChatListTestState.collaboratorRowHostId === null,
        }),
      ),
    },
    isError: false,
    isPending: false,
    isFetching: false,
  }),
}));

// The composer's client-scoped `providers.list`. `null` leaves the real query,
// which `MOCK_HOST_CLIENT` never answers.
const composerProvidersTestState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    providers: null as ReadonlyArray<ProviderCliState> | null,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** A new list answer for tiles already mounted. */
    publish: (providers: ReadonlyArray<ProviderCliState>): void => {
      state.providers = providers;
      listeners.forEach((listener) => listener());
    },
  };
  return state;
});
const draftImageResolverTestState = vi.hoisted(() => ({
  hash: null as string | null,
  pending: null as Promise<ImageBytes | null> | null,
  bytes: null as ImageBytes | null,
  calls: [] as string[],
}));
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >();
    const { useSyncExternalStore } = await import("react");
    return {
      ...actual,
      useProvidersListForClient: (
        client: Parameters<typeof actual.useProvidersListForClient>[0],
        activity: Parameters<typeof actual.useProvidersListForClient>[1],
      ) => {
        const query = actual.useProvidersListForClient(client, activity);
        const providers = useSyncExternalStore(
          composerProvidersTestState.subscribe,
          () => composerProvidersTestState.providers,
        );
        if (providers === null) return query;
        return {
          ...query,
          data: { providers },
          status: "success" as const,
          isStale: false,
          fetchStatus: "idle" as const,
        };
      },
    };
  },
);
vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/resolve-draft-image-bytes")
    >();
  return {
    ...actual,
    resolveDraftImageBytes: (
      hash: string,
      target: Parameters<typeof actual.resolveDraftImageBytes>[1],
    ) => {
      if (hash !== draftImageResolverTestState.hash) {
        return actual.resolveDraftImageBytes(hash, target);
      }
      draftImageResolverTestState.calls.push(hash);
      return (
        draftImageResolverTestState.pending ??
        Promise.resolve(draftImageResolverTestState.bytes)
      );
    },
  };
});

// `useGuiHarnessCatalogForClient` supplies the lower next-step surfaces. The
// composer toolbar's host/model query stays pending unless a test explicitly
// supplies a settled target catalog below.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >();
  return {
    ...actual,
    useGuiHarnessCatalogForClient: () => ({
      harnesses: harnessCatalogTestState.harnesses,
      harnessesLoading: false,
      harnessesError: null,
      modelsLoading: false,
    }),
    useGuiHarnessesQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessesQueryForClient>[0],
      activity: Parameters<typeof actual.useGuiHarnessesQueryForClient>[1],
    ) => {
      const query = actual.useGuiHarnessesQueryForClient(client, activity);
      if (!harnessCatalogTestState.toolbarModelsReady) return query;
      return {
        ...query,
        data: { harnesses: harnessCatalogTestState.harnesses },
        isPending: false,
        isError: false,
        error: null,
      };
    },
    useGuiHarnessModelsQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[0],
      harnessId: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[1],
      workingDirectory: Parameters<
        typeof actual.useGuiHarnessModelsQueryForClient
      >[2],
      activity: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[3],
    ) => {
      const query = actual.useGuiHarnessModelsQueryForClient(
        client,
        harnessId,
        workingDirectory,
        activity,
      );
      if (!harnessCatalogTestState.toolbarModelsReady) return query;
      if (
        harnessCatalogTestState.pendingModelsProfileId !== null &&
        harnessCatalogTestState.pendingModelsProfileId === activity.profileId
      ) {
        return {
          ...query,
          data: undefined,
          isPending: true,
          isError: false,
          error: null,
        };
      }
      if (
        harnessCatalogTestState.failedModelsProfileId !== null &&
        harnessCatalogTestState.failedModelsProfileId === activity.profileId
      ) {
        return {
          ...query,
          data: undefined,
          isPending: false,
          isError: true,
          error: null,
        };
      }
      const modelCatalog = harnessCatalogTestState.harnesses.find(
        (row) => row.id === harnessId,
      );
      return {
        ...query,
        data:
          modelCatalog === undefined
            ? undefined
            : { harnessId, models: modelCatalog.models },
        isPending: modelCatalog === undefined,
        isError: false,
        error: null,
      };
    },
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { HostRpcRegistry } from "@/lib/host";
import {
  ChatTile,
  ChatTileSessionView,
} from "@/components/epic-canvas/renderers/chat-tile";
import * as chatPrewarmHandoff from "@/components/epic-canvas/chat-prewarm-handoff";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  chatTranscriptEventRowId,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { scopedChatOpenId } from "@/stores/chats/open-store-scope";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { toast } from "sonner";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  taskArtifactIds,
} from "@/lib/bots-in-tasks/classify-task-chat";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TestEpicSessionWrapper } from "./test-epic-session";
import { createEpicSessionTestHarness } from "./test-epic-session-harness";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatSessionStoreHandle,
  ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatActiveTurn,
  ChatApprovalState,
  ChatPendingInterviewState,
  ChatQueuedItem,
  ChatRunSettings,
  ChatRunStatus,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type {
  WorktreeBinding,
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/senders";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV18,
} from "@traycer/protocol/host/epic/chat-records";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  getFocusedComposerControls,
  resetFocusedComposerControlsForTests,
} from "@/lib/commands/composer-controls-registry";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { TaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { __chainCountForTests } from "@/lib/chats/chat-run-settings-write-queue";
import {
  convertReplicaChat,
  createPublishedChatSessionHandle,
} from "@/lib/chats/published-chat-session";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const EPIC_ID = "epic-chat-tile";
const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: HOST_ID,
};
let pendingTabShellMounts = 0;

function PendingMoveTabShell() {
  const [mountId] = useState(() => {
    pendingTabShellMounts += 1;
    return pendingTabShellMounts;
  });
  return (
    <div data-testid="pending-move-tab-shell" data-mount-id={mountId}>
      <ChatTile
        node={CHAT_ARTIFACT}
        viewTabId="tab-test"
        tileId="pane-test"
        isActive
      />
    </div>
  );
}
const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
const RESTING_COPY_SANDBOX = {
  kind: "resting" as const,
  sandbox: sandboxSummaryFixture({
    id: "sbx-resting-copy",
    hostId: "owner-sandbox-host",
    state: "stopped",
    displayName: "resting-copy",
  }),
  configuration: { kind: "personal" as const },
};
const QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Queued prompt" }],
    },
  ],
};
const SECOND_QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Second queued prompt" }],
    },
  ],
};
const PENDING_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "pending message" }],
    },
  ],
};
const MOBILE_SEND_IMAGE_HASH = "f".repeat(64);
const MOBILE_SEND_IMAGE_DRAFT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "mobile-send-image",
            fileName: "mobile.png",
            hash: MOBILE_SEND_IMAGE_HASH,
            b64content: null,
            mimeType: "image/png",
            size: 4,
            byHashEligible: true,
          },
        },
        { type: "text", text: "mobile first draft" },
      ],
    },
  ],
};
const QUEUED_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "queued-model",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const UPDATED_QUEUE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-live",
  permissionMode: "full_access",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const INITIAL_HANDOFF_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Initial landing prompt" }],
    },
  ],
};
const INITIAL_HANDOFF_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-handoff",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const SESSION_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-live",
  permissionMode: "full_access",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
// `SESSION_SETTINGS` twin with `permissionMode: "auto"`, for the next-step
// clamp cases. Installed as the CHAT'S OWN persisted settings (rather than
// set through the composer toolbar) so a later snapshot carrying the same
// tuple never trips `authoritativeSettingsChanged` in the session store and
// silently overwrites it with an unrelated value.
const AUTO_SESSION_SETTINGS: ChatRunSettings = {
  ...SESSION_SETTINGS,
  permissionMode: "auto",
};

interface ChatHarness {
  readonly sent: ChatSubscribeClientFrame[];
  install(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
  ): void;
  installWithSettings(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
  ): void;
  /**
   * `installWithSettings` plus the chat's own event log. The composer seeds
   * itself off the FIRST snapshot, so a fact carried by an event - import
   * provenance is the one that matters here - has to be in that snapshot;
   * re-emitting it later tests a chat that was already seeded without it.
   */
  installWithEvents(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
    events: ReadonlyArray<ChatEvent>,
  ): void;
  installDeferred(): void;
  streamCreations(): number;
  callbacks(): ChatStreamCallbacks;
  teardown(): void;
}

const harness = createEpicSessionTestHarness(EPIC_ID);
const chatHarness = createChatHarness();

function seedDocWithChat(doc: Y.Doc): void {
  const epic = doc.getMap("epic");
  const chats = new Y.Map<unknown>();
  const chat = new Y.Map<unknown>();
  chat.set("id", CHAT_ARTIFACT.id);
  chat.set("title", CHAT_ARTIFACT.name);
  chat.set("parentId", null);
  chat.set("createdAt", 0);
  chat.set("updatedAt", 0);
  const messages = new Y.Array<unknown>();
  messages.push([
    {
      role: "user",
      content: "Stale Epic Y.Doc chat content",
      timestamp: 1,
    },
  ]);
  chat.set("messages", messages);
  chats.set(CHAT_ARTIFACT.id, chat);
  epic.set("title", "Epic Chat Tile");
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", chats);
}

function createChatHarness(): ChatHarness {
  const sent: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  let streamCreations = 0;
  const installStream = (
    snapshot: {
      readonly access: "owner" | "viewer";
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly settings: ChatRunSettings | null;
      readonly events: ReadonlyArray<ChatEvent>;
    } | null,
  ): void => {
    __setChatStreamClientFactoryForTests((_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      streamCreations += 1;
      if (snapshot !== null) {
        setTimeout(() => {
          nextCallbacks.onConnectionStatus("open", null, null, null);
          emitChatSnapshotWithMessages({
            callbacks: nextCallbacks,
            access: snapshot.access,
            queueItems: snapshot.queueItems,
            settings: snapshot.settings,
            events: snapshot.events,
            messages: [hostUserMessage()],
            activeTurn: null,
          });
        }, 0);
      }
      const client: ChatStreamClientHandle = {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        close: () => undefined,
      };
      return client;
    });
  };
  const installWithEvents = (
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
    events: ReadonlyArray<ChatEvent>,
  ): void => {
    installStream({
      access,
      queueItems,
      settings,
      events,
    });
  };
  const installWithSettings = (
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
  ): void => {
    installWithEvents(access, queueItems, settings, []);
  };
  return {
    sent,
    install: (access, queueItems) => {
      installWithSettings(access, queueItems, null);
    },
    installWithSettings,
    installWithEvents,
    installDeferred: () => installStream(null),
    streamCreations: () => streamCreations,
    callbacks: () => {
      if (callbacks === null) throw new Error("expected chat callbacks");
      return callbacks;
    },
    teardown: () => {
      __setChatStreamClientFactoryForTests(null);
      __getChatSessionRegistryForTests().disposeAll();
      sent.length = 0;
      callbacks = null;
      streamCreations = 0;
    },
  };
}

function emitChatSnapshot(
  callbacks: ChatStreamCallbacks,
  access: "owner" | "viewer",
  queueItems: ReadonlyArray<ChatQueuedItem>,
  settings: ChatRunSettings | null,
): void {
  emitChatSnapshotWithMessages({
    callbacks,
    access,
    queueItems,
    settings,
    messages: [hostUserMessage()],
    activeTurn: null,
  });
}

function runStatusForActiveTurn(
  activeTurn: ChatActiveTurn | null,
): ChatRunStatus {
  if (activeTurn === null) return "idle";
  if (activeTurn.status === "stopping") return "stopping";
  return "running";
}

function emitChatSnapshotWithMessages(input: {
  readonly callbacks: ChatStreamCallbacks;
  readonly access: "owner" | "viewer";
  readonly queueItems: ReadonlyArray<ChatQueuedItem>;
  readonly settings: ChatRunSettings | null;
  readonly messages: ReadonlyArray<Message>;
  readonly events?: ReadonlyArray<ChatEvent>;
  readonly accumulatedFileChanges?: ReadonlyArray<ChatAccumulatedFileChange>;
  readonly activeTurn: ChatActiveTurn | null;
  readonly pendingInterviews?: ReadonlyArray<ChatPendingInterviewState>;
  readonly managedCommands?: ReadonlyArray<ManagedCommand>;
  readonly messageDelivery?: ChatMessageDeliveryV142 | null;
  readonly worktreeBinding?: WorktreeBinding | null;
  /** Whether the person may act; by default, only an owner may. */
  readonly canAct?: boolean;
}): void {
  input.callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    snapshot: {
      chat: {
        id: CHAT_ARTIFACT.id,
        parentId: null,
        userId: "owner-1",
        hostId: "test-host",
        title: CHAT_ARTIFACT.name,
        createdAt: 0,
        updatedAt: 0,
        isTitleEditedByUser: false,
        settings: input.settings,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [...input.messages],
        events: [...(input.events ?? [])],
        archivedAt: null,
        pinnedUserProviderHandle: null,
        lastDeliveredRolesDigest: null,
      },
      access: {
        role: input.access,
        ownerUserId: "owner-1",
        canAct: input.canAct ?? input.access === "owner",
      },
      queue: { status: "idle", items: [...input.queueItems] },
      runStatus: runStatusForActiveTurn(input.activeTurn),
      activeTurn: input.activeTurn,
      pendingApprovals: [],
      pendingInterviews: [...(input.pendingInterviews ?? [])],
      worktreeBinding:
        input.worktreeBinding === undefined
          ? testWorktreeBinding()
          : input.worktreeBinding,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [...(input.accumulatedFileChanges ?? [])],
      managedCommands: [...(input.managedCommands ?? [])],
      heldUpdates: [],
      portForwards: [],
      messageDelivery: input.messageDelivery,
    },
  });
}

function testWorktreeBinding(): WorktreeBinding {
  return {
    entries: [
      {
        workspacePath: "/Users/test/project",
        mode: "local",
        repoIdentifier: null,
        worktreePath: null,
        branch: "main",
        isPrimary: true,
        isImported: false,
        setupState: "not_required",
        setupTerminalSessionId: null,
        setupExitCode: null,
        setupFailedAt: null,
        createdAt: 1,
        ownedSubmodules: [],
      },
    ],
  };
}

function userSenderMessage(
  messageId: string,
  sender: UserMessageSender,
  text: string,
): Message {
  return {
    role: "user",
    messageId,
    sender,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

function chatStarterRecord(starterUserId: string | null): ChatRecordSummaryV17 {
  return {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: "owner-1",
    originHostId: HOST_ID,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    head: null,
    ...(starterUserId === null ? {} : { starterUserId }),
  };
}

function installHostDirectory(rows: ReadonlyArray<HostDirectoryEntry>): void {
  const byId = new Map(rows.map((row) => [row.hostId, row]));
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => byId.get(hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

function publishChatStarter(starterUserId: string | null): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  act(() => {
    handle.store
      .getState()
      .applyChatRecords([chatStarterRecord(starterUserId)], null);
  });
}

function hostUserMessage(): Message {
  return {
    role: "user",
    messageId: "message-1",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Host chat content" }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

const EDIT_IMAGE_HASH = "e".repeat(64);
const EDIT_IMAGE_BYTES = 3 * 1024 * 1024;

/**
 * The fixture message, carrying one hash-only image the edit will inherit.
 *
 * Spelled out rather than spread over {@link hostUserMessage}: `Message` is a
 * union discriminated on `role`, and a spread-then-override object literal is
 * checked against the whole union at once, which resolves to the assistant
 * member and rejects `message`. The discriminant has to be written here.
 */
function hostUserMessageWithImage(): Message {
  return {
    role: "user",
    messageId: "message-1",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "edit-img-1",
                  fileName: "shot.png",
                  hash: EDIT_IMAGE_HASH,
                  b64content: null,
                  mimeType: "image/png",
                  size: EDIT_IMAGE_BYTES,
                  byHashEligible: true,
                },
              },
              { type: "text", text: "Host chat content" },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

/**
 * Free space in the image byte budget, to the byte.
 *
 * Binary-searched through the only observable the module exposes - what it
 * will and will not admit - because the answer has to be a DELTA here: this
 * tile mounts a real composer, and asserting an absolute figure would pin
 * whatever else that composer happens to be holding. Every probe releases, so
 * measuring never changes the thing measured.
 */
function measureFreeImageBytes(): number {
  let admissible = 0;
  let refused = LANDING_IMAGE_BUDGET_BYTES + 1;
  while (refused - admissible > 1) {
    const mid = Math.floor((admissible + refused) / 2);
    const reservation = tryReserveLandingImageBudget([
      { hash: null, bytes: mid },
    ]);
    if (reservation === null) {
      refused = mid;
      continue;
    }
    reservation.release();
    admissible = mid;
  }
  return admissible;
}

// Neither this suite's remembered pair (Claude) nor its default provider
// (Codex), so a settings tuple that names it can only have come from the
// import provenance.
const IMPORTED_SOURCE_PROVIDER = "opencode";

/**
 * The provenance session import writes as an imported chat's first event. It is
 * the only record of which provider the transcript came from - such a chat's own
 * `ChatRunSettings` stays null whenever the source listed no model at import
 * time, which is exactly when the composer has to fall back to something.
 */
function chatImportedEvent(): ChatEvent {
  return {
    eventId: "event-imported",
    type: "chat.imported",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {
      sourceProvider: IMPORTED_SOURCE_PROVIDER,
      nativeSessionId: "native-session-1",
      importedAt: 1,
      sourceCwd: "/Users/test/project",
    },
  };
}

const DELIVERED_A2A_MESSAGE_ID = "message-delivered-a2a";

/**
 * The shape a communication-graph `gui_message` origin ref points at: an A2A
 * message delivered into the RECEIVING chat, which lands as a user row.
 */
function deliveredA2aUserMessage(): Message {
  return {
    ...hostUserMessage(),
    messageId: DELIVERED_A2A_MESSAGE_ID,
    timestamp: 5,
  };
}

/**
 * A `agent.gui.listHarnesses` row shaped for `harnessCatalogTestState`,
 * filling in every field the schema requires with a value that never
 * constrains anything this suite tests except `supportedPermissionModes`.
 */
function harnessCatalogRow(overrides: {
  readonly id: GuiHarnessCatalogEntry["id"];
  readonly supportedPermissionModes: GuiHarnessCatalogEntry["supportedPermissionModes"];
}): GuiHarnessCatalogEntry {
  return {
    id: overrides.id,
    label: overrides.id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: overrides.supportedPermissionModes,
    nativeAutoJudge: false,
    availabilityPending: false,
    models: [],
    modelsLoading: false,
    modelsError: null,
  };
}

function modelCatalogRow(
  harnessId: GuiHarnessCatalogEntry["id"],
  slug: string,
): GuiHarnessCatalogEntry["models"][number] {
  return guiAgentModelOptionSchema.parse({
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: ["low", "medium", "high"].map((id) => ({
      id,
      label: id,
      description: null,
    })),
    metadata: {},
  });
}

function codexModelWithRunOptions(
  slug: string,
  effortIds: ReadonlyArray<string>,
  defaultReasoningEffort: string,
  serviceTierIds: ReadonlyArray<string>,
): GuiHarnessCatalogEntry["models"][number] {
  return {
    ...modelCatalogRow("codex", slug),
    defaultReasoningEffort,
    supportedReasoningEfforts: effortIds.map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: serviceTierIds[0] ?? null,
    supportedServiceTiers: serviceTierIds.map((id) => ({
      id,
      label: id,
      description: null,
    })),
  };
}

function replaceCodexModels(models: GuiHarnessCatalogEntry["models"]): void {
  harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
    (row) => (row.id === "codex" ? { ...row, models } : row),
  );
}

function installResolvedToolbarCatalog(): void {
  harnessCatalogTestState.toolbarModelsReady = true;
  harnessCatalogTestState.harnesses = [
    {
      ...harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: ["supervised", "full_access"],
      }),
      models: [modelCatalogRow("claude", "claude-live")],
    },
    {
      ...harnessCatalogRow({
        id: "codex",
        supportedPermissionModes: ["supervised"],
      }),
      models: [modelCatalogRow("codex", "queued-model")],
    },
  ];
}

function nextStepsAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "next-steps-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "next-steps-block",
        text: [
          "<TRAYCER_NEXT_STEPS>",
          "Implementation is complete.",
          "",
          "- [] /implementation-validation all",
          "</TRAYCER_NEXT_STEPS>",
        ].join("\n"),
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    timestamp: 2,
    turnId: "turn-next-steps",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

const AGENT_PROSE = "Let me look at the repo before I answer.";

/** A finished turn whose only output is the agent's own prose. */
function proseAssistantMessage(): Message {
  // `Message` is a union on `role`: narrow before overriding its fields.
  const base = nextStepsAssistantMessage();
  if (base.role !== "assistant") throw new Error("expected an assistant row");
  return {
    ...base,
    messageId: "prose-msg",
    blocks: [
      {
        type: "text",
        blockId: "prose-block",
        text: AGENT_PROSE,
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    turnId: "turn-prose",
  };
}

/** One of several records one assistant turn folds together. */
function foldedTurnRecord(messageId: string, timestamp: number): Message {
  return {
    role: "assistant",
    messageId,
    startedAt: timestamp,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `text-${messageId}`,
        text: `Output of ${messageId}`,
        status: "completed",
        timestamp,
        providerNotice: null,
      },
    ],
    timestamp,
    turnId: "turn-folded",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

const SUBAGENT_BLOCK_ID = "subagent-block-1";

/** An assistant turn holding one subagent card with a conversation of its own. */
function subagentAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "subagent-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "subagent",
        blockId: SUBAGENT_BLOCK_ID,
        agentType: null,
        name: "Mendel",
        task: "Investigate the lifecycle.",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp: 2,
        startedAt: 2,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
      {
        type: "text",
        blockId: "subagent-child-text",
        parentBlockId: SUBAGENT_BLOCK_ID,
        text: "Words only the subagent said.",
        status: "completed",
        timestamp: 3,
        providerNotice: null,
      },
    ],
    timestamp: 3,
    turnId: "turn-subagent",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function planAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "plan-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "plan",
        blockId: "plan:block-1",
        status: "completed",
        timestamp: 2,
        planStatus: "ready",
        planId: "plan-1",
        harnessId: "codex",
        source: {
          harnessId: "codex",
          sessionId: "session-1",
          turnId: "turn-plan",
          kind: "structured",
        },
        title: "Renderer plan",
        summary: "Preview-only plan body",
        markdownPreview: "## Preview-only plan body",
        fullContentRef: null,
        approvalId: null,
        supersededByPlanId: null,
        metadata: null,
        steps: [
          {
            id: "step-1",
            text: "Wire it",
            status: "pending",
            activeForm: null,
          },
        ],
        actions: [],
      },
    ],
    timestamp: 2,
    turnId: "turn-plan",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

// The `$` sibling of the fixture above. Kept separate rather than parameterized
// because every other next-step case asserts against the `/` prompt text.
function skillNextStepsAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "next-steps-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "next-steps-block",
        text: [
          "<TRAYCER_NEXT_STEPS>",
          "Implementation is complete.",
          "",
          "- [] $traycer-implement Implement the runtime ticket.",
          "</TRAYCER_NEXT_STEPS>",
        ].join("\n"),
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    timestamp: 2,
    turnId: "turn-next-steps",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function streamingInterviewAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "streaming-interview-msg",
    startedAt: 2,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "interview",
        blockId: "question-1",
        status: "streaming",
        timestamp: 3,
        toolName: "AskUserQuestion",
        title: "Need input",
        description: "One decision is required.",
        questions: [
          {
            questionId: null,
            question: "Which path should we take?",
            header: null,
            options: [
              { label: "Option A", description: null, preview: null },
              { label: "Option B", description: null, preview: null },
            ],
            multiSelect: false,
            allowsCustomAnswer: null,
          },
        ],
        answers: [],
        error: null,
        metadata: null,
        outcome: null,
        draftAnswers: [],
        settlement: null,
        diagnostics: [],
        delivery: null,
        settlementExtensions: {},
      },
    ],
    timestamp: 3,
    turnId: "turn-interview",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function answeredInterviewAssistantMessage(): Message {
  const message = streamingInterviewAssistantMessage();
  if (message.role !== "assistant") {
    throw new Error("expected assistant interview fixture");
  }
  return {
    ...message,
    blocks: [
      {
        type: "interview",
        blockId: "question-1",
        status: "completed",
        timestamp: 4,
        toolName: "AskUserQuestion",
        title: "Need input",
        description: "One decision is required.",
        questions: [
          {
            questionId: null,
            question: "Which path should we take?",
            header: null,
            options: [
              { label: "Option A", description: null, preview: null },
              { label: "Option B", description: null, preview: null },
            ],
            multiSelect: false,
            allowsCustomAnswer: null,
          },
        ],
        answers: [
          {
            questionId: null,
            question: "Which path should we take?",
            values: ["Option A"],
            notes: null,
            selection: null,
          },
        ],
        error: null,
        metadata: null,
        outcome: null,
        draftAnswers: [],
        settlement: null,
        diagnostics: [],
        delivery: null,
        settlementExtensions: {},
      },
    ],
    timestamp: 4,
    turnId: "turn-active",
  };
}

function skippedInterviewAssistantMessage(): Message {
  const message = answeredInterviewAssistantMessage();
  if (message.role !== "assistant") {
    throw new Error("expected assistant interview fixture");
  }
  return {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === "interview"
        ? {
            ...block,
            status: "errored" as const,
            answers: [],
            error: "Skipped by user",
          }
        : block,
    ),
  };
}

function runningActiveTurn(): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: "turn-active",
    status: "running",
    harnessId: "codex",
    model: "gpt-live",
    profileId: null,
    userMessageId: "message-1",
    startedAt: 3,
    updatedAt: 3,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function stoppingActiveTurn(): ChatActiveTurn {
  return {
    ...runningActiveTurn(),
    status: "stopping",
  };
}

function approvalState(
  approvalId: string,
  kind: ChatApprovalState["kind"],
): ChatApprovalState {
  return {
    kind,
    approvalId,
    toolName: kind === "plan" ? "plan" : "bash",
    description: "Review action",
    input: null,
    planId: kind === "plan" ? "plan-1" : null,
    actions: [],
    requestedAt: 4,
    reason: null,
    reviewing: null,
  };
}

function signInProfile(
  profileId: string,
  kind: "ambient" | "managed",
  authStatus: "authenticated" | "unauthenticated",
) {
  return legacyProfile({
    profileId,
    label: kind === "ambient" ? "Terminal account" : profileId,
    kind,
    enabled: true,
    authStatus,
  });
}

function signedOutTerminalProvider(
  providerId: "claude-code" | "codex",
  accountIds: readonly string[],
): ProviderCliState {
  return providerState({
    providerId,
    authStatus: "unauthenticated",
    profiles: [
      signInProfile("ambient", "ambient", "unauthenticated"),
      ...accountIds.map((profileId) =>
        signInProfile(profileId, "managed", "authenticated"),
      ),
    ],
  });
}

function installSignedOutCodexAccounts(): void {
  installResolvedToolbarCatalog();
  composerProvidersTestState.providers = [
    signedOutTerminalProvider("codex", [
      "profile-work",
      "profile-home",
      "profile-team",
      "profile-lab",
    ]),
  ];
}

function signedInTerminalCodex(): ProviderCliState {
  return providerState({
    providerId: "codex",
    authStatus: "authenticated",
    profiles: [
      signInProfile("ambient", "ambient", "authenticated"),
      signInProfile("profile-work", "managed", "authenticated"),
      signInProfile("profile-home", "managed", "authenticated"),
    ],
  });
}

/** Picks a Codex account through the composer's model picker. */
async function pickCodexAccount(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^queued-model/ }));
  fireEvent.keyDown(await screen.findByRole("button", { name: / profile: / }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: new RegExp(`^${name}`) }),
  );
  expect(
    await screen.findByRole("button", {
      name: new RegExp(` profile: ${name}`),
    }),
  ).not.toBeNull();
}

interface HydratedChat {
  readonly settings: ChatRunSettings | null;
  readonly messages: ReadonlyArray<Message>;
  readonly queueItems: ReadonlyArray<ChatQueuedItem>;
}

const BLANK_CHAT: HydratedChat = {
  settings: null,
  messages: [],
  queueItems: [],
};

/** Mounts the tile on a new session whose first snapshot is `chat`. */
async function openHydratedChat(chat: HydratedChat) {
  chatHarness.teardown();
  chatHarness.installDeferred();
  const rendered = renderChatTile();
  await advanceLegendListTime(0);
  act(() => {
    chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    emitChatSnapshotWithMessages({
      callbacks: chatHarness.callbacks(),
      access: "owner",
      queueItems: chat.queueItems,
      settings: chat.settings,
      messages: chat.messages,
      activeTurn: null,
    });
  });
  await settleLegendList();
  return rendered;
}

/** Replaces every local draft with the suite's typed one, and nothing else. */
function seedTypedDraft(): void {
  useComposerDraftStore.setState({
    drafts: {
      [chatDraftKey(CHAT_ADDRESS)]: {
        content: PENDING_DRAFT_CONTENT,
        selection: null,
        browserAnnotations: [],
        resetEpoch: 0,
        revision: 0,
        draftId: null,
        hostRevision: 0,
        lastTouchedAt: 0,
        generation: 0,
        syncedGeneration: 0,
        ownerHostId: null,
        origin: null,
        publication: null,
        supersedes: null,
        chatTitle: null,
        epicTitle: null,
      },
    },
  });
}

/** Presses Send and returns the settings on the outgoing frame. */
async function sendDraft(): Promise<ChatRunSettings> {
  const send = await screen.findByRole("button", { name: "Send" });
  await waitFor(() => expect(send).toHaveProperty("disabled", false));
  fireEvent.click(send);
  const frame = chatHarness.sent.find((sent) => sent.kind === "send");
  if (frame === undefined) throw new Error("expected send frame");
  return frame.settings;
}

function renderChatTile() {
  return renderChatTileWithNode(CHAT_ARTIFACT);
}

function renderChatTileWithNode(node: {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(chatTileTestTree(queryClient, true, node));
}

function renderSwitchableChatTile() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
  return {
    ...rendered,
    setChatVisible: (visible: boolean) => {
      rendered.rerender(chatTileTestTree(queryClient, visible, CHAT_ARTIFACT));
    },
  };
}

function chatTileTestTree(
  queryClient: QueryClient,
  chatVisible: boolean,
  node: {
    readonly id: string;
    readonly instanceId: string;
    readonly type: "chat";
    readonly name: string;
    readonly hostId: string;
  },
) {
  return chatTileProviders(
    queryClient,
    chatVisible ? (
      <ChatTile node={node} viewTabId="tab-test" tileId="pane-test" isActive />
    ) : null,
  );
}

function chatTileSessionViewTestTree(
  queryClient: QueryClient,
  handle: ChatSessionStoreHandle,
  isLiveSession: boolean,
) {
  return chatTileProviders(
    queryClient,
    <ChatTileSessionView
      handle={handle}
      node={CHAT_ARTIFACT}
      viewTabId="tab-resting-copy-test"
      tileId="pane-resting-copy-test"
      isActive
      currentEpicId={EPIC_ID}
      restingSandbox={RESTING_COPY_SANDBOX}
      readOnlyNotice={null}
      isLiveSession={isLiveSession}
      preContent={null}
    />,
  );
}

function renderRestingCopy(handle: ChatSessionStoreHandle) {
  act(() => {
    handle.store.setState({
      access: { role: "owner", ownerUserId: "owner-1", canAct: false },
      worktreeBinding: null,
      missingWorktreePaths: ["/Users/test/project"],
    });
  });
  workspaceSelectorTestState.hostIds.length = 0;
  workspaceSelectorTestState.ownerIds.length = 0;
  workspaceRpcTestState.methods.length = 0;
  workspaceRpcTestState.settingsWrites.length = 0;
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clearAll();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(chatTileSessionViewTestTree(queryClient, handle, false));
}

/**
 * The live tile of a chat whose sandbox rests: a tab opened while the sandbox
 * was awake stays bound to it, and the pool serves the stream at rest. The
 * tab's host answers nothing, so its workspace reads never settle.
 */
function renderServedAtRest(handle: ChatSessionStoreHandle) {
  // A sandbox task starts with no workspace folders and binds none.
  act(() => {
    handle.store.setState({ worktreeBinding: null, missingWorktreePaths: [] });
  });
  workspaceRpcTestState.methods.length = 0;
  workspaceRpcTestState.settingsWrites.length = 0;
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clearAll();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(chatTileSessionViewTestTree(queryClient, handle, true));
}

function chatTileProviders(queryClient: QueryClient, content: ReactNode) {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <BrowserSessionsContext.Provider value={EMPTY_BROWSER_SESSIONS_STATE}>
            <TooltipProvider>
              <TestEpicSessionWrapper epicId={EPIC_ID}>
                <TabHostProvider hostId={CHAT_ARTIFACT.hostId}>
                  <PersonMembersContext.Provider
                    value={resolveTeamDirectoryPerson}
                  >
                    {content}
                  </PersonMembersContext.Provider>
                </TabHostProvider>
              </TestEpicSessionWrapper>
            </TooltipProvider>
          </BrowserSessionsContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function waitForChatTileLoaded(): Promise<void> {
  await waitFor(() => {
    // One body covers the whole wait, before and after the session handle
    // (`ChatTilePreContent`). The tests below assert it on screen, so this
    // absence is not vacuous.
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
  });
  // LegendList needs a few frames (plus its scroll-finish fallback) to
  // bootstrap its initial scroll position and measure rows in jsdom before
  // any message content actually mounts - see legend-list-test-environment.ts.
  await settleLegendList();
  await waitFor(() => {
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });
}

/**
 * Edits or deletes the person's own message where it is offered: the Detailed
 * view's message menu. A bot's conversation offers neither, so a case that
 * uses this renders the tile in its Detailed view.
 */
async function chooseOwnMessageAction(
  messageId: string,
  action: "Edit" | "Delete",
): Promise<void> {
  const trigger = await waitFor(() => {
    // The minimap's tick for the message carries its id too.
    const found = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-message-id="${messageId}"]`,
      ),
    )
      .flatMap((element) =>
        within(element).queryAllByRole("button", { name: "Message actions" }),
      )
      .at(0);
    if (found === undefined) {
      throw new Error(`Expected the message menu of ${messageId}`);
    }
    return found;
  });
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.keyDown(screen.getByRole("menuitem", { name: action }), {
    key: "Enter",
  });
}

function getButtonByAriaLabel(label: string): HTMLButtonElement {
  const button = queryButtonByAriaLabel(label);
  if (button === null) {
    throw new Error(`Expected a button labelled ${label}`);
  }
  return button;
}

function queryButtonByAriaLabel(label: string): HTMLButtonElement | null {
  const button = document.querySelector(`button[aria-label="${label}"]`);
  if (button === null) return null;
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${label} to resolve to a button`);
  }
  return button;
}

function pasteInlineEditText(text: string): void {
  fireEvent.paste(screen.getByRole("textbox", { name: "Edit message" }), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

function getButtonContainingText(text: string): HTMLButtonElement {
  const button = screen.getByText(text).closest("button");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${text} to be inside a button`);
  }
  return button;
}

/**
 * The toolbar's left group (`ComposerToolbarLeft`) has no test id of its own,
 * so this locates it structurally: the smallest ancestor containing both the
 * attach-image button and the permission picker's trigger, which are the two
 * controls that div renders. Scoping matters here because an unrelated
 * `output[aria-live="polite"]` already exists elsewhere in the composer (the
 * unsupported-images message), so a document-wide query would prove nothing
 * about the retired "New mode applies to the next turn" note.
 */
function getComposerToolbarLeftGroup(): HTMLElement {
  const attachButton = getButtonByAriaLabel("Attach");
  const permissionButton = getButtonByAriaLabel("Full access");
  let node: HTMLElement | null = attachButton.parentElement;
  while (node !== null && !node.contains(permissionButton)) {
    node = node.parentElement;
  }
  if (node === null) {
    throw new Error("expected a common ancestor for the toolbar left group");
  }
  return node;
}

function registerWaitingChatHandoff(): void {
  const scope = {
    hostId: HOST_ID,
    userId: "owner-1",
    epicId: EPIC_ID,
  };
  const store = useInitialChatHandoffStore.getState();
  store.register({
    ...scope,
    chatId: CHAT_ARTIFACT.id,
    content: INITIAL_HANDOFF_CONTENT,
    settings: INITIAL_HANDOFF_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "msg-test",
    clientActionId: "cai-test",
    createdAt: 1,
  });
  store.markChatCreated(scope, CHAT_ARTIFACT.id);
  store.markWaitingChat(scope);
}

function streamingAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "assistant-live",
    startedAt: 2,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "reasoning",
        blockId: "think-live",
        status: "streaming",
        timestamp: 3,
        content: "Weighing the options.",
        startedAt: 3,
      },
    ],
    timestamp: 3,
    turnId: "turn-active",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function deliverBlockEvent(
  event: Parameters<ChatStreamCallbacks["onBlockDelta"]>[0]["event"],
): void {
  act(() => {
    chatHarness.callbacks().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      event,
    });
  });
}

describe("<ChatTile />", () => {
  beforeEach(() => {
    stubImmediateImage();
    installLegendListViewportMetrics();
    installLegendListTestClock();
    window.localStorage.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "owner-1",
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: "owner-1", username: "Owner" },
    });
    seedTypedDraft();
    useComposerRunSettingsStore.getState().resetForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    loadingSurfaceTestState.unresolvedWorkspaceRenderCount = 0;
    workspaceSelectorTestState.hostIds.length = 0;
    workspaceSelectorTestState.ownerIds.length = 0;
    workspaceSelectorTestState.inFlightWorktreeIntent = null;
    workspaceSelectorTestState.failedWorktreePaths = [];
    workspaceSelectorTestState.isOwnerActive = null;
    workspaceSelectorTestState.hasActiveTurn = null;
    workspaceRpcTestState.methods.length = 0;
    workspaceRpcTestState.settingsWrites.length = 0;
    workspaceRpcTestState.writtenRunSettings.length = 0;
    workspaceRpcTestState.prestartSettings.length = 0;
    forkCreateTestState.mutate.mockReset();
    forkCreateTestState.reset.mockReset();
    // The composer gates Send on a resolved (non-empty) model slug. Without a
    // host binding the catalog never resolves the empty default, so seed a
    // concrete default model so the composer reaches a sendable state.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "gpt-5-codex",
        profileId: null,
      },
    });
    harness.install(seedDocWithChat, "editor");
    chatHarness.install("owner", []);
    useInitialChatHandoffStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    resetFocusedComposerControlsForTests();
    cloudChatListTestState.knownChatIds.clear();
    cloudChatListTestState.collaboratorRowHostId = null;
    teamDirectoryPeople.clear();
    harnessCatalogTestState.harnesses = [];
    harnessCatalogTestState.toolbarModelsReady = false;
    harnessCatalogTestState.pendingModelsProfileId = null;
    harnessCatalogTestState.failedModelsProfileId = null;
    composerProvidersTestState.providers = null;
    draftImageResolverTestState.hash = null;
    draftImageResolverTestState.pending = null;
    draftImageResolverTestState.bytes = null;
    draftImageResolverTestState.calls.length = 0;
    resetNegotiatedManifests();
  });

  afterEach(() => {
    cleanup();
    // A task's top-level chat is a bot, drawn as a conversation unless this
    // device shows it in Detailed view. The cases about the full transcript
    // switch that on, and the device keeps it, so each case ends with it off.
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    teamDirectoryPeople.clear();
    sandboxCatalogueTestState.catalogue = null;
    viewport.mobile = false;
    restoreLegendListTestClock();
    vi.restoreAllMocks();
    resetFocusedComposerControlsForTests();
    useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
    harness.teardown();
    chatHarness.teardown();
    resetNegotiatedManifests();
    useSelectionAuthorityStore.getState().reset();
    directoryListTestState.entries = null;
    taskSandboxTestState.task = null;
    taskSandboxTestState.sandboxes = null;
    taskSandboxTestState.personalEnvironmentId = null;
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerDraftStore.setState({
      drafts: {},
    });
    useComposerRunSettingsStore.getState().resetForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("does not open chat.subscribe until the chat record is in the projection", async () => {
    // Re-install the epic session with NO chat seeded so the tile's gate
    // stays closed. This is the local-first subscribe-first race regression:
    // the renderer must not open the epic via `chat.subscribe` before the
    // create has landed. `cloudChatListTestState` is empty here, which is
    // what a create in flight looks like - the owning host publishes long
    // after `epic.createChat` returns, so no cloud row can vouch for it
    // yet.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open before the chat projects");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    // Flush the epic snapshot (fired via setTimeout(0)) + effects.
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("holds a pending tile without a session or fork surfaces, then becomes live in the same tab", async () => {
    pendingTabShellMounts = 0;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const epicSession = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, "owner-1");
    epicSession.store
      .getState()
      .applyChatRecords(
        [{ ...chatStarterRecord(null), pendingMove: true }],
        null,
      );
    expect(
      epicSession.store.getState().chats.byId[CHAT_ARTIFACT.id]?.pendingMove,
    ).toBe(true);
    render(chatTileProviders(queryClient, <PendingMoveTabShell />));
    await advanceLegendListTime(0);

    const shell = screen.getByTestId("pending-move-tab-shell");
    const mountId = shell.getAttribute("data-mount-id");
    expect(screen.getByTestId("chat-tile-pending-move-chat-1")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(0);
    expect(
      screen.queryByRole("button", { name: /fork|clone|continue/i }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      epicSession.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: EPIC_ID,
        record: {
          ...chatStarterRecord(null),
          revision: 2,
          pendingMove: false,
        },
      });
    });
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    expect(screen.getByTestId("pending-move-tab-shell")).toBe(shell);
    expect(
      screen
        .getByTestId("pending-move-tab-shell")
        .getAttribute("data-mount-id"),
    ).toBe(mountId);
    expect(pendingTabShellMounts).toBe(1);
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("seeds settings-less composers from the initial permission mode before remembered settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, "owner-1");
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual({
      ...QUEUED_SETTINGS,
      permissionMode: "full_access",
    });
  });

  it("keeps the remembered composer settings when the row has no initial mode", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, "owner-1");
    epicSession.store
      .getState()
      .applyChatRecords([chatStarterRecord(null)], null);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      QUEUED_SETTINGS,
    );
  });

  it("uses persisted chat settings ahead of an initial permission mode", async () => {
    const epicSession = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, "owner-1");
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      SESSION_SETTINGS,
    );
  });

  it("opens chat.subscribe for a record-less chat that is still cloud-known (ticket 49)", async () => {
    // The post-migration steady state of a HEALTHY chat: publication proven,
    // so `ChatDocEntrySweep` deleted the doc entry and creation
    // never re-projects one. The record gate used to refuse this
    // shape forever, which is why every swept chat opened as the locked
    // published copy on its own connected host.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    await waitForChatTileLoaded();
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });

  it("signals the hosted tile's instance ID, not the view tab ID, after acquiring its chat handle", async () => {
    const handoffSpy = vi.spyOn(
      chatPrewarmHandoff,
      "notifyChatTileSessionAcquired",
    );

    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "actual-tile-instance",
    });

    await waitFor(() => {
      expect(handoffSpy).toHaveBeenCalledWith(
        EPIC_ID,
        HOST_ID,
        CHAT_ARTIFACT.id,
        "actual-tile-instance",
      );
    });
    expect(handoffSpy).not.toHaveBeenCalledWith(
      EPIC_ID,
      HOST_ID,
      CHAT_ARTIFACT.id,
      "tab-test",
    );
  });

  it("opens chat.subscribe for a record-less chat whose only row is a collaborator's on the tab's host", async () => {
    // The tab's host minted this chat id, so a collaborator's row owned by
    // that host is this chat: a collaborator's chat a landing opened live on
    // the host serving the task.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = HOST_ID;

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
  });

  it("stays gated for a record-less chat when the only row is a collaborator's on another host", async () => {
    // `chatId` is host-minted, so the same id on ANOTHER host is a different
    // chat: opening it here would show a collaborator's transcript under
    // this tab.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = "host-elsewhere";
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open for another host's row");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("keeps the wait's start when the session handle arrives mid-wait (G2)", async () => {
    // The body renders in two subtrees - before the handle, and inside the
    // session view - so the wait is recorded above both, in `ChatTile`. A body
    // that kept its own would start over here, and a handle that took 40 s
    // would push the buttons out to 100 s.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const rendered = renderSwitchableChatTile();
    await advanceLegendListTime(0);

    const before = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(before.getAttribute("data-has-handle")).toBe("false");
    const began = before.getAttribute("data-wait-began-at");
    expect(began).not.toBeNull();

    await advanceLegendListTime(5_000);
    // The record-less chat becomes cloud-known, which opens the session gate.
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    rendered.setChatVisible(true);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });

    const after = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(after.getAttribute("data-has-handle")).toBe("true");
    expect(after.getAttribute("data-wait-began-at")).toBe(began);
  });

  it("starts a new wait when the tile is handed another chat (G2)", async () => {
    // `ChatTile` is keyed by the chat, so the wait - like everything else it
    // decides once per mount - belongs to one chat.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await advanceLegendListTime(0);
    const began = Number(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    );

    await advanceLegendListTime(5_000);
    rendered.rerender(
      chatTileTestTree(queryClient, true, { ...CHAT_ARTIFACT, id: "chat-2" }),
    );
    await advanceLegendListTime(0);

    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-2")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began + 5_000);
  });

  it("names the offline host in the Clone banner over a transcript that has already loaded", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "Office Mac",
        kind: "remote",
        websocketUrl: "wss://office.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    useSelectionAuthorityStore.setState({
      attached: true,
      leases: [
        { hostId: HOST_ID, status: "dead", dead: { reason: "offline" } },
      ],
    });
    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    });

    // The snapshot has landed, so the pre-content body is gone and the banner
    // is the only sentence left that says why the host cannot be reached.
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    const banner = screen.getByTestId("chat-dead-tile-chat-1");
    expect(banner.textContent).toContain('while "Office Mac" is offline');
  });

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", seedDocWithChat],
  ] as const)(
    "says a stopping sandbox's own line, never the dead-host body, %s",
    async (_case, seed) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      useSelectionAuthorityStore.setState({
        attached: true,
        leases: [
          { hostId: HOST_ID, status: "dead", dead: { reason: "offline" } },
        ],
      });
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "stopping",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Stopping e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(document.body.textContent).not.toContain("offline");
    },
  );

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", seedDocWithChat],
  ] as const)(
    "says a starting sandbox's own line alone, never the host-starting banner, %s",
    async (_case, seed) => {
      // An answered, empty directory: the host reads as starting.
      directoryListTestState.entries = [];
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "starting",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Starting e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(screen.queryByTestId("chat-host-starting-chat-1")).toBeNull();
      expect(document.body.textContent).not.toContain("Waiting for the host");
    },
  );

  it.each(["owner", "viewer"] as const)(
    "says a destroyed sandbox's end in one line, with its actions and no composer, to the %s",
    async (access) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      useSelectionAuthorityStore.setState({
        attached: true,
        leases: [
          { hostId: HOST_ID, status: "dead", dead: { reason: "offline" } },
        ],
      });
      taskSandboxTestState.task = {
        kind: "ended",
        ended: {
          name: "e2e-sbx-p1",
          end: {
            state: "destroyed",
            destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      };
      chatHarness.teardown();
      chatHarness.install(access, []);
      renderChatTile();
      await advanceLegendListTime(0);
      await waitFor(() => {
        expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
      });

      expect(
        screen.getAllByText(
          "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this chat stays readable.",
        ),
      ).toHaveLength(1);
      expect(
        screen.getAllByRole("button", { name: "Continue on another host" }),
      ).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Details" })).toHaveLength(
        1,
      );
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(screen.queryByText(/Read-only viewer/)).toBeNull();
    },
  );

  it("escalates at once when Try again's redial cannot start, because nothing retries a closed store (G2)", async () => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      preferredHostId: HOST_ID,
      targetHostId: HOST_ID,
      effectiveHostId: HOST_ID,
      leases: [{ hostId: HOST_ID, status: "ready", dead: null }],
      selectionRevision: 1,
    });
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    // Three refusals from a host that is up bring the buttons early.
    act(() => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        chatHarness.callbacks().onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "SESSION_CLOSED",
            reason: "SESSION_CLOSED: chat session is closing",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
          null,
        );
      }
    });
    const body = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(body.getAttribute("data-arm")).toBe("taking-too-long");
    expect(body.getAttribute("data-error-code")).toBe("SESSION_CLOSED");

    // `retry()` restores `closed` when its stream factory throws, and rethrows.
    __setChatStreamClientFactoryForTests(() => {
      throw new Error("durable wiring failed");
    });
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    act(() => {
      expect(() => handle.store.getState().retryFromUser()).toThrow(
        "durable wiring failed",
      );
    });

    const stalled = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(stalled.getAttribute("data-arm")).toBe("taking-too-long");
    expect(
      within(stalled).getByText(/^The connection to .+ was lost\.$/),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("chat-tile-pre-content-chat-1-spinner"),
    ).toBeNull();
    expect(
      within(stalled).getByRole("button", { name: "Try again" }),
    ).not.toBeNull();
  });

  it("keeps a cold sidebar-opened chat in one loading state until its first snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installDeferred();

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    await waitForChatTileLoaded();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  it("does not mount unresolved controls when switching back to a warm chat", async () => {
    const rendered = renderSwitchableChatTile();
    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);

    rendered.setChatVisible(false);
    loadingSurfaceTestState.unresolvedWorkspaceRenderCount = 0;
    rendered.setChatVisible(true);

    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  const queuedBeforeFirstTurn: ChatQueuedItem = {
    kind: "prompt",
    queueItemId: "queue-first",
    messageId: "message-queue-first",
    message: { kind: "user", content: QUEUED_CONTENT, browserAnnotations: [] },
    sender: { type: "user", userId: "owner-1" },
    settings: QUEUED_SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };

  it.each([
    {
      chat: "a blank chat",
      settings: null,
      messages: [],
      queueItems: [],
      sentProfileId: "profile-work",
    },
    {
      chat: "a chat with a transcript",
      settings: null,
      messages: [hostUserMessage()],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a blank chat with its own settings",
      settings: QUEUED_SETTINGS,
      messages: [],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a chat with a queued prompt",
      settings: null,
      messages: [],
      queueItems: [queuedBeforeFirstTurn],
      sentProfileId: null,
    },
  ])(
    "sends from $chat on a signed-out Terminal login with account $sentProfileId",
    async ({ settings, messages, queueItems, sentProfileId }) => {
      installSignedOutCodexAccounts();

      await openHydratedChat({ settings, messages, queueItems });

      const sent = await sendDraft();
      expect(sent.harnessId).toBe("codex");
      expect(sent.profileId).toBe(sentProfileId);
    },
  );

  it.each(["epic", "global"] as const)(
    "a blank chat takes the picked account over the one in the %s last-run settings, keeping its model and effort",
    async (tier) => {
      installSignedOutCodexAccounts();
      const lastRun: ChatRunSettings = {
        ...QUEUED_SETTINGS,
        reasoningEffort: "high",
        profileId: "profile-work",
      };
      const runSettings = useComposerRunSettingsStore.getState();
      if (tier === "epic") {
        runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
      } else {
        runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
      }
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("codex", "profile-home");

      await openHydratedChat(BLANK_CHAT);

      expect(await sendDraft()).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        reasoningEffort: "high",
        profileId: "profile-home",
      });
    },
  );

  it("an unedited blank chat returns to Terminal when it signs in, saving nothing", async () => {
    installSignedOutCodexAccounts();
    // A model the catalog lists: a healed one is only shown, never saved.
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );

    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    await waitFor(() =>
      expect(
        getFocusedComposerControls()?.catalogSelection.profileId,
      ).toBeNull(),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect((await sendDraft()).profileId).toBeNull();
  });

  it("keeps a mobile blank-chat draft when held image prep retries across a default-account change", async () => {
    installSignedOutCodexAccounts();
    const imageCapableCodexModel = {
      ...modelCatalogRow("codex", "queued-model"),
      metadata: { supportsImages: true },
    };
    replaceCodexModels([imageCapableCodexModel]);
    viewport.mobile = true;
    const read = Promise.withResolvers<ImageBytes | null>();
    draftImageResolverTestState.hash = MOBILE_SEND_IMAGE_HASH;
    draftImageResolverTestState.pending = read.promise;

    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, MOBILE_SEND_IMAGE_DRAFT, null);
    });
    const editor = screen.getByTestId("composer-editor");
    await waitFor(() =>
      expect(editor.textContent).toContain("mobile first draft"),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();
    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() =>
      expect(draftImageResolverTestState.calls).toEqual([
        MOBILE_SEND_IMAGE_HASH,
      ]),
    );
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );

    const revisionBeforeEdit =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.revision ?? 0;
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "edited while bytes load" : "",
      },
    });
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft?.revision).toBeGreaterThan(revisionBeforeEdit);
    });
    const editedDraft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    if (editedDraft === undefined) throw new Error("expected the edited draft");

    harnessCatalogTestState.pendingModelsProfileId = null;
    harnessCatalogTestState.failedModelsProfileId = null;
    replaceCodexModels([imageCapableCodexModel]);
    act(() =>
      composerProvidersTestState.publish([
        signedOutTerminalProvider("codex", [
          "profile-home",
          "profile-work",
          "profile-team",
          "profile-lab",
        ]),
      ]),
    );
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    draftImageResolverTestState.pending = null;
    draftImageResolverTestState.bytes = bytes;
    await act(async () => {
      read.resolve(bytes);
      await read.promise;
    });

    await waitFor(() => expect(send.disabled).toBe(false));
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(editedDraft.content);

    fireEvent.click(send);
    await waitFor(() =>
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1),
    );
    const sent = chatHarness.sent.find((frame) => frame.kind === "send");
    if (sent?.kind !== "send") throw new Error("expected the second send");
    expect(sent.settings.profileId).toBe("profile-home");
  });

  it("the first edit of a blank chat saves the shown account, which outlasts cleared drafts and a Terminal sign-in", async () => {
    installSignedOutCodexAccounts();
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    const lastRun: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      reasoningEffort: "high",
      profileId: "profile-work",
    };
    const runSettings = useComposerRunSettingsStore.getState();
    runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
    runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const first = await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }

    // The suite's seeded draft holds text, so an edit pre-starts the runtime.
    act(() => composer.controls.setReasoning("medium"));

    const edited = { reasoningEffort: "medium", profileId: "profile-home" };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject(edited);
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    const recorded = useComposerRunSettingsStore.getState();
    expect(recorded.getGlobalRunSettings(HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    expect(recorded.getEpicRunSettings(EPIC_ID, HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });
    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("typing into a blank chat before the account list answers pre-starts once, on the account it then shows", async () => {
    installSignedOutCodexAccounts();
    const accounts = composerProvidersTestState.providers ?? [];
    const workModel = codexModelWithRunOptions(
      "shared-model",
      ["medium", "high"],
      "high",
      ["priority"],
    );
    replaceCodexModels([workModel]);
    const homeModel = codexModelWithRunOptions("shared-model", ["low"], "low", [
      "fast",
    ]);
    // The real query, which this suite's host never answers.
    composerProvidersTestState.providers = null;
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    useComposerRunSettingsStore.getState().setEpicRunSettings(
      EPIC_ID,
      HOST_ID,
      {
        ...QUEUED_SETTINGS,
        model: "shared-model",
        reasoningEffort: "high",
        serviceTier: "priority",
        profileId: "profile-work",
      },
      1,
    );
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /shared-model/ }),
    ).not.toBeNull();
    const editor = screen.getByTestId("composer-editor");

    // The editor reports an edit as the person's only while it is focused.
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });
    expect(editor.textContent).toBe("first words");
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => composer.controls.setReasoning("medium"));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    await advanceLegendListTime(50);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);

    harnessCatalogTestState.pendingModelsProfileId = "profile-home";
    act(() => composerProvidersTestState.publish([...accounts]));

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);
    expect(
      screen.getByRole("button", { name: /Select model, profile-home/ }),
    ).not.toBeNull();
    harnessCatalogTestState.pendingModelsProfileId = null;
    replaceCodexModels([homeModel]);
    act(() => composerProvidersTestState.publish([...accounts]));
    const homeSettings = {
      model: "shared-model",
      reasoningEffort: "low",
      serviceTier: null,
      profileId: "profile-home",
    };
    await waitFor(() =>
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject({
        ...homeSettings,
      }),
    );
    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        homeSettings,
      ),
    );
    expect(await sendDraft()).toMatchObject({
      ...homeSettings,
    });
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("pre-starts with the existing model when the selected account's catalog read failed", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.failedModelsProfileId = "profile-home";
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const settings: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      profileId: "profile-home",
    };
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, settings, 1);
    recordNegotiatedHostMethods(HOST_ID, ["chat.prestartRuntime"]);
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    const editor = screen.getByTestId("composer-editor");
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });

    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        profileId: "profile-home",
      }),
    );
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("a blank chat keeps an explicit Terminal login through an edit and cleared drafts", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
      (row) =>
        row.id === "codex"
          ? {
              ...row,
              models: [...row.models, modelCatalogRow("codex", "next-model")],
            }
          : row,
    );
    const first = await openHydratedChat(BLANK_CHAT);
    await pickCodexAccount("Terminal account");
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => {
      composer.controls.selectModel("codex", "next-model");
      composer.controls.setReasoning("high");
    });
    const edited = {
      model: "next-model",
      reasoningEffort: "high",
      profileId: null,
    };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("renders host chat content and sends through chat.subscribe", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(screen.queryByText("Stale Epic Y.Doc chat content")).toBeNull();

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(false);

    fireEvent.click(sendButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");

    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) {
      throw new Error("expected live epic handle");
    }
    // A registry handle is a PRODUCTION one and has no `Y.Doc` - the replica
    // is on the worker thread. The message count is not projected either
    // (`ChatProjection` carries no `messages`), so the honest read is the
    // root-state port: `encodeRootState` is the production member that hands
    // the replica's bytes across, and decoding them here reconstructs exactly
    // the map this assertion always walked.
    const rootState = new Y.Doc();
    Y.applyUpdate(rootState, await handle.encodeRootState());
    const chats = rootState.getMap("epic").get("chats");
    if (!(chats instanceof Y.Map)) {
      throw new Error("expected chats map");
    }
    const entry: unknown = chats.get(CHAT_ARTIFACT.id);
    if (!(entry instanceof Y.Map)) {
      throw new Error("expected chat entry");
    }
    const messages: unknown = entry.get("messages");
    if (!(messages instanceof Y.Array)) {
      throw new Error("expected messages array");
    }
    expect(messages.length).toBe(1);
    rootState.destroy();
  });

  it("shows team member and former-member names and pictures on chat rows", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    teamDirectoryPeople.set("team-member", {
      displayName: "Team Directory Member",
      avatarUrl: "https://images.example.test/chat-team-member.png",
    });
    teamDirectoryPeople.set("former-member", {
      displayName: "Former Directory Member",
      avatarUrl: "https://images.example.test/chat-former-member.png",
    });

    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "team-member-row",
            { type: "user", userId: "team-member" },
            "Team member chat row",
          ),
          userSenderMessage(
            "former-member-row",
            { type: "user", userId: "former-member" },
            "Former member chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("Team Directory Member")).not.toBeNull();
    expect(await screen.findByText("Former Directory Member")).not.toBeNull();
    await waitFor(() => {
      const pictures = screen
        .getAllByTestId("person-avatar")
        .map((avatar) => avatar.querySelector("img")?.getAttribute("src"));
      expect(pictures).toContain(
        "https://images.example.test/chat-team-member.png",
      );
      expect(pictures).toContain(
        "https://images.example.test/chat-former-member.png",
      );
    });
    expect(screen.queryByText("team-member", { exact: true })).toBeNull();
    expect(screen.queryByText("former-member", { exact: true })).toBeNull();
  });

  it("keeps the viewer at You without a picture and keeps an agent sender's label", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "agent-row",
            {
              type: "agent",
              harnessId: "codex",
              agentId: "codex",
              displayName: "Codex",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            "Agent chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("You")).not.toBeNull();
    expect(screen.getByText("Codex")).not.toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
  });

  it("shows only the timestamp on a system sender row", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "system-row",
            { type: "user", userId: "system" },
            "System status row",
          ),
        ],
        activeTurn: null,
      });
    });

    const systemText = await screen.findByText("System status row");
    const systemRow = systemText.closest('[class~="group/message"]');
    if (!(systemRow instanceof HTMLElement)) {
      throw new Error("expected the system sender row");
    }
    expect(within(systemRow).queryByText("system", { exact: true })).toBeNull();
    expect(within(systemRow).queryByTestId("person-avatar")).toBeNull();
    const stamp = within(systemRow).getByTestId("chat-message-timestamp");
    expect(stamp.closest("span.text-overline")?.textContent).not.toContain(
      " · ",
    );
  });

  it.each([
    ["a personal computer's", { kind: "user", id: "owner-1" } as const],
    [
      "a team computer's",
      { kind: "team", id: "team-1", name: "Team" } as const,
    ],
  ])(
    "draws no Started by strip on %s chat, whoever started it",
    async (_computer, owner) => {
      installHostDirectory([{ ...remoteEntry(HOST_ID, null), owner }]);
      onTestFinished(resetHostConnectionRegistryForTest);
      teamDirectoryPeople.set("u-priya", {
        displayName: "Priya",
        avatarUrl: "https://images.example.test/priya.png",
      });
      renderChatTile();
      await waitForChatTileLoaded();

      for (const starter of ["u-priya", "u-gone", "system", null]) {
        publishChatStarter(starter);

        expect(
          screen.queryByTestId(`chat-started-by-${CHAT_ARTIFACT.id}`),
        ).toBeNull();
        expect(screen.queryByText(/Started by/u)).toBeNull();
      }
    },
  );

  it("keeps a resting copy sendable without serving-host workspace access", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    expect(workspaceSelectorTestState.hostIds).toContain(HOST_ID);
    expect(workspaceSelectorTestState.ownerIds).toContain(CHAT_ARTIFACT.id);
    await waitFor(() => {
      expect(workspaceRpcTestState.methods).toContain(
        "worktree.listBindingsForEpic",
      );
      expect(workspaceRpcTestState.methods).toContain("worktree.getBinding");
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();

    // The send wakes the sandbox only for an agent the catalogue offers.
    sandboxCatalogueTestState.catalogue = {
      providers: [],
      offeredAgents: ["codex"],
    };
    renderRestingCopy(handle);

    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
    });
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(workspaceSelectorTestState.hostIds).toEqual([]);
    expect(workspaceSelectorTestState.ownerIds).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    expect(workspaceRpcTestState.methods).not.toContain("worktree.getBinding");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    fireEvent.click(sendButton);

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it.each([
    { role: "owner", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "stopped" },
    { role: "viewer", ownsChat: false, rest: "suspended" },
  ] as const)(
    "keeps the resting tile sendable only for the owner ($role, owns chat: $ownsChat, $rest)",
    async ({ role, ownsChat, rest }) => {
      if (!ownsChat) {
        useAuthStore.setState({
          profile: {
            userId: "guest",
            userName: "Guest",
            email: "guest@example.com",
          },
          contextMetadata: { userId: "guest", username: "Guest" },
        });
      }
      chatHarness.teardown();
      chatHarness.install(role, []);
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        }),
      ];
      sandboxCatalogueTestState.catalogue = {
        providers: [],
        offeredAgents: ["codex"],
      };
      renderChatTile();
      await waitForChatTileLoaded();

      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state: rest,
        }),
      ];
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });

      await waitFor(() => {
        expect(
          screen.getAllByText(
            rest === "suspended"
              ? /resting-box is suspended · your next message resumes it/
              : /resting-box is stopped · your next message starts it from a cold boot/,
          ),
        ).toHaveLength(1);
      });
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(document.body.textContent).not.toContain(
        "No sandbox is running this agent",
      );
      expect(document.body.textContent).not.toContain("is offline");
      if (ownsChat) {
        expect(document.body.textContent).not.toContain("Read-only viewer");
        const send = screen.getByRole("button", { name: "Send" });
        if (!(send instanceof HTMLButtonElement)) {
          throw new Error("expected send button");
        }
        expect(send.disabled).toBe(false);
        onTestFinished(() => {
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
        });
        fireEvent.click(send);
        const pending = Object.values(
          usePendingSandboxSendStore.getState().sends,
        );
        expect(pending).toHaveLength(1);
        expect(pending[0]?.request).toMatchObject({
          kind: "message",
          chatId: CHAT_ARTIFACT.id,
          hostId: HOST_ID,
        });
        expect(chatHarness.sent).toHaveLength(0);
      } else {
        expect(screen.getByText("Read-only viewer.")).not.toBeNull();
        expect(
          screen.getByRole("button", { name: "Clone agent" }),
        ).not.toBeNull();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      }
    },
  );

  it("keeps an unconfirmed send and its delivery check beside a resting sandbox footer", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    sandboxCatalogueTestState.catalogue = {
      providers: [],
      offeredAgents: ["codex"],
    };
    renderChatTile();
    await waitForChatTileLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected the live chat handle");
    // The deadline's local fact belongs to a real dispatched, unanswered send.
    act(() =>
      handle.store.setState({
        unconfirmedSendActionIds: new Set([frame.clientActionId]),
      }),
    );

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );

    await waitFor(() =>
      expect(
        screen.getAllByText(
          /resting-box is suspended · your next message resumes it/,
        ),
      ).toHaveLength(1),
    );
    expect(
      screen.getByTestId("chat-composer-delivery-unconfirmed").textContent,
    ).toContain("Delivery not confirmed");
    expect(screen.getByRole("button", { name: "Check delivery" })).toBeTruthy();
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("lets a sandbox state explain a dead lease before the first snapshot, even while the directory says reachable", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "stopping-box",
        kind: "remote",
        websocketUrl: "wss://sbx.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    useSelectionAuthorityStore.setState({
      attached: true,
      leases: [
        { hostId: HOST_ID, status: "dead", dead: { reason: "offline" } },
      ],
    });
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await advanceLegendListTime(0);

    expect(
      screen.getAllByText("stopping-box is running, but Traycer can’t connect"),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "stopped",
      }),
    ];
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    await waitFor(() => {
      expect(
        screen.getAllByText(
          /stopping-box is stopped · your next message starts it/,
        ),
      ).toHaveLength(1);
    });
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByText(/isn't available/)).toBeNull();
  });

  it("keeps a resting footer to the state alone while the person's own environment is not known", async () => {
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });

    await waitFor(() => {
      expect(document.body.textContent).toContain("resting-box is suspended");
    });
    expect(document.body.textContent).not.toContain(
      "your next message resumes it",
    );
  });

  it("keeps an ordinary host's reconnect status when the sandbox carrier is absent", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain("Reconnecting to the host — sending is paused");
  });

  it("sends from a resting chat's live tile whose host can't answer for its workspace folders", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();
    sandboxCatalogueTestState.catalogue = {
      providers: [],
      offeredAgents: ["codex"],
    };

    renderServedAtRest(handle);

    // A hint leaves the button focusable and marks it `aria-disabled` instead.
    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it("never says a published copy is reconnecting: its stream is closed for good, not down", async () => {
    renderRestingCopy(
      createPublishedChatSessionHandle({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: "owner-1",
        title: CHAT_ARTIFACT.name,
        createdAt: 1,
        updatedAt: 1,
        conversion: convertReplicaChat([], []),
      }),
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    });
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen.queryByText("Reconnecting to the host — sending is paused"),
    ).toBeNull();
  });

  it("keeps resting-copy composer settings local while live settings persist", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    const liveComposer = getFocusedComposerControls();
    if (liveComposer === null) {
      throw new Error("expected live composer controls");
    }
    act(() => liveComposer.controls.setPermission("supervised"));
    await waitFor(() => {
      expect(workspaceRpcTestState.settingsWrites).toContainEqual({
        hostId: HOST_ID,
        chatId: CHAT_ARTIFACT.id,
      });
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "supervised",
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    liveTile.unmount();

    renderRestingCopy(handle);

    await waitFor(() => expect(getFocusedComposerControls()).not.toBeNull());

    const copyComposer = getFocusedComposerControls();
    if (copyComposer === null) {
      throw new Error("expected resting-copy composer controls");
    }
    act(() => copyComposer.controls.setPermission("auto_accept_edits"));
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "auto_accept_edits",
    });
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toMatchObject({ permissionMode: "auto_accept_edits" });
    expect(__chainCountForTests()).toBe(0);
    expect(workspaceRpcTestState.settingsWrites).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "epic.updateChatRunSettings",
    );
  });

  it("uses the composer send button as the running turn stop control", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.queryByText("Assistant turn")).toBeNull();
    // A bot's conversation says its turn is running on the working line above
    // the message box, whose verb and timer move, so its test id is asserted.
    expect(screen.getByTestId("courier-working-line")).not.toBeNull();

    const stopButton = screen.getByRole("button", { name: "Stop" });
    expect(stopButton).toBe(screen.getByTestId("chat-stop-button"));
    fireEvent.click(stopButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "stop") throw new Error("expected stop frame");
    expect(frame.turnId).toBe("turn-1");
  });

  it("draws the working row, not a 'Setting up' status, under an opening prompt the host is still preparing", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        delivery: {
          messageId: "message-1",
          revision: 1,
          state: { phase: "preparing" },
          worktreeIntent: null,
        },
      });
    });
    // Nothing else is on screen yet, so the row carries the wait itself.
    expect(screen.getByText("Setting up")).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.getByTestId("assistant-run-indicator")).not.toBeNull();
    expect(screen.queryByText("Setting up")).toBeNull();
  });

  describe("the workspace selector's owner-active guard", () => {
    function sendFromComposer(): void {
      const sendButton = screen.getByRole("button", { name: "Send" });
      fireEvent.click(sendButton);
    }

    it("is idle on an idle chat", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });

    it("locks from Enter, before any host frame answers the send", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      sendFromComposer();

      expect(chatHarness.sent).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(true);
    });

    describe("a docked send the host queues", () => {
      async function mountDocked() {
        renderChatTile();
        await waitForChatTileLoaded();
        act(() => {
          chatHarness.callbacks().onTurnStateChanged({
            kind: "turnStateChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            runStatus: "idle",
            activeTurn: null,
            turnInProgress: false,
            sendWouldQueue: true,
          });
        });
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          CHAT_ARTIFACT.id,
          HOST_ID,
        );
        if (handle === null) throw new Error("expected chat session handle");
        act(() => {
          handle.store.getState().sendMessage({
            content: PENDING_DRAFT_CONTENT,
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
        const frame = chatHarness.sent.at(-1);
        if (frame === undefined || frame.kind !== "send") {
          throw new Error("expected a send frame");
        }
        const item: ChatQueuedItem = {
          kind: "prompt",
          queueItemId: `queue-${frame.messageId}`,
          messageId: frame.messageId,
          message: {
            kind: "user",
            content: PENDING_DRAFT_CONTENT,
            browserAnnotations: [],
          },
          sender: frame.sender,
          settings: frame.settings,
          accountContext: frame.accountContext,
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        };
        const emitQueue = (items: ReadonlyArray<ChatQueuedItem>): void => {
          act(() => {
            chatHarness.callbacks().onQueueChanged({
              kind: "queueChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              queue: { status: "running", items: [...items] },
            });
          });
        };
        return { handle, item, emitQueue };
      }

      it("stays owner-active while only the draining carry holds the prompt, with no turn named", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        emitQueue([]);
        const state = handle.store.getState();
        expect(state.drainingQueueItems?.length).toBe(1);
        expect(state.queue.items).toEqual([]);
        expect(state.runStatus).toBe("idle");
        expect(state.pendingTurn).toBeNull();
        expect(state.activeTurn).toBeNull();
        expect(state.queueTurnContinuity ?? false).toBe(false);

        await waitFor(() => {
          expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
        });
      });

      it("is not owner-active for a raw queued prompt parked in the dock with no carry", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        expect(handle.store.getState().drainingQueueItems ?? []).toEqual([]);
        expect(handle.store.getState().pendingTurn).toBeNull();
        await advanceLegendListTime(0);

        expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      });
    });

    it("stays locked for visible background work with no turn, without claiming a turn", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: null,
          turnInProgress: false,
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });
  });

  describe("a queued send that took the transcript first", () => {
    it("is drawn once while the host queues it, and once while its dock row is carried", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const drawn = (): number =>
        screen.queryAllByText("pending message").length;
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });

      const queued = {
        kind: "prompt" as const,
        queueItemId: "queue-sent",
        messageId: frame.messageId,
        message: {
          kind: "user" as const,
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
        sender: frame.sender,
        settings: frame.settings,
        accountContext: frame.accountContext,
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
      const emitQueue = (items: ReadonlyArray<typeof queued>): void => {
        act(() => {
          chatHarness.callbacks().onQueueChanged({
            kind: "queueChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            queue: { status: "running", items: [...items] },
          });
        });
      };

      emitQueue([queued]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);

      emitQueue([]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      const scroll = screen.getByTestId("chat-messages-scroll");
      expect(scroll.textContent).not.toContain("pending message");
    });
  });

  describe("frame orders of a transcript-first send that the host queues", () => {
    interface SentPrompt {
      readonly messageId: string;
      readonly clientActionId: string;
      readonly queued: ChatQueuedItem;
    }

    function drawn(): number {
      return screen.queryAllByText("pending message").length;
    }

    function expectDrawnAtMostOnce(when: string): void {
      expect(drawn(), when).toBeLessThanOrEqual(1);
    }

    async function captureSentPrompt(submit: () => void): Promise<SentPrompt> {
      const before = chatHarness.sent.length;
      submit();
      const frame = chatHarness.sent[before];
      if (frame.kind !== "send") {
        throw new Error("expected a send frame");
      }
      await waitFor(() => {
        expect(drawn()).toBeGreaterThanOrEqual(1);
      });
      return {
        messageId: frame.messageId,
        clientActionId: frame.clientActionId,
        queued: {
          kind: "prompt",
          queueItemId: `queue-${frame.messageId}`,
          messageId: frame.messageId,
          message: {
            kind: "user",
            content: PENDING_DRAFT_CONTENT,
            browserAnnotations: [],
          },
          sender: frame.sender,
          settings: frame.settings,
          accountContext: frame.accountContext,
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        },
      };
    }

    function ack(sent: SentPrompt): void {
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: sent.clientActionId,
          action: "send",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });
    }

    function queue(items: ReadonlyArray<ChatQueuedItem>): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status: "running", items: [...items] },
        });
      });
    }

    function saved(sent: SentPrompt, timestamp: number): void {
      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: sent.messageId,
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: PENDING_DRAFT_CONTENT,
              browserAnnotations: [],
            },
            timestamp,
            sessionAnchor: null,
          },
        });
      });
    }

    function snapshot(
      queueItems: ReadonlyArray<ChatQueuedItem>,
      savedPrompts: ReadonlyArray<SentPrompt>,
    ): void {
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems,
          settings: SESSION_SETTINGS,
          messages: [
            hostUserMessage(),
            ...savedPrompts.map((prompt): Message => ({
              role: "user",
              messageId: prompt.messageId,
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: PENDING_DRAFT_CONTENT,
                browserAnnotations: [],
              },
              timestamp: 20,
              sessionAnchor: null,
            })),
          ],
          activeTurn: null,
        });
      });
    }

    async function frames(): Promise<void> {
      await advanceLegendListTime(0);
    }

    async function mounted(): Promise<SentPrompt> {
      renderChatTile();
      await waitForChatTileLoaded();
      return captureSentPrompt(() =>
        fireEvent.click(screen.getByRole("button", { name: "Send" })),
      );
    }

    it("a carried dock row is display-only while the host's own queued row stays actionable", async () => {
      const hostItem: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-host-queued",
        messageId: "message-host-queued",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
      chatHarness.installWithSettings("owner", [hostItem], SESSION_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const sent = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: PENDING_DRAFT_CONTENT,
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      const rowWith = (text: string): HTMLElement => {
        const row = screen
          .getAllByTestId("queued-message-row")
          .find((candidate) => candidate.textContent.includes(text));
        if (row === undefined) throw new Error(`expected a row with ${text}`);
        return row;
      };
      const buttonOrNull = (
        row: HTMLElement,
        label: string,
      ): HTMLButtonElement | null => {
        const found = row.querySelector(`button[aria-label="${label}"]`);
        return found instanceof HTMLButtonElement ? found : null;
      };
      const button = (row: HTMLElement, label: string): HTMLButtonElement => {
        const found = buttonOrNull(row, label);
        if (found === null) throw new Error(`expected a ${label} button`);
        return found;
      };
      /** A display-only row either hides the control or leaves it disabled. */
      const actionable = (row: HTMLElement, label: string): boolean => {
        const found = buttonOrNull(row, label);
        return found !== null && !found.disabled;
      };

      queue([hostItem, sent.queued]);
      await frames();
      const confirmed = rowWith("pending message");
      expect(button(confirmed, "Edit queued message").disabled).toBe(false);
      expect(button(confirmed, "Delete queued message").disabled).toBe(false);

      queue([hostItem]);
      await frames();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
      const carried = rowWith("pending message");
      expect(actionable(carried, "Edit queued message")).toBe(false);
      expect(actionable(carried, "Delete queued message")).toBe(false);
      expect(actionable(carried, "Steer queued message now")).toBe(false);
      const carriedHandle = carried.querySelector(
        '[data-testid="queued-message-drag-handle"]',
      );
      expect(
        carriedHandle === null ||
          carriedHandle.getAttribute("data-disabled") === "true",
      ).toBe(true);
      const own = rowWith("Queued prompt");
      expect(button(own, "Edit queued message").disabled).toBe(false);
      expect(button(own, "Delete queued message").disabled).toBe(false);
      expect(button(own, "Steer queued message now").disabled).toBe(false);
    });

    it("lists the activated front prompt above the prompt still queued behind it", async () => {
      const behind: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-behind",
        messageId: "message-behind",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      };
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const front = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: PENDING_DRAFT_CONTENT,
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      const rowTexts = (): string[] =>
        screen
          .getAllByTestId("queued-message-row")
          .map((row) => row.textContent)
          .map((text) =>
            text.includes("pending message") ? "front" : "behind",
          );

      queue([front.queued, behind]);
      await frames();
      expect(rowTexts()).toEqual(["front", "behind"]);

      queue([behind]);
      await frames();

      expect(rowTexts()).toEqual(["front", "behind"]);
    });

    it("ack first, then the queue add, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      await frames();
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expectDrawnAtMostOnce("carried, after frames");
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      expect(drawn()).toBe(1);
    });

    it("queue add first, then the ack, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expect(drawn()).toBe(1);
    });

    it("a reconnect snapshot between the frames never doubles the prompt", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      snapshot([sent.queued], []);
      expectDrawnAtMostOnce("snapshot with the item queued");
      queue([]);
      expectDrawnAtMostOnce("carried after the snapshot");
      snapshot([], []);
      expectDrawnAtMostOnce("snapshot after the removal, row not yet saved");
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      snapshot([], [sent]);
      expectDrawnAtMostOnce("snapshot carrying the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("the saved row landing before the queue item leaves never shows both", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      saved(sent, 10);
      expectDrawnAtMostOnce("saved while still queued");
      queue([]);
      expectDrawnAtMostOnce("removed after the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("two sends with equal text and distinct ids each draw once through the same drain", async () => {
      const first = await mounted();
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const second = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: PENDING_DRAFT_CONTENT,
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      expect(second.messageId).not.toBe(first.messageId);
      expect(drawn()).toBeLessThanOrEqual(2);

      queue([first.queued, second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(first, 10);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(second, 11);
      await frames();
      expect(drawn()).toBe(2);
    });
  });

  it("on a phone keeps a Queue button beside Stop and queues through it", async () => {
    // Return is a newline on a phone-width viewport, so this button is the
    // only way to queue a message while a turn runs.
    viewport.mobile = true;
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("auto");
  });

  // W-10. The helper-level cases in `landing-image-gc-holder-roots` and
  // `composer-holder-image-bytes` drive `useImageContentRoot` directly and
  // release it by UNMOUNTING, which is the park. That is not what Escape or
  // Cancel does: this tile stays mounted and its `currentContent` goes to null,
  // so those cases stayed green with the tile's hook call deleted and with the
  // ref's content update broken. This one goes through the real wiring - the
  // tile's own call, the reducer's begin and clear - and asserts the DELTA, so
  // it fails if the charge is wrong in either direction.
  it("charges an open inline edit's images and releases them on Cancel, without unmounting", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessageWithImage()],
        activeTurn: null,
      });
    });
    await waitForChatTileLoaded();

    // Before the edit exists, the message's own image is the transcript's, not
    // a holder's: nothing in this renderer is keeping those bytes alive.
    const beforeEdit = measureFreeImageBytes();

    await chooseOwnMessageAction(hostUserMessageWithImage().messageId, "Edit");

    // `beginInlineEdit` seeds `currentContent` from the saved message, so the
    // edit is now the holder and the image is charged.
    const duringEdit = measureFreeImageBytes();
    expect(beforeEdit - duringEdit).toBe(EDIT_IMAGE_BYTES);

    fireEvent.click(getButtonByAriaLabel("Cancel edit"));

    // Cancel clears the reducer's inline edit. The tile is STILL MOUNTED and
    // the hook is still registered - it is the content that went to null - and
    // the bytes have to come back anyway.
    expect(measureFreeImageBytes()).toBe(beforeEdit);
  });

  it("sends delete-message-suffix after inline confirmation", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Delete");
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(getButtonByAriaLabel("Confirm delete"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "deleteMessageSuffix") {
      throw new Error("expected deleteMessageSuffix frame");
    }
    expect(frame.fromMessageId).toBe("message-1");
  });

  it("resubmits an unchanged inline message with current composer settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission("full_access");
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    const sendEditButton = getButtonByAriaLabel("Send edit");
    if (!(sendEditButton instanceof HTMLButtonElement)) {
      throw new Error("expected send edit button");
    }
    expect(sendEditButton.disabled).toBe(false);
    fireEvent.click(sendEditButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.targetMessageId).toBe("message-1");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("clears the inline editor after an edit action is accepted", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    pasteInlineEditText(" updated");
    expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      const sendEditButton = getButtonByAriaLabel("Send edit");
      if (!(sendEditButton instanceof HTMLButtonElement)) {
        throw new Error("expected send edit button");
      }
      expect(sendEditButton.disabled).toBe(true);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(queryButtonByAriaLabel("Send edit")).toBeNull();
    });
  });

  it("returns to end-follow when an inline edit is submitted from scrollback", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    expect(chatHarness.sent[0]?.kind).toBe("editUserMessage");
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
  });

  it("returns to the reopened editor when an edit from scrollback is rejected", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    const originalMessageId = hostUserMessage().messageId;
    await chooseOwnMessageAction(originalMessageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "rejected",
        reason: "The host refused the edit.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
      const restoredRow = document.querySelector<HTMLElement>(
        `[data-message-id="${originalMessageId}"]`,
      );
      expect(restoredRow?.dataset.navigationHighlighted).toBe("true");
    });
  });

  it("seeds composer settings from last-used local settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.install("owner", []);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps an imported chat on its source provider over a resolved remembered pair", async () => {
    // The remembered pair is a RESOLVED Claude tuple, which is what made this a
    // defect rather than a seeding gap: the tile committed it as the chat's
    // live settings on mount, and from the next render on that commit outranked
    // the imported fallback the composer had already been handed.
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.installWithEvents("owner", [], null, [chatImportedEvent()]);

    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    // An inline edit runs on the tile's OWN settings chain rather than the
    // composer's picker store, so the frame it sends reads that chain directly.
    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.settings).toEqual({
      ...SESSION_SETTINGS,
      harnessId: IMPORTED_SOURCE_PROVIDER,
      // Empty on purpose: the seed hands the model back to the source
      // provider's own catalog rather than carrying Claude's slug across.
      model: "",
    });
  });

  it("keeps permission editable during an active turn", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    // The toolbar stays editable mid-turn: a queued message live-mirrors the
    // settings and steering reconciles the turn-start-baked ones.
    //
    // This used to also assert the absence of a "New mode applies to the next
    // turn" note, which the toolbar no longer renders at all - the host honours
    // a mid-turn permission change immediately, so that sentence was false.
    // A `queryByText` for retired copy passes whatever the toolbar does, so it
    // is dropped rather than kept as coverage it no longer provides.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "idle",
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("keeps completed assistant fork actions visible during a newer active turn", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    await screen.findByText("Implementation is complete.");
    const forkButton = screen.getByTestId("assistant-fork-chat");

    if (!(forkButton instanceof HTMLButtonElement)) {
      throw new Error("expected fork button");
    }
    expect(forkButton.disabled).toBe(false);
  });

  it("seeds fork title from the latest projected chat title", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) {
      throw new Error("expected live epic handle");
    }

    await act(async () => {
      await handle.store
        .getState()
        .renameArtifact(CHAT_ARTIFACT.id, "Latest title");
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    await screen.findByText("Implementation is complete.");
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));

    const titleInput = await screen.findByLabelText("Fork agent title");
    if (!(titleInput instanceof HTMLInputElement)) {
      throw new Error("expected fork title input");
    }
    expect(titleInput.value).toBe("Fork - Latest title");
  });

  it("keeps permission editable while approval is pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();

    // Approval-pending is still turn-in-progress, but the toolbar stays editable.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // And stays editable once the approval resolves - the state this case used
    // to describe through the retired note's absence.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("renders no next-turn note in the toolbar's left group, mid-turn or with an approval pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    // The retired "New mode applies to the next turn" note used to be an
    // `output[aria-live="polite"]` in this exact group. Assert its structural
    // absence rather than `queryByText` for the deleted copy, which would
    // pass trivially regardless of what the toolbar renders.
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-note-check",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();
  });

  it("renders file-edit approvals before generic approvals in the composer slot", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onFileEditApprovalRequested({
        kind: "fileEditApprovalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          approvalId: "file-approval-1",
          toolName: "apply_patch",
          description: "Edit source files",
          paths: ["/repo/src/app.ts"],
          operation: "edit",
          input: null,
          requestedAt: 2,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "bash",
          description: "Run tests",
          input: {
            metadata: { command: "bun test | head -50" },
            pattern: ["bun test", "head -50"],
          },
          planId: null,
          actions: [],
          requestedAt: 3,
          reason: null,
          reviewing: null,
        },
      });
    });

    const fileQueue = screen.getByTestId("file-edit-approval-prompt");
    const genericQueue = screen.getByTestId("approval-prompt");
    expect(
      fileQueue.compareDocumentPosition(genericQueue) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(fileQueue).getByText("/repo/src/app.ts")).not.toBeNull();
    expect(within(fileQueue).getByText("Edit")).not.toBeNull();
    expect(
      within(genericQueue).getByText("bun test | head -50"),
    ).not.toBeNull();

    fireEvent.click(within(fileQueue).getByRole("button", { name: "Approve" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "fileEditApprovalDecision") {
      throw new Error("expected fileEditApprovalDecision frame");
    }
    expect(frame.approvalId).toBe("file-approval-1");
    expect(frame.decision).toEqual({ approved: true });
  });

  describe("a chat whose stated kind is agent", () => {
    const AGENT_NOTICE =
      "Agents take their work from their bot. Message the bot instead.";
    const BOT_ID = "bot-of-chat-1";

    /** A chat record as the store takes it, with the kind it may state. */
    type KindedRecord = ChatRecordSummaryV17 &
      Pick<ChatRecordSummaryV18, "chatKind">;

    /** The tile's chat as a child of a bot, with `chatKind` as stated. */
    function publishRows(chatKind: ChatKind | null, revision: number): void {
      const bot: KindedRecord = {
        ...chatStarterRecord(null),
        chatId: BOT_ID,
        title: "The bot",
        chatKind: "bot",
      };
      const child: KindedRecord = {
        ...chatStarterRecord(null),
        parentChatId: BOT_ID,
        revision,
        ...(chatKind === null ? {} : { chatKind }),
      };
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      act(() => {
        handle.store.getState().applyChatRecords([bot, child], null);
      });
    }

    function positionRole(): string {
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      const state = handle.store.getState();
      const row = chatRow(state.chats.byId, CHAT_ARTIFACT.id);
      if (row === null) throw new Error("expected the chat's row");
      return classifyTaskChat(
        classifiableChat(row),
        censusOf({
          chatIds: Object.keys(state.chats.byId),
          artifactIds: taskArtifactIds(state),
        }),
      );
    }

    it("keeps the message box of a bot's child with no stated kind, an agent only by position", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      publishRows(null, 2);

      expect(positionRole()).toBe("agent");
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
    });

    it("swaps the message box for the notice in place once the record says agent", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      publishRows(null, 2);
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      const tile = screen.getByTestId("chat-tile");

      publishRows("agent", 3);

      await waitFor(() => {
        expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      // The same tile, not one opened anew.
      expect(screen.getByTestId("chat-tile")).toBe(tile);
    });

    function toastTexts(): string[] {
      return toast
        .getToasts()
        .flatMap((entry) =>
          "title" in entry && typeof entry.title === "string"
            ? [entry.title]
            : [],
        );
    }

    it.each([
      ["a next-step suggestion", "/implementation-validation all"],
      ["Implement", "Implement"],
    ] as const)(
      "offers no %s to send, and a click sends nothing",
      async (_name, label) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        renderChatTile();
        await waitForChatTileLoaded();
        publishRows("agent", 3);
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages: [
              hostUserMessage(),
              label === "Implement"
                ? planAssistantMessage()
                : nextStepsAssistantMessage(),
            ],
            activeTurn: null,
          });
        });

        const button =
          label === "Implement"
            ? screen.getByRole("button", { name: "Implement" })
            : getButtonContainingText(label);
        if (!(button instanceof HTMLButtonElement)) {
          throw new Error("expected a button");
        }
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
        expect(chatHarness.sent).toHaveLength(0);
      },
    );

    it("sends nothing from a folder dialog armed before the label, and says why", async () => {
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      publishRows("agent", 3);
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent).toHaveLength(0);
      // Answered as a lost permission is: the dialog stays, with its reason.
      expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("sends no steer from the restart question armed before the label, and says why", async () => {
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.harnesses = [
        harnessCatalogRow({
          id: "claude",
          supportedPermissionModes: [
            "supervised",
            "auto_accept_edits",
            "full_access",
          ],
        }),
      ];
      chatHarness.teardown();
      chatHarness.installWithSettings(
        "owner",
        [
          {
            kind: "prompt" as const,
            queueItemId: "queue-next-turn",
            messageId: "message-next-turn",
            message: {
              kind: "user",
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            sender: { type: "user", userId: "owner-1" },
            settings: AUTO_SESSION_SETTINGS,
            accountContext: { type: "PERSONAL" as const },
            sentFromHostId: null,
            delivery: "next_turn",
            status: "fallback",
            targetTurnId: null,
            steerRequest: null,
            fallbackReason: "This input cannot be safely steered.",
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        AUTO_SESSION_SETTINGS,
      );

      renderChatTile();

      await waitForChatTileLoaded();

      // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
      // compares, so the decision is `silent_inject` and the send fires on one
      // click - `permissionMode` is deliberately excluded from that comparison
      // (it applies live, no restart needed), which is exactly why an
      // unclamped `"auto"` on this frame would be the queue-steer regression.
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            agentMode: "regular",
            sameTurnSteeringSupported: false,
            turnId: "turn-1",
            status: "running",
            harnessId: AUTO_SESSION_SETTINGS.harnessId,
            model: AUTO_SESSION_SETTINGS.model,
            profileId: AUTO_SESSION_SETTINGS.profileId,
            userMessageId: "message-active",
            startedAt: 4,
            updatedAt: 4,
            reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
            serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
          },
        });
      });

      const row = screen.getAllByTestId("queued-message-row").at(0);
      if (row === undefined) throw new Error("Expected a queued row");
      const steerButton = row.querySelector(
        'button[aria-label="Steer queued message now"]',
      );
      if (!(steerButton instanceof HTMLButtonElement)) {
        throw new Error("Expected steer action to render as a button");
      }
      expect(steerButton.disabled).toBe(false);

      fireEvent.click(steerButton);

      // Sent unconfirmed: nothing here says the turn must end.
      const first = chatHarness.sent.at(-1);
      if (first === undefined || first.kind !== "queueSteerNow") {
        throw new Error("expected queueSteerNow frame");
      }
      expect(first.restartConfirmed).toBe(false);
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

      // The host refuses it: steering would end the turn, for the images.
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: first.clientActionId,
          action: "queueSteerNow",
          status: "rejected",
          reason: "Steering this message now would end the current turn.",
          code: "QUEUE_STEER_RESTART_UNCONFIRMED",
          backgroundStopTaskIds: [],
          token: null,
          steerRestartReasons: ["images"],
        });
      });

      const dialog = await screen.findByTestId(
        "steer-settings-conflict-dialog",
      );
      expect(dialog.textContent).toContain(
        "This agent can't take images while its turn is running.",
      );
      expect(chatHarness.sent.at(-1)).toBe(first);

      publishRows("agent", 3);
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

      expect(chatHarness.sent.at(-1)).toBe(first);
      expect(screen.getByTestId("steer-settings-conflict-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("closes an edit open in the Detailed view when the label arrives", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

      publishRows("agent", 3);

      await waitFor(() => {
        expect(queryButtonByAriaLabel("Send edit")).toBeNull();
      });
      expect(chatHarness.sent).toHaveLength(0);
    });
  });

  describe("a bot's chat answers approvals in the classic queue", () => {
    function request(approval: ChatApprovalState): void {
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval,
        });
      });
    }

    function decisionsSent(): ReadonlyArray<readonly [string, boolean]> {
      return chatHarness.sent.flatMap((frame) =>
        frame.kind === "approvalDecision"
          ? [[frame.approvalId, frame.decision.approved] as const]
          : [],
      );
    }

    async function loadedAs(input: {
      readonly access: "owner" | "viewer";
      readonly canAct: boolean;
    }): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: input.access,
          canAct: input.canAct,
          queueItems: [],
          settings: null,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
    }

    /** Two the person can answer, one they must answer alone, one with the judge. */
    function requestMixed(): void {
      request(approvalState("answerable-a", "tool"));
      request(approvalState("answerable-b", "tool"));
      request({ ...approvalState("cautious", "tool"), cautious: true });
      request({
        ...approvalState("with-judge", "tool"),
        reviewing: "reviewing",
      });
    }

    it("still asks a simple question with the conversation's own question card, which answers at once", async () => {
      await loadedAs({ access: "owner", canAct: true });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: null,
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });

      const card = await screen.findByRole("region", { name: "Question" });
      expect(within(card).getByText("Which path should we take?")).toBeTruthy();
      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      fireEvent.click(within(card).getByRole("button", { name: "Option A" }));
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "interviewAnswer",
      ]);
    });

    async function loadedWithProse(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), proseAssistantMessage()],
          activeTurn: null,
        });
      });
      await waitForChatTileLoaded();
    }

    it("draws none of the agent's prose in a bot's chat, and its pending approval in the queue below", async () => {
      await loadedWithProse();
      request(approvalState("approval-1", "tool"));

      // The bot layout: the person's message, with no Detailed-view menu.
      screen.getByText("Host chat content");
      expect(
        screen.queryByRole("button", { name: "Message actions" }),
      ).toBeNull();
      expect(screen.queryByText(AGENT_PROSE)).toBeNull();
      screen.getByTestId("approval-prompt");
    });

    it("draws the agent's prose in the Detailed view of the same chat", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await loadedWithProse();

      await screen.findByText(AGENT_PROSE);
    });

    it("draws the classic queue, not a card per approval", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));

      screen.getByTestId("approval-prompt");
      within(screen.getByTestId("approval-row")).getByRole("button", {
        name: "Approve",
      });
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("leaves the request pending when the person drafts a rule from 'Allow from now on…'", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request({
        ...approvalState("approval-1", "tool"),
        input: { command: "git push --force" },
        reason: {
          rule: "Force push",
          text: "This rewrites history.",
          tier: "soft",
        },
      });

      fireEvent.click(screen.getByTestId("approval-allow-from-now-on"));

      expect(decisionsSent()).toEqual([]);
      screen.getByTestId("approval-row");
    });

    it("approves all but the cautious and the judge-held rows", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Approve all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", true],
        ["answerable-b", true],
      ]);
    });

    it("denies all but the judge-held row, the cautious one included", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Deny all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", false],
        ["answerable-b", false],
        ["cautious", false],
      ]);
    });

    it("disables the buttons for someone who is not a viewer but cannot act, and a press sends nothing", async () => {
      await loadedAs({ access: "owner", canAct: false });
      request(approvalState("approval-a", "tool"));
      request(approvalState("approval-b", "tool"));

      const buttons = [
        screen.getByRole("button", { name: /Approve all/ }),
        screen.getByRole("button", { name: /Deny all/ }),
        ...screen.getAllByRole("button", { name: "Approve" }),
        ...screen.getAllByRole("button", { name: "Deny" }),
      ];
      expect(buttons).toHaveLength(6);
      for (const button of buttons) {
        expect(button).toHaveProperty("disabled", true);
        fireEvent.click(button);
      }
      expect(decisionsSent()).toEqual([]);
    });

    it("draws no approval surface for a viewer", async () => {
      await loadedAs({ access: "viewer", canAct: false });
      request(approvalState("approval-1", "tool"));

      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("sends one decision per request until the host refuses it, and then takes one again", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));
      const approve = (): void => {
        fireEvent.click(
          within(screen.getByTestId("approval-row")).getByRole("button", {
            name: "Approve",
          }),
        );
      };

      approve();
      approve();
      expect(decisionsSent()).toEqual([["approval-1", true]]);

      const frame = chatHarness.sent.find(
        (candidate) => candidate.kind === "approvalDecision",
      );
      if (frame === undefined) {
        throw new Error("expected a decision frame");
      }
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: frame.clientActionId,
          action: frame.kind,
          status: "rejected",
          reason: "The approval request is no longer pending.",
          code: "APPROVAL_NOT_FOUND",
          backgroundStopTaskIds: [],
          token: null,
        });
      });

      approve();
      expect(decisionsSent()).toEqual([
        ["approval-1", true],
        ["approval-1", true],
      ]);
    });
  });

  it("does not replace the composer for stale streaming interview blocks", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [],
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("renders an interview composer card only while the host marks it pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.getByText("Which path should we take?")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Regular Mode")).toBeNull();

    act(() => {
      chatHarness.callbacks().onInterviewErrored({
        kind: "interviewErrored",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        blockId: "question-1",
        reason: "interrupted",
        resolvedAt: 4,
        settlementId: null,
        settlementSource: null,
        outcome: null,
        draftAnswers: [],
        delivery: null,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("lands a jump on the pending interview card of a hidden tile and lets its highlight go 600ms after the tile is shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // Kept mounted under `display:none`, as `TopLevelTabHost` keeps a task
      // that is not in front.
      const tree = (paneVisible: boolean) => (
        <PaneVisibilityContext.Provider value={paneVisible}>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>
      );
      const { rerender } = render(tree(false));
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: null,
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });
      const highlighted = (): string | null =>
        screen
          .getByRole("region", { name: "Question" })
          .getAttribute("data-navigation-highlighted");

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
            kind: "block",
            blockId: "question-1",
          });
      });
      await waitFor(() => {
        expect(highlighted()).toBe("true");
      });
      // Hidden, the card cannot paint, so its ring's time has not started.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(highlighted()).toBe("true");

      rerender(tree(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBe("true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows resolved Q&A fork actions while the assistant turn continues", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), answeredInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    expect(
      await screen.findByRole("button", { name: "Cross Question" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "A/B Fork" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cross Question" }));

    const titleInput = await screen.findByLabelText("Fork agent title");
    if (!(titleInput instanceof HTMLInputElement)) {
      throw new Error("expected fork title input");
    }
    expect(titleInput.value).toBe("Cross Question - Chat 1");

    const forkButton = screen.getByRole("button", { name: "Fork" });
    expect(within(forkButton).getByText(modLabel())).not.toBeNull();
    expect(within(forkButton).getByText("↵")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Enter", metaKey: true });

    const [forkCall] = forkCreateTestState.mutate.mock.calls;
    expect(forkCall[0].forkSource.interviewBlockId).toBe("question-1");
  });

  it("shows Q&A fork actions after the question is skipped", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), skippedInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    expect(
      await screen.findByRole("button", { name: "Cross Question" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "A/B Fork" })).not.toBeNull();
  });

  it("falls back to client-local last-used settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: UPDATED_QUEUE_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("uses per-epic settings before global settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps an existing null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps a remounted null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    rendered.unmount();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("seeds composer settings from persisted chat settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("updates composer settings when the host publishes a changed settings snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps local composer settings when a host snapshot leaves persisted settings unchanged", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        SESSION_SETTINGS.harnessId,
        SESSION_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(SESSION_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        SESSION_SETTINGS.reasoningEffort ?? "",
      );
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], QUEUED_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps live toolbar settings over persisted chat settings after remount", async () => {
    installResolvedToolbarCatalog();
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);
    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        QUEUED_SETTINGS.harnessId,
        QUEUED_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(QUEUED_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        QUEUED_SETTINGS.reasoningEffort ?? "",
      );
    });

    rendered.unmount();
    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("toolbar changes inside an epic update that epic bucket immediately", async () => {
    installResolvedToolbarCatalog();
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_ID),
    ).toBeNull();
  });

  it("sends next-step clicks as current-setting slash commands during active turns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await advanceLegendListTime(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "implementation-validation",
                trigger: "/",
              },
            },
            { type: "text", text: " all" },
          ],
        },
      ],
    });
  });

  it("clamps a next-step send off the harness row when it does not list auto", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof: the catalog line is new enough to spell `auto` at all, so
    // the clamp below is decided by the ROW, not this half of the gate.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    // Installed as the CHAT's own persisted settings, and re-asserted with the
    // exact same tuple on the snapshot below: `chat-session-store` replaces a
    // live composer edit outright whenever a snapshot's settings differ from
    // what it last recorded (`authoritativeSettingsChanged`), so a toolbar
    // edit here would be clobbered the moment the next-steps message arrives.
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    // `auto`'s own declared fallback (`PERMISSION_FALLBACK_MODE.auto`), not
    // the row's most-restrictive supported mode - the row honors
    // `auto_accept_edits` too, so the walk stops there.
    expect(frame.settings.permissionMode).toBe("auto_accept_edits");
  });

  it("preserves auto on a next-step send when the harness row lists it", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("passes auto through a next-step send unclamped when the harness catalog has not answered", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof present (so the HOST half of the gate cannot be what lets
    // `auto` through), but no row for "claude" at all - `harnessCatalogTestState`
    // is left at its default empty array, the same "catalog never answers"
    // state every other test in this file already runs under.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send off the harness row when it does not list auto", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  it("asks before a queued steer the host would restart the turn for, and sends it confirmed", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    // Sent unconfirmed: nothing here says the turn must end.
    const first = chatHarness.sent.at(-1);
    if (first === undefined || first.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(first.restartConfirmed).toBe(false);
    expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

    // The host refuses it: steering would end the turn, for the images.
    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: first.clientActionId,
        action: "queueSteerNow",
        status: "rejected",
        reason: "Steering this message now would end the current turn.",
        code: "QUEUE_STEER_RESTART_UNCONFIRMED",
        backgroundStopTaskIds: [],
        token: null,
        steerRestartReasons: ["images"],
      });
    });

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(dialog.textContent).toContain(
      "This agent can't take images while its turn is running.",
    );
    expect(chatHarness.sent.at(-1)).toBe(first);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    const confirmed = chatHarness.sent.at(-1);
    if (confirmed === undefined || confirmed.kind !== "queueSteerNow") {
      throw new Error("expected a confirmed queueSteerNow frame");
    }
    expect(confirmed.clientActionId).not.toBe(first.clientActionId);
    expect(confirmed.queueItemId).toBe(first.queueItemId);
    expect(confirmed.newSettings).toEqual(first.newSettings);
    expect(confirmed.restartConfirmed).toBe(true);
    await waitFor(() => {
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();
    });
  });

  it("passes auto through a queued steer-now send when the harness row lists it", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send confirmed through the restart dialog", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Differs from `AUTO_SESSION_SETTINGS` only on `reasoningEffort` - a
    // field `decideSteerSettings` DOES compare - so the decision is
    // `interrupt_restart` instead of `silent_inject`: the click opens the
    // confirm dialog rather than sending immediately.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: "high",
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent).toHaveLength(0);
    const dialog = screen.getByTestId("steer-settings-conflict-dialog");
    const confirmButton = within(dialog).getByTestId(
      "steer-settings-conflict-confirm",
    );

    fireEvent.click(confirmButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  // A next-step click never touches the composer, so the chip has to come out of
  // `buildSubmittedChatJSONContent`. When that converter was `/`-only the `$`
  // prompt stayed prose, which cost more than the pill: with neither a
  // `slashCommand` node nor a leading `/name` in the text, the host resolved no
  // invocation at all and the skill silently never ran.
  it("sends a $-prefixed next step as a skill chip", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), skillNextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "$traycer-implement Implement the runtime ticket.",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "traycer-implement",
                harnessId: "claude",
                kind: "skill",
                description: "Implement a ticket",
                argumentHint: null,
                path: "/repo/.agents/skills/traycer-implement/SKILL.md",
                trigger: "$",
              },
            },
            { type: "text", text: " Implement the runtime ticket." },
          ],
        },
      ],
    });
  });

  it("disables next-step sends while a turn is stopping", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: stoppingActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("disables next-step sends while a stop request is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("stop");

    await waitFor(() => {
      expect(nextStepButton.disabled).toBe(true);
    });

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
  });

  it("disables next-step sends while a blocking approval is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps next-step sends enabled for plan-only approvals", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-plan-1", "plan"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends active permission updates when the toolbar permission changes during a turn", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: QUEUED_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.setPermission("full_access");
    });

    await waitFor(() => expect(chatHarness.sent).toHaveLength(1));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "activePermissionModeUpdate") {
      throw new Error("expected activePermissionModeUpdate frame");
    }
    expect(frame.permissionMode).toBe("full_access");
  });

  it("sends an initial handoff through chat.subscribe after owner readiness exactly once", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    expect(chatHarness.sent).toHaveLength(0);

    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.content).toEqual(INITIAL_HANDOFF_CONTENT);
    expect(frame.settings).toEqual(INITIAL_HANDOFF_SETTINGS);

    act(() => {
      chatHarness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        message: {
          role: "user",
          messageId: frame.messageId,
          sender: { type: "user", userId: "owner-1" },
          message: {
            kind: "user",
            content: INITIAL_HANDOFF_CONTENT,
            browserAnnotations: [],
          },
          timestamp: 3,
          sessionAnchor: null,
        },
      });
    });

    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs),
    ).toEqual([]);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("consumes an initial handoff after the send action is accepted", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toEqual([]);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(chatHarness.sent).toHaveLength(1);
  });

  // `-MPLN`, the CLASS: every restoration path ends at one unconditional
  // `replaceDraftContent`, so any of them could overwrite a newer unsent
  // draft. The accepted-send pass makes it typical rather than rare - queueing
  // a send and carrying on typing is the ordinary way to use a queue - but the
  // guard belongs at the consumption point, where all four paths arrive.
  it("keeps a newer composer draft and states the restored prompt instead", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    // The user has started a different message while the send was in flight.
    const newerDraft = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "a newer thought" }],
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, newerDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    // The handoff still settles - the restoration was consumed, not stranded.
    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // ...and the newer draft is untouched. The older prompt's own durability
    // is `stateFailedSendRestoration`'s job, asserted at the store level.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(newerDraft);
  });

  // `-NRiY`: submittability is text OR image atoms, and `contentIsSubmittable`
  // is the shared answer. A plain-text reading calls an attachment-only draft
  // empty and this guard then overwrites images the user could have SENT -
  // content that cannot be retyped at all.
  it("keeps an attachment-only newer draft and states the restored prompt", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    const attachmentOnlyDraft = {
      type: "doc" as const,
      content: [
        {
          type: "imageAttachment" as const,
          attrs: {
            id: "image-newer",
            fileName: "newer.png",
            b64content: "zzz",
            mimeType: "image/png",
            size: 64,
            byHashEligible: true,
          },
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, attachmentOnlyDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // The images survive - projecting to "" does not make them absent.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(attachmentOnlyDraft);
  });

  it("marks rejected initial handoffs failed and restores the prompt", async () => {
    registerWaitingChatHandoff();
    // The shared fixture seeds a non-empty draft for the send tests. A chat
    // opened FROM a landing prompt has an empty composer - the prompt went to
    // the host, not to the draft - so this is the precondition the case is
    // named for. With text already there the prompt is stated instead, which
    // the sibling test above pins.
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          CHAT_ADDRESS,
          { type: "doc", content: [{ type: "paragraph" }] },
          null,
        );
    });

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: "NOT_OWNER",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toMatchObject({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Initial landing prompt" }],
        },
      ],
    });
    const failed = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(failed).toMatchObject({ status: "failed" });
    // CONTAINS, not equals. `failureReason` carries the restoration's reason,
    // which is a COMPOSED statement - the host's sentence plus whatever
    // qualifications the send inherited (drift, delivery, worktree). Its exact
    // text is owned by `chat-queue-reconciler` and asserted there; pinning the
    // whole string here made this tile test fail for a qualification firing
    // correctly one layer down.
    expect(failed.failureReason).toContain(
      "Only the agent owner can perform this action.",
    );
  });

  it("does not send an initial handoff while the chat opens read-only", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(seedDocWithChat, "editor");
    chatHarness.install("viewer", []);
    registerWaitingChatHandoff();

    renderChatTile();

    await waitForChatTileLoaded();

    expect(chatHarness.sent).toHaveLength(0);
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
    ).toMatchObject({
      status: "waitingChat",
      chatId: CHAT_ARTIFACT.id,
    });
    expect(await screen.findByText("Read-only viewer.")).not.toBeNull();
  });

  it("lets a read-only environment viewer clone through the existing fork dialog", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(seedDocWithChat, "editor");
    chatHarness.install("viewer", []);
    taskSandboxTestState.task = {
      kind: "sandbox",
      name: "Shared environment",
    };
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "Shared environment",
        environmentId: "env-team-shared",
      }),
    ];
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-2",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-2", username: "Viewer" },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clone agent" }));
    expect(await screen.findByLabelText("Fork agent title")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("gates pending interview controls from the host access role", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(
      await screen.findByText("Which path should we take?"),
    ).not.toBeNull();
    // A choice in a bot's conversation answers at once, so the owner's is
    // found enabled rather than picked.
    const ownerChoice = screen.getByRole("button", { name: "Option A" });
    if (!(ownerChoice instanceof HTMLButtonElement)) {
      throw new Error("expected the question's choice");
    }
    expect(ownerChoice.disabled).toBe(false);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.queryByText("Which path should we take?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Option A" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clone agent" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("renders queued messages with compact row actions", async () => {
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-same-turn",
        messageId: "message-same-turn",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "same_turn",
        status: "pending",
        targetTurnId: "turn-1",
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        kind: "prompt" as const,
        queueItemId: "queue-next-turn",
        messageId: "message-next-turn",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "fallback",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: "This input cannot be safely steered.",
        createdAt: 3,
        updatedAt: 3,
      },
    ];
    chatHarness.installWithSettings("owner", queueItems, QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByTestId("queue-panel")).toBeNull();
    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByTestId("queued-message-header")).not.toBeNull();
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    expect(screen.queryByText(/After next tool/)).toBeNull();
    expect(screen.queryByText(/After current turn/)).toBeNull();
    expect(screen.queryByText("This turn")).toBeNull();
    expect(screen.queryByText("Up next")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Queued message delivery details",
      }),
    ).toBeNull();
    expect(getButtonByAriaLabel("Steer queued message now").disabled).toBe(
      true,
    );

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: QUEUED_SETTINGS.harnessId,
          model: QUEUED_SETTINGS.model,
          profileId: null,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: QUEUED_SETTINGS.reasoningEffort,
          serviceTier: QUEUED_SETTINGS.serviceTier,
        },
      });
    });
    const nextTurnRow = screen.getAllByTestId("queued-message-row").at(1);
    if (nextTurnRow === undefined) {
      throw new Error("Expected a next-turn queued row");
    }
    const steerButton = nextTurnRow.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent.at(-1)).toMatchObject({
      kind: "queueSteerNow",
      queueItemId: "queue-next-turn",
    });
  });

  it("caps queued message list height and scrolls internally", async () => {
    chatHarness.teardown();
    chatHarness.install(
      "owner",
      Array.from({ length: 8 }, (_, index) => ({
        kind: "prompt" as const,
        queueItemId: `queue-${index}`,
        messageId: `scroll-message-${index}`,
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: index,
        updatedAt: index,
      })),
    );

    renderChatTile();

    await waitForChatTileLoaded();

    const list = screen.getByTestId("queued-message-list");
    expect(list.className).toContain("max-h-[min(40dvh,24rem)]");
    expect(list.className).toContain("overflow-y-auto");
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(8);
  });

  it("shows read-only queue chrome for viewers", async () => {
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "TEAM" as const, teamId: "team-test" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    chatHarness.install("viewer", queueItems);

    renderChatTile();

    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems,
        settings: null,
        messages: [hostUserMessage()],
        activeTurn: null,
      });
    });

    expect(screen.getByText("Owner manages queue")).not.toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Steer queued message now" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clone agent" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("updates queued item settings from composer toolbar while editing", async () => {
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByText("1 message")).not.toBeNull();
    expect(screen.queryByText("After current turn")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission("full_access");
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
      "queueEdit",
      "queueSettingsUpdate",
    ]);
    const settingsFrame = chatHarness.sent.find(
      (
        frame,
      ): frame is Extract<
        ChatSubscribeClientFrame,
        { readonly kind: "queueSettingsUpdate" }
      > => frame.kind === "queueSettingsUpdate",
    );
    expect(settingsFrame?.queueItemId).toBe("queue-1");
    expect(settingsFrame?.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  // The save-and-steer routing (mod-enter → after_safe_point →
  // queueEdit + queueSteerNow) lives in chat-tile-queue-edit-steer.test.tsx,
  // which drives the real useChatComposerSubmit + the tile's edit-arm logic
  // without depending on TipTap DOM key events under jsdom. Plain Enter edit
  // → queueSettingsUpdate remains covered by the settings-update test above.

  it("cancels queued edit mode from the composer and clears the queued content when there was no previous draft", async () => {
    useComposerDraftStore.setState({ drafts: {} });
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe("");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(true);
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("cancels queued edit mode from the composer and restores the previous draft", async () => {
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual(PENDING_DRAFT_CONTENT);
  });

  it("keeps the original draft snapshot when switching queued items before cancelling edit", async () => {
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        kind: "prompt" as const,
        queueItemId: "queue-2",
        messageId: "message-queue-2",
        message: {
          kind: "user",
          content: SECOND_QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 3,
        updatedAt: 3,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    const editButtons = screen.getAllByRole("button", {
      name: "Edit queued message",
    });
    const firstEditButton = editButtons[0];
    const secondEditButton = editButtons[1];
    if (
      !(firstEditButton instanceof HTMLButtonElement) ||
      !(secondEditButton instanceof HTMLButtonElement)
    ) {
      throw new Error("expected queued edit buttons");
    }

    fireEvent.click(firstEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(secondEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Second queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );
  });

  /**
   * Cross-tile transcript jumps (the communication-graph timeline parks one,
   * this tile performs it).
   *
   * The load-bearing case is a WARM tile: the graph stream and the chat stream
   * are independent, so the timeline routinely exposes a row before this tile's
   * own transcript has it. Consuming the request then would burn it - the
   * transcript marks the request handled and only afterwards finds it has no
   * index entry - and the row would arrive with nothing left parked.
   */
  it("holds a parked transcript jump until its target message streams in", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          // A2A rows anchor on the DELIVERED message, which reaches the receiving
          // chat as a user row - and user rows are the ones keyed by `messageId`.
          messageId: DELIVERED_A2A_MESSAGE_ID,
        });
    });

    // Warm tile, target absent: the request must SURVIVE, not be swallowed.
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
      ],
    ).not.toBeUndefined();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
  });

  it("consumes an end jump without waiting for a transcript row", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, { kind: "end" });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
  });

  /**
   * Find in one tile navigates THAT tile to an older hit through this same
   * jump. The chat can be open in a second tile (`duplicateTab`), which must
   * neither move nor swallow a jump addressed to the other.
   */
  it("leaves a jump addressed to another tile of the same chat to that tile", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

    // Parked by find in the chat's other tile.
    act(() => {
      useChatTranscriptJumpStore.setState({
        requestsByChatId: {
          [key]: {
            target: { kind: "end" },
            requestId: 1_000,
            tileInstanceId: "inst-chat-2",
          },
        },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).not.toBeUndefined();

    // The same wait is enough for this tile to act on its own jump.
    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestTileJump(HOST_ID, CHAT_ARTIFACT.id, CHAT_ARTIFACT.instanceId, {
          kind: "end",
        });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).toBeUndefined();
  });

  it("resolves a durable assistant message id to its projected transcript row", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          // Notification rows persist the protocol message id. Assistant
          // transcript rows are keyed by turn (`assistant:<turnId>`), so the
          // jump must resolve through ChatMessageModel.persistentMessageId.
          messageId: "next-steps-msg",
        });
    });

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-next-steps"]'),
    ).not.toBeNull();
  });

  /**
   * History's own case: a hit names the record it matched, and a turn folded
   * from several records renders under the LAST one's id. A hit on an earlier
   * record named no row, so the jump stayed parked until its TTL dropped it.
   */
  it("resolves an earlier record of a turn folded from several records", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          messageId: "folded-first",
        });
    });

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [
          hostUserMessage(),
          foldedTurnRecord("folded-first", 2),
          foldedTurnRecord("folded-last", 3),
        ],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-folded"]'),
    ).not.toBeNull();
  });

  it("lands an event jump on the exact inline queued-preparation failure", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "event",
          eventId: "queued-preparation-failure",
        });
    });

    const failure = {
      eventId: "queued-preparation-failure",
      type: "send.failed",
      timestamp: 2_000,
      clientActionId: null,
      actor: null,
      message: "The queued prompt could not be prepared.",
      turnId: null,
      messageId: null,
      queueItemId: "queue-item-1",
      approvalId: null,
      blockId: null,
      severity: "warning",
      metadata: {
        code: "QUEUED_PROMPT_PREPARATION_FAILED",
        notificationAnchor: true,
      },
    } satisfies ChatEvent;
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        events: [failure],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
    // A bot's conversation folds the failure's own words under Details.
    const failureRow = document.querySelector<HTMLElement>(
      `[data-message-id="${chatTranscriptEventRowId(failure.eventId)}"]`,
    );
    if (failureRow === null) {
      throw new Error("expected the failure's own row");
    }
    fireEvent.click(
      within(failureRow).getByRole("button", { name: "Details" }),
    );
    expect(
      within(failureRow).getByText("The queued prompt could not be prepared."),
    ).not.toBeNull();
  });

  it("expands the target card once a parked block jump resolves", async () => {
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "block",
          blockId: "next-steps-block",
        });
    });
    await act(async () => {
      await Promise.resolve();
    });
    // Nothing opened yet - the block's message has not arrived.
    expect(
      useToolOpenStore
        .getState()
        .openIds.has(
          scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
        ),
    ).toBe(false);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    // The scroll path ran: landing on a card expands it.
    await waitFor(() => {
      expect(
        useToolOpenStore
          .getState()
          .openIds.has(
            scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
          ),
      ).toBe(true);
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
      ],
    ).toBeUndefined();
  });

  it("drops a parked jump quietly when its target never arrives", async () => {
    // `shouldAdvanceTime` keeps every other timer in the tile running on the
    // real clock; only the jump's TTL is fast-forwarded.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
            kind: "message",
            messageId: "message-that-never-arrives",
          });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).not.toBeUndefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });

      // Cleared, with no error surfaced: the tile is open on the right agent,
      // which is the degrade this feature already accepts for anchor-less rows.
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  function stageChatWorktreeDraft(worktreePath: string): void {
    const entry: WorktreeFolderIntent = {
      kind: "import",
      workspacePath: "/Users/test/project",
      repoIdentifier: null,
      isPrimary: true,
      worktreePath,
    };
    useWorktreeIntentStagingStore.getState().stageIntent(
      {
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      },
      { entries: [entry] },
    );
  }

  function runningShellOnProject(): ManagedCommand {
    return {
      id: "sh-dropped",
      monitoring: false,
      description: "watch",
      command: "npm run dev",
      cwd: "/Users/test/project/apps",
      cadence: null,
      status: { state: "running", pid: 42, startedAtMs: 1 },
      chatId: CHAT_ARTIFACT.id,
      relaunchOnHostRestart: false,
      createdAtMs: 1,
      updatedAtMs: 1,
    };
  }

  async function loadChatWithDroppedShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  async function loadBusyChatWithShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  function submitComposerWithEnter(): void {
    // The composer's prompt editor is the only textbox while the inline
    // message editor is closed; its accessible name is the placeholder,
    // which varies with narrow/steer-hint state, so the bare role query is
    // the stable handle.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  }

  it("sends clean during a running turn when no workspace draft is staged", async () => {
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends clean during a running turn when the staged draft restates the binding", async () => {
    useWorktreeIntentStagingStore.getState().stageIntent(
      {
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      },
      {
        entries: [
          {
            kind: "local",
            workspacePath: "/Users/test/project",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    );
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  // The composer's own text through the dialog: kept while it asks, cleared
  // by the confirmed send (which used to leave it behind as a duplicate of
  // the queued message), kept by a dismiss.
  it("clears the composer once Send and switch dispatches its send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
    expect(screen.getByTestId("teardown-commit-immediate").textContent).toBe(
      "Send and switch",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("refuses a second gated send while the folder dialog asks about the first", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    // A next-step send arriving under the dialog must not replace the
    // composer send the dialog is about.
    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(JSON.stringify(frame.content)).not.toContain(
      "/implementation-validation",
    );
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("keeps the composer text when the folder dialog is dismissed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
  });

  it("gates a next-step click on a staged rebind with the teardown dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual(
        frame.worktreeIntent,
      );
    });
  });

  describe("the seeded worktree overlay", () => {
    const PROJECT = "/Users/test/project";
    const SIBLING = "/Users/test/sibling";

    function seededWorktree(
      workspacePath: string,
      branchName: string,
    ): WorktreeFolderIntent {
      return {
        kind: "worktree",
        workspacePath,
        repoIdentifier: null,
        isPrimary: workspacePath === PROJECT,
        branch: {
          type: "new",
          name: branchName,
          source: "main",
          carryUncommittedChanges: false,
        },
        scripts: null,
      };
    }

    const PROJECT_SEED = seededWorktree(PROJECT, "polite-turtle");
    const SIBLING_SEED = seededWorktree(SIBLING, "polite-otter");

    function seededDelivery(
      state: ChatMessageDeliveryV142["state"],
      entries: ReadonlyArray<WorktreeFolderIntent>,
    ): ChatMessageDeliveryV142 {
      return {
        messageId: "message-1",
        revision: 1,
        state,
        worktreeIntent: { entries: [...entries] },
      };
    }

    function emitSeededSnapshot(
      messageDelivery: ChatMessageDeliveryV142 | null,
      worktreeBinding: WorktreeBinding | null,
    ): void {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
          messageDelivery,
          worktreeBinding,
        });
      });
    }

    function emitDeliveryChanged(delivery: ChatMessageDeliveryV142): void {
      act(() => {
        chatHarness.callbacks().onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          delivery,
        });
      });
    }

    it.each([
      ["the placeholder local binding", testWorktreeBinding()],
      ["no binding yet", null],
    ])(
      "shows only the worktree entries from a pending snapshot over %s",
      async (_label, binding) => {
        renderChatTile();
        await waitForChatTileLoaded();

        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, [
            PROJECT_SEED,
            {
              kind: "local",
              workspacePath: SIBLING,
              repoIdentifier: null,
              isPrimary: false,
            },
          ]),
          binding,
        );

        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries: [PROJECT_SEED],
          });
        });
      },
    );

    const WITHDRAWN_STATE: ChatMessageDeliveryV142["state"] = {
      phase: "withdrawn",
      code: "WORKTREE_SETUP_FAILED",
      reason: "The worktree could not be created.",
      missingHashes: [],
      restore: null,
      restoreClaimed: false,
    };

    it.each<[string, ChatMessageDeliveryV142["state"]]>([
      [
        "started",
        { phase: "started", turnId: "turn-1", assistantMessageId: "reply-1" },
      ],
      ["withdrawn", WITHDRAWN_STATE],
    ])(
      "shows the owed worktree through preparing, then marks it failed at %s",
      async (_label, terminalState) => {
        renderChatTile();
        await waitForChatTileLoaded();
        const entries = [PROJECT_SEED];
        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, entries),
          testWorktreeBinding(),
        );

        emitDeliveryChanged(seededDelivery({ phase: "preparing" }, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries,
          });
        });
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([]);

        emitDeliveryChanged(seededDelivery(terminalState, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
            PROJECT,
          ]);
        });
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries,
        });
      },
    );

    it("drops a failed folder from the overlay and the failed list once the binding has its worktree", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery(WITHDRAWN_STATE, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          SIBLING,
        ]);
      });
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
        entries: [SIBLING_SEED],
      });
    });

    it("retires the overlay when the host nulls the intent during preparing", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      emitSeededSnapshot(
        seededDelivery({ phase: "preparing" }, [PROJECT_SEED]),
        testWorktreeBinding(),
      );
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED],
        });
      });

      emitDeliveryChanged({
        messageId: "message-1",
        revision: 2,
        state: { phase: "preparing" },
        worktreeIntent: null,
      });
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toBeNull();
      });
    });

    it("drops a landed folder and keeps its pending sibling", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery({ phase: "preparing" }, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED],
        });
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [SIBLING_SEED],
        });
      });
    });

    it("puts a newer dispatched intent after the seed, which is what lets it win that folder", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: seededDelivery({ phase: "preparing" }, [
            PROJECT_SEED,
            SIBLING_SEED,
          ]),
        });
      });

      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED, ...dispatched],
        });
      });
    });

    it("takes the folder a dispatched intent names off the failed list of a withdrawn seed", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: {
            ...seededDelivery(WITHDRAWN_STATE, [PROJECT_SEED, SIBLING_SEED]),
            // A withdrawn message is not part of the transcript; naming the
            // visible user message would hide the next-step button.
            messageId: "unrelated-message",
          },
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      const dispatchedPaths = dispatched.map((entry) => entry.workspacePath);
      const expectedFailed = [PROJECT, SIBLING].filter(
        (path) => !dispatchedPaths.includes(path),
      );
      expect(expectedFailed).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual(
          expectedFailed,
        );
      });
    });
  });

  it("sends a next-step click clean when no workspace draft is staged", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("refuses a confirmed next-step send when a blocking approval arrived under the dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-under-dialog", "tool"),
      });
    });

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(
      readStagedWorktreeIntent({
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      }),
    ).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-under-dialog",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("holds an implement-plan click to the next-step send rule under a blocking approval", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), planAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    // One send rule at every point: the Implement button disables exactly like
    // a next-step chip, a click stays refused with or without a staged rebind
    // (identical to the no-draft immediate path), and nothing is sent.
    const implementButton = screen.getByRole("button", { name: "Implement" });
    if (!(implementButton instanceof HTMLButtonElement)) {
      throw new Error("expected implement button");
    }
    expect(implementButton.disabled).toBe(true);
    fireEvent.click(implementButton);
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // Rule flips back with the approval: the click now reaches the rebind
    // gate, which discloses the staged rebind instead of sending silently.
    expect(implementButton.disabled).toBe(false);
    fireEvent.click(implementButton);
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("re-discloses the next send while the draft stays staged after a deferral", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps the send confirmation open with a reason when it cannot proceed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(screen.getByTestId("teardown-commit-refusal").textContent).toBe(
      "You don't have permission to send.",
    );

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("re-discloses when staging mutates under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      stageChatWorktreeDraft("/wt/b");
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") {
      throw new Error("expected send frame");
    }
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/b",
    });
  });

  it("drops an armed send when the tile repoints to another chat", async () => {
    stageChatWorktreeDraft("/wt/a");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    rendered.rerender(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        id: "chat-2",
        instanceId: "inst-chat-2",
        name: "Chat 2",
      }),
    );
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("re-discloses when the holder set changes under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [
          runningShellOnProject(),
          {
            ...runningShellOnProject(),
            id: "sh-other",
            command: "sleep 1",
          },
        ],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "sleep 1",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("the pane's Try again reaches retryFromUser", async () => {
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile")).toBeTruthy();
    });
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    const retryFromUser = vi.fn();
    const original = handle.store.getState().retryFromUser;
    handle.store.setState({
      retryFromUser: () => {
        retryFromUser();
        original();
      },
    });

    act(() => {
      chatHarness.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason: "CHAT_INVALID: gone",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(retryFromUser).toHaveBeenCalledTimes(1);
  });

  it("opens a subagent's conversation over the transcript with a notice naming it, and Back to chat returns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), subagentAssistantMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();

    const openControl = Array.from(
      document.querySelectorAll<HTMLElement>("[data-subagent-open-as-chat]"),
    ).find(
      (element) => element.dataset.subagentOpenAsChat === SUBAGENT_BLOCK_ID,
    );
    if (openControl === undefined) {
      throw new Error("expected the subagent card's open-as-chat control");
    }
    fireEvent.click(openControl);

    expect(screen.getByTestId("subagent-chat-view")).not.toBeNull();
    expect(screen.getByTestId("subagent-view-notice").textContent).toContain(
      "You're viewing Mendel's conversation.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
  });

  describe("turn-completed announcement title", () => {
    const REF_NAME = "Untitled agent";

    function seedDocWithChatTitle(title: string) {
      return (doc: Y.Doc): void => {
        seedDocWithChat(doc);
        const chat = doc.getMap("epic").get("chats");
        if (!(chat instanceof Y.Map)) throw new Error("expected chats map");
        const record: unknown = chat.get(CHAT_ARTIFACT.id);
        if (!(record instanceof Y.Map)) throw new Error("expected chat record");
        record.set("title", title);
      };
    }

    function liveRegionText(): string {
      const region = document.querySelector(
        '[role="status"][aria-live="polite"][aria-atomic="true"]',
      );
      return region === null ? "" : region.textContent;
    }

    async function announcedAfterCompletedTurn(input: {
      readonly liveTitle: string;
      readonly stateTitle: string;
    }): Promise<string> {
      harness.teardown();
      chatHarness.teardown();
      harness.install(seedDocWithChatTitle(input.liveTitle), "editor");
      chatHarness.install("owner", []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // The tile ref keeps its opening-name snapshot, as a chat opened before
      // its title was generated does.
      render(
        chatTileTestTree(queryClient, true, {
          ...CHAT_ARTIFACT,
          name: REF_NAME,
        }),
      );
      await waitForChatTileLoaded();

      const callbacks = chatHarness.callbacks();
      const withStateTitle: ChatStreamCallbacks = {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, title: input.stateTitle },
            },
          });
        },
      };
      const assistant = nextStepsAssistantMessage();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: withStateTitle,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), assistant],
          activeTurn: null,
        });
      });
      await settleLegendList();
      return liveRegionText();
    }

    it("announces the projected live title, not the ref's opening-name snapshot", async () => {
      // Restoring `taskTitle={props.node.name}` announces "Untitled agent
      // finished responding." here: the ref name is REF_NAME while the store
      // holds "Real Title", so the exact-text assertion goes red.
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
      });
      expect(text).toBe("Real Title finished responding.");
    });

    it("falls back to the chat state title when the live title is empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "State Title",
      });
      expect(text).toBe("State Title finished responding.");
    });

    it("falls back to the ref name when both titles are empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "",
      });
      expect(text).toBe("Untitled agent finished responding.");
    });
  });

  // The host retires the composer's prompt suggestion on any send (an
  // edit-and-resend included) and broadcasts that clear BEFORE it acks the
  // action, so between the click and the ack the store still holds the value the
  // send retires. The tile must not offer it in that window. These drive the
  // real tile, composer and session store through host frames and read the
  // composer's live placeholder, which is where the suggestion shows. The
  // suite's seeded "pending message" draft hides any placeholder, so each test
  // takes the composer through the states the user would: text typed, sent (the
  // composer clears itself on an accepted dispatch), and, where the test needs
  // it, emptied again.
  describe("prompt suggestion while a send is unacknowledged", () => {
    const SUGGESTION = "run the tests";
    const NEXT_SUGGESTION = "check the logs";
    const EDIT_PLACEHOLDER = "Edit message";
    const EMPTY_DRAFT: JsonContent = {
      type: "doc",
      content: [{ type: "paragraph" }],
    };

    // Every composer editor on screen: the tile's composer, plus the inline
    // editor while a sent message is being edited. `getAll*` throws when there
    // is none, so an absence assertion below cannot pass on an empty screen.
    function composerPlaceholders(): string[] {
      return screen
        .getAllByTestId("composer-editor")
        .map((editor) => editor.getAttribute("aria-placeholder") ?? "");
    }

    function emptyTheComposerDraft(): void {
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, EMPTY_DRAFT, null);
      });
    }

    function emitTurnState(
      activeTurn: ChatActiveTurn | null,
      suggestedPrompt: string | undefined,
    ): void {
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: runStatusForActiveTurn(activeTurn),
          activeTurn,
          suggestedPrompt,
        });
      });
    }

    function emitHostSuggestion(suggestedPrompt: string | undefined): void {
      emitTurnState(null, suggestedPrompt);
    }

    function acceptFirstSentMessage(): string {
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: frame.messageId,
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: PENDING_DRAFT_CONTENT,
              browserAnnotations: [],
            },
            timestamp: 3,
            sessionAnchor: null,
          },
        });
      });
      return frame.messageId;
    }

    function ackFirstSentAction(
      action: "send" | "editUserMessage",
      status: "accepted" | "rejected",
    ): void {
      const frame = chatHarness.sent[0];
      if (frame.kind !== action) throw new Error(`expected ${action} frame`);
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: frame.clientActionId,
          action,
          status,
          reason: status === "rejected" ? "The host refused the send." : null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });
    }

    // Sends the seeded draft. The composer empties itself on the dispatch, so
    // nothing but the suggestion gate is left to decide the placeholder.
    function sendTheSeededDraft(): void {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
      expect(screen.getByTestId("composer-editor").textContent).toBe("");
    }

    async function renderWithHostSuggestion(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      emitHostSuggestion(SUGGESTION);
    }

    it("offers the host's suggestion as the placeholder once the composer is empty", async () => {
      await renderWithHostSuggestion();
      // The seeded draft hides it...
      expect(composerPlaceholders()).not.toContain(SUGGESTION);

      emptyTheComposerDraft();

      expect(composerPlaceholders()).toContain(SUGGESTION);
    });

    it("withholds the suggestion once a send is dispatched and until the host acks it", async () => {
      await renderWithHostSuggestion();

      sendTheSeededDraft();

      expect(composerPlaceholders()).not.toContain(SUGGESTION);
    });

    it("offers the suggestion again when the host rejects the send without clearing it", async () => {
      await renderWithHostSuggestion();
      sendTheSeededDraft();
      expect(composerPlaceholders()).not.toContain(SUGGESTION);

      ackFirstSentAction("send", "rejected");
      // A refused send hands the prompt back to the composer; the user emptying
      // it again is what lets the placeholder show.
      emptyTheComposerDraft();

      await waitFor(() => {
        expect(composerPlaceholders()).toContain(SUGGESTION);
      });
    });

    it("leaves no suggestion when the host clears it ahead of accepting the send", async () => {
      await renderWithHostSuggestion();
      sendTheSeededDraft();
      expect(composerPlaceholders()).not.toContain(SUGGESTION);

      // The host's order: the clearing frame, then the accept and its ack, then
      // the turn it starts.
      emitHostSuggestion(undefined);
      expect(composerPlaceholders()).not.toContain(SUGGESTION);
      const messageId = acceptFirstSentMessage();
      ackFirstSentAction("send", "accepted");
      emitTurnState(
        { ...runningActiveTurn(), userMessageId: messageId },
        undefined,
      );

      // The ack has lifted the gate, so the held value is the host's own again,
      // and it is cleared: it must not revert to the suggestion the send retired.
      expect(composerPlaceholders()).not.toContain(SUGGESTION);
      // ...and the gate really is open, so that absence is the store's, not the
      // pending action's: the suggestion the host publishes when the turn ends
      // is offered.
      emitHostSuggestion(NEXT_SUGGESTION);
      expect(composerPlaceholders()).toContain(NEXT_SUGGESTION);
      expect(composerPlaceholders()).not.toContain(SUGGESTION);
    });

    it("withholds the suggestion while an edit-and-resend is unacknowledged, then offers it again on a rejection", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await renderWithHostSuggestion();
      emptyTheComposerDraft();
      expect(composerPlaceholders()).toContain(SUGGESTION);

      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      pasteInlineEditText(" updated");
      fireEvent.click(getButtonByAriaLabel("Send edit"));

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "editUserMessage",
      ]);
      expect(composerPlaceholders()).toContain(EDIT_PLACEHOLDER);
      expect(composerPlaceholders()).not.toContain(SUGGESTION);

      ackFirstSentAction("editUserMessage", "rejected");

      await waitFor(() => {
        expect(composerPlaceholders()).toContain(SUGGESTION);
      });
    });

    // → accepts the offered suggestion through the real editor. The fill
    // re-reads the LIVE document, because the draft can change before the offer
    // re-renders; when it declines, the key must keep moving the caret.
    describe("accepting it with ArrowRight", () => {
      const TYPED_TEXT = "a draft typed a moment ago";

      function pasteIntoTheComposer(text: string): void {
        fireEvent.paste(screen.getByTestId("composer-editor"), {
          clipboardData: {
            files: [],
            items: [],
            types: ["text/plain"],
            getData: (type: string) => (type === "text/plain" ? text : ""),
          },
        });
      }

      it("fills the empty composer with the suggestion and takes the key", async () => {
        await renderWithHostSuggestion();
        emptyTheComposerDraft();
        expect(composerPlaceholders()).toContain(SUGGESTION);

        const editor = screen.getByTestId("composer-editor");
        const event = createEvent.keyDown(editor, {
          key: "ArrowRight",
          code: "ArrowRight",
        });
        fireEvent(editor, event);

        expect(editor.textContent).toBe(SUGGESTION);
        expect(event.defaultPrevented).toBe(true);
      });

      it("neither fills nor takes the key when the draft changed before the offer re-rendered", async () => {
        await renderWithHostSuggestion();
        emptyTheComposerDraft();
        expect(composerPlaceholders()).toContain(SUGGESTION);

        const editor = screen.getByTestId("composer-editor");
        const event = createEvent.keyDown(editor, {
          key: "ArrowRight",
          code: "ArrowRight",
        });
        // One act scope: React commits nothing until it exits, so the paste
        // reaches the live editor while the tile still holds the offer, and
        // the key is handled against that stale offer.
        act(() => {
          pasteIntoTheComposer(TYPED_TEXT);
          expect(editor.textContent).toBe(TYPED_TEXT);
          expect(composerPlaceholders()).toContain(SUGGESTION);
          fireEvent(editor, event);
        });

        expect(event.defaultPrevented).toBe(false);
        expect(editor.textContent).toBe(TYPED_TEXT);
        expect(composerPlaceholders()).not.toContain(SUGGESTION);
      });
    });
  });

  it("shows the store's OpenCode line hold beside the composer, and drops it when the store clears it", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();

    act(() => {
      handle.store.setState({
        opencodeLineHeld: { line: 1, reason: "model_unavailable" },
      });
    });
    expect(
      screen.getByTestId("chat-composer-opencode-line-held").textContent,
    ).toBe(
      "Stays on OpenCode 1.x because OpenCode 2.x can't run this message.",
    );

    act(() => {
      handle.store.setState({ opencodeLineHeld: undefined });
    });
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();
  });

  describe("the accumulated-changes panel while a turn streams", () => {
    const HOST_FILE_COUNT = 200;
    const LIVE_FILE = "src/live-only-file.ts";

    function hostChange(index: number): ChatAccumulatedFileChange {
      return {
        filePath: `src/host/file-${String(index).padStart(3, "0")}.ts`,
        operation: "edit",
        diffSource: "snapshot",
        beforeContent: "const a = 1;\n",
        afterContent: "const a = 2;\nconst b = 3;\n",
        reason: "snapshot",
        undoable: true,
        artifact: null,
      };
    }

    async function openPanelOverStreamingTurn(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          accumulatedFileChanges: Array.from(
            { length: HOST_FILE_COUNT },
            (_, index) => hostChange(index),
          ),
          activeTurn: runningActiveTurn(),
        });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("accumulated-changes-summary"),
        ).not.toBeNull();
      });
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          screen.getByText("file-199.ts", { exact: false }),
        ).not.toBeNull();
      });
    }

    it("does not re-render any row when a reasoning delta streams in", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      await advanceLegendListTime(500);
      trustedMarkupSpy.calls = 0;
      // Idle time alone repaints nothing, so a count after the delta is the delta's.
      await advanceLegendListTime(500);
      expect(trustedMarkupSpy.calls).toBe(0);

      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Picking the cheaper path.",
      });
      // The delta rides the flush coordinator, so it is on screen only once the
      // coordinator has applied it.
      await waitFor(() => {
        expect(
          screen.getByText("Picking the cheaper path.", { exact: false }),
        ).not.toBeNull();
      });
      await advanceLegendListTime(500);

      expect(trustedMarkupSpy.calls).toBe(0);
    });

    it("re-renders no panel row on a reasoning delta while the turn has its own file row", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-live",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      const panel = () => screen.getByTestId("accumulated-changes-panel");
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        trustedMarkupSpy.calls = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(trustedMarkupSpy.calls).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return trustedMarkupSpy.calls;
      };

      // The live file also has a card in the transcript, which re-renders with
      // its message on every delta and draws the same icon. Fold the panel away
      // to measure that alone, then the panel open must add nothing to it.
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).toBeNull();
      });
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });

    it("lists a file only the active turn wrote, and moves its counts on a later edit", async () => {
      await openPanelOverStreamingTurn();
      const rowText = (): string | null => {
        const undo = within(
          screen.getByTestId("accumulated-changes-panel"),
        ).queryByLabelText(`Undo changes to ${LIVE_FILE}`);
        return undo?.closest(".group")?.textContent ?? null;
      };

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-1",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+3\u22121$/);
      });

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-2",
        timestamp: 5,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "b".repeat(64),
        afterHash: "c".repeat(64),
        additions: 2,
        deletions: 0,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+5\u22121$/);
      });
    });
  });

  describe("the pinned todo list while a turn streams", () => {
    it("re-renders no todo row on a reasoning delta", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          activeTurn: runningActiveTurn(),
        });
      });
      deliverBlockEvent({
        type: "todo.updated",
        blockId: "todo-live",
        timestamp: 4,
        items: [
          { id: "todo-a", text: "Draft the plan", status: "pending" },
          { id: "todo-b", text: "Ship the fix", status: "pending" },
        ],
      });
      const panel = () => screen.getByTestId("pinned-todo-panel");
      await waitFor(() => {
        expect(panel()).not.toBeNull();
      });
      const toggle = () => within(panel()).getByRole("button");
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        pendingTodoIconSpy.renders = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(pendingTodoIconSpy.renders).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return pendingTodoIconSpy.renders;
      };

      // The same checklist may also be drawn in the transcript, and that card
      // re-renders with its message on every delta. Measure it alone with the
      // dock's list folded; opening the list must then add nothing to it.
      expect(screen.queryByTestId("pinned-todo-list")).toBeNull();
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(toggle());
      await waitFor(() => {
        expect(
          screen.getByText("Ship the fix", { selector: "span" }),
        ).not.toBeNull();
        expect(screen.getByTestId("pinned-todo-list")).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });
  });

  // The composer render-count proof lives in `chat-tile-composer-rerender.test.tsx`
  // (it instruments composer renders directly). Behaviour coverage for the
  // stop/running transitions is exercised by the other tests above.
});

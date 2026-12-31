import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ArtifactVersionObservationEntry,
  ArtifactVersionsListResponse,
  ArtifactVersionsRestoreResponse,
} from "@traycer/protocol/host/epic/artifact-versions";
import type {
  CollaboratorEntry,
  PermissionRole,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  clampArtifactVersionHistoryPanelWidthPx,
  DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
  useArtifactVersionHistoryPanelStore,
} from "@/stores/epics/artifact-version-history-panel-store";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

interface HostQueryArgs {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly cacheKeyIdentity: readonly unknown[] | undefined;
  readonly options: { readonly enabled: boolean };
}

interface MutationOptions {
  readonly onSuccess?: (response: ArtifactVersionsRestoreResponse) => void;
  readonly onError?: () => void;
}

interface MutationConfig {
  readonly method: string;
  readonly invalidateMethods: ReadonlyArray<string>;
  readonly onSuccess?: (
    response: ArtifactVersionsListResponse | ArtifactVersionsRestoreResponse,
    variables: Readonly<Record<string, unknown>>,
    hostId: string,
  ) => void;
}

interface OpenedChatNode {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
}

const state = vi.hoisted(() => ({
  supportedMethods: new Set<string>(),
  supportError: false,
  supportCalls: [] as string[],
  queryCalls: [] as HostQueryArgs[],
  mutationCalls: [] as Array<{
    readonly method: string;
    readonly variables: Readonly<Record<string, unknown>>;
  }>,
  mutationInvalidationsByMethod: new Map<string, ReadonlyArray<string>>(),
  queryInvalidationCalls: [] as Array<Readonly<Record<string, unknown>>>,
  nodeRefCalls: [] as Array<{
    readonly chatId: string;
    readonly hostId: string;
  }>,
  openedChats: [] as Array<{
    readonly tabId: string;
    readonly node: OpenedChatNode;
    readonly gesture: string;
  }>,
  historyEntries: [] as ArtifactVersionObservationEntry[],
  historyNextCursor: null as string | null,
  historyIsError: false,
  historyDataUpdatedAt: 1,
  hostLabels: new Map<string, string | null>(),
  collaborators: [] as CollaboratorEntry[],
  historyRefetchCalls: 0,
  olderEntries: [] as ArtifactVersionObservationEntry[],
  blobByObservationId: new Map<
    string,
    { readonly contentHash: string; readonly markdown: string }
  >(),
  blobErrorObservationIds: new Set<string>(),
  blobRefetchCalls: [] as string[],
  restorePreflight: {
    kind: "preflight",
    imagesMissing: [] as string[],
    threadCount: 0,
    currentHash: "b".repeat(64),
  } satisfies ArtifactVersionsRestoreResponse,
  preflightError: false,
  restoreExecute: null as
    | ArtifactVersionsRestoreResponse
    | Promise<ArtifactVersionsRestoreResponse>
    | null,
  permissionRole: "owner" as PermissionRole | null,
  /** The host the tab is on. */
  hostId: "host-a",
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => state.hostId,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => {
    const label = state.hostLabels.get(hostId);
    return label === undefined ? null : { hostId, label };
  },
}));

// The layout signal, faked per test. Real module spread back in so everything
// else it exports keeps working. Mirrors the mocking approach used in
// composer-shell.test.tsx.
const viewportMock = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: (): boolean => viewportMock.phone,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => state.permissionRole,
  epicNodeRefForNodeId: (_state: object, chatId: string, hostId: string) => {
    state.nodeRefCalls.push({ chatId, hostId });
    return {
      id: chatId,
      instanceId: `instance-${chatId}`,
      type: "chat",
      name: "Originating chat",
      hostId,
    } satisfies OpenedChatNode;
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    // The one navigation entry point since the tile-open refactor: the
    // provenance link expresses "preview into this tab" as an intent.
    openTile: (intent: {
      readonly node: OpenedChatNode;
      readonly target: { readonly tabId: string } | { readonly epicId: string };
      readonly gesture: string;
    }) => {
      if (!("tabId" in intent.target)) throw new Error("expected a tab target");
      state.openedChats.push({
        tabId: intent.target.tabId,
        node: intent.node,
        gesture: intent.gesture,
      });
    },
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (_hostId: string, method: string) => {
    if (state.supportError) throw new Error("negotiation failed");
    state.supportCalls.push(method);
    return state.supportedMethods.has(method);
  },
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: HostQueryArgs) => {
    state.queryCalls.push(args);
    if (args.method === "epic.artifactVersions.list") {
      return {
        data: state.historyIsError
          ? undefined
          : {
              entries: state.historyEntries,
              nextCursor: state.historyNextCursor,
            },
        isLoading: false,
        isError: state.historyIsError,
        dataUpdatedAt: state.historyDataUpdatedAt,
        refetch: () => {
          state.historyRefetchCalls += 1;
        },
      };
    }
    if (args.method === "epic.listCollaborators") {
      return {
        data: {
          collaborators: state.collaborators,
          collaboratorsAvailable: true,
        },
        error: null,
      };
    }
    const observationId = args.params.observationId;
    const blobFailed =
      typeof observationId === "string" &&
      state.blobErrorObservationIds.has(observationId);
    return {
      data:
        typeof observationId === "string" && !blobFailed
          ? state.blobByObservationId.get(observationId)
          : undefined,
      isLoading: false,
      isError: blobFailed,
      refetch: () => {
        if (typeof observationId === "string") {
          state.blobRefetchCalls.push(observationId);
        }
      },
    };
  },
}));

vi.mock("@/hooks/host/use-host-scoped-mutation", () => ({
  useHostScopedMutationForClient: (_client: null, config: MutationConfig) => {
    state.mutationInvalidationsByMethod.set(
      config.method,
      config.invalidateMethods,
    );
    return {
      isPending: false,
      variables: { artifactId: "" },
      mutate: (
        variables: Readonly<Record<string, unknown>>,
        options: MutationOptions | undefined,
      ) => {
        state.mutationCalls.push({ method: config.method, variables });
        const hostId = state.hostId;
        if (config.method === "epic.artifactVersions.list") {
          config.onSuccess?.(
            { entries: state.olderEntries, nextCursor: null },
            variables,
            hostId,
          );
          return;
        }
        if (
          config.method === "epic.artifactVersions.restore" &&
          variables.mode === "preflight"
        ) {
          if (state.preflightError) {
            options?.onError?.();
            return;
          }
          config.onSuccess?.(state.restorePreflight, variables, hostId);
          options?.onSuccess?.(state.restorePreflight);
          return;
        }
        const reply = state.restoreExecute;
        if (
          config.method === "epic.artifactVersions.restore" &&
          variables.mode === "execute" &&
          reply !== null
        ) {
          const finish = (response: ArtifactVersionsRestoreResponse) => {
            config.onSuccess?.(response, variables, hostId);
            options?.onSuccess?.(response);
          };
          if (reply instanceof Promise) void reply.then(finish);
          else finish(reply);
        }
      },
    };
  },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({
    invalidateQueries: (args: Readonly<Record<string, unknown>>) => {
      state.queryInvalidationCalls.push(args);
    },
  }),
}));

vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentFrame: (props: { readonly children: ReactNode }) => props.children,
  DiffContentPrimitive: (props: { readonly patch: string }) => (
    <pre data-testid="diff-content">{props.patch}</pre>
  ),
}));

import { ArtifactVersionHistoryEntryPoint } from "../artifact-version-history";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const HISTORY_METHODS = [
  "epic.artifactVersions.list",
  "epic.artifactVersions.getBlob",
  "epic.artifactVersions.restore",
] as const;

function observation(
  observationId: string,
  chatTitle: string | null,
): ArtifactVersionObservationEntry {
  return {
    observationId,
    contentHash: HASH_A,
    serializerVersion: 1,
    parentContentHash: null,
    provenance: {
      kind: "agent",
      chatId: `chat-${observationId}`,
      turnId: "7",
      harnessId: "claude",
      chatTitle,
    },
    captureStreamId: "stream-a",
    localSeq: 1,
    capturedAt: 1_700_000_000_000,
    available: true,
    degraded: false,
  };
}

function userSessionObservation(
  observationId: string,
  userId: string,
  hostId: string | undefined,
): ArtifactVersionObservationEntry {
  return {
    ...observation(observationId, null),
    provenance: {
      kind: "user_session",
      userId,
      ...(hostId === undefined ? {} : { hostId }),
    },
  };
}

let epicHandle: OpenEpicStoreHandle;

function historyTree(
  handle: OpenEpicStoreHandle | null,
  handoff: boolean,
): ReactNode {
  return (
    <StrictMode>
      <EpicSessionPresentationContext.Provider
        value={
          handoff
            ? {
                kind: "establishing",
                targetHostId: null,
                originalHostId: null,
                retry: () => {},
                openOnOriginalHost: () => {},
              }
            : null
        }
      >
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value="tab-a">
            <ArtifactVersionHistoryEntryPoint artifactId="artifact-a" />
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </EpicSessionPresentationContext.Provider>
    </StrictMode>
  );
}

function renderHistory(): RenderResult {
  return render(historyTree(epicHandle, false));
}

function openHistory(): RenderResult {
  const result = renderHistory();
  fireEvent.click(screen.getByTestId("artifact-version-history-entry"));
  expect(screen.queryByTestId("artifact-version-history-entry")).toBeNull();
  expect(screen.getByTestId("artifact-version-history-panel")).toBeTruthy();
  return result;
}

function closeHistory(): void {
  fireEvent.click(screen.getByTestId("artifact-version-history-close"));
  expect(screen.queryByTestId("artifact-version-history-panel")).toBeNull();
  expect(screen.getByTestId("artifact-version-history-entry")).toBeTruthy();
}

describe("<ArtifactVersionHistoryEntryPoint />", () => {
  beforeEach(() => {
    useArtifactVersionHistoryPanelStore.setState({
      panelWidthPx: DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    });
    // This suite never writes through the command queue - it drives the
    // history panel's RPCs, which are mocked above - hence `writeCommand: null`.
    epicHandle = openStoreForTest({
      epicId: "epic-a",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    state.supportedMethods = new Set(HISTORY_METHODS);
    state.supportError = false;
    state.supportCalls = [];
    state.queryCalls = [];
    state.mutationCalls = [];
    state.mutationInvalidationsByMethod.clear();
    state.queryInvalidationCalls = [];
    state.nodeRefCalls = [];
    state.openedChats = [];
    state.historyEntries = [];
    state.historyNextCursor = null;
    state.historyIsError = false;
    state.historyDataUpdatedAt = 1;
    state.hostLabels.clear();
    state.collaborators = [];
    state.historyRefetchCalls = 0;
    state.olderEntries = [];
    state.blobByObservationId.clear();
    state.blobErrorObservationIds.clear();
    state.blobRefetchCalls = [];
    state.restorePreflight = {
      kind: "preflight",
      imagesMissing: [],
      threadCount: 0,
      currentHash: HASH_B,
    };
    state.preflightError = false;
    state.restoreExecute = null;
    state.permissionRole = "owner";
    state.hostId = "host-a";
  });

  afterEach(() => {
    viewportMock.phone = false;
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    epicHandle.dispose();
    vi.restoreAllMocks();
  });

  it("closes without throwing when the Epic session tears down", () => {
    state.historyEntries = [observation("observation-a", "Originating chat")];
    const result = openHistory();

    expect(() => result.rerender(historyTree(null, false))).not.toThrow();

    expect(screen.queryByTestId("artifact-version-history-panel")).toBeNull();
    expect(screen.queryByTestId("artifact-version-history-entry")).toBeNull();
    expect(screen.queryByText("Version history unavailable")).toBeNull();
  });

  it("unmounts the panel and restores the entry button when closed", () => {
    state.historyEntries = [observation("observation-a", "Originating chat")];
    openHistory();
    closeHistory();
  });

  it.each([false, true])(
    "keeps close usable during a handoff (phone: %s)",
    (phone) => {
      viewportMock.phone = phone;
      state.historyEntries = [observation("observation-a", "Originating chat")];
      state.historyNextCursor = "older";
      const result = openHistory();
      if (!phone)
        fireEvent.click(
          screen.getByTestId("artifact-version-history-maximize"),
        );
      state.queryCalls = [];
      result.rerender(historyTree(epicHandle, true));
      const panel = screen.getByTestId("artifact-version-history-panel");
      expect(panel.hasAttribute("inert")).toBe(false);
      expect(state.queryCalls.length).toBeGreaterThan(0);
      expect(state.queryCalls.every((query) => !query.options.enabled)).toBe(
        true,
      );
      expect(
        screen
          .getByRole("button", { name: "Load older versions" })
          .hasAttribute("disabled"),
      ).toBe(true);
      if (phone) {
        fireEvent.click(
          screen.getByTestId("artifact-version-observation-observation-a"),
        );
        fireEvent.click(screen.getByTestId("artifact-version-history-back"));
      }
      fireEvent.click(screen.getByTestId("artifact-version-history-close"));
      expect(screen.queryByTestId("artifact-version-history-panel")).toBeNull();
      viewportMock.phone = false;
    },
  );

  it("keeps artifact history scoped to the live artifact", () => {
    openHistory();

    expect(screen.queryByTestId("artifact-history-tab-deleted")).toBeNull();
    expect(
      state.queryCalls.some(
        (query) => query.method === "epic.deletedArtifacts.list",
      ),
    ).toBe(false);
  });

  /** Opens history on version A alone and asks to restore what it shows. */
  function askToRestoreOnlyVersion(): {
    readonly result: RenderResult;
    readonly older: ArtifactVersionObservationEntry;
    readonly newer: ArtifactVersionObservationEntry;
  } {
    const older = observation("observation-a", "Version A");
    const newer = {
      ...observation("observation-b", "Version B"),
      contentHash: HASH_B,
      localSeq: 2,
      capturedAt: older.capturedAt + 60_000,
    };
    state.historyEntries = [older];
    state.blobByObservationId.set("observation-a", {
      contentHash: HASH_A,
      markdown: "body A",
    });
    state.blobByObservationId.set("observation-b", {
      contentHash: HASH_B,
      markdown: "body B",
    });
    const result = openHistory();
    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    return { result, older, newer };
  }

  it("keeps showing and restoring the default version when a newer one is listed above it", () => {
    const { result, older, newer } = askToRestoreOnlyVersion();

    state.historyEntries = [newer, older];
    state.historyDataUpdatedAt = 2;
    result.rerender(historyTree(epicHandle, false));

    const shown = screen.getByTestId("diff-content").textContent;
    expect(shown).toContain("body A");
    expect(shown).not.toContain("body B");
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );
    expect(state.mutationCalls.at(-1)?.variables).toMatchObject({
      mode: "execute",
      targetObservationId: "observation-a",
    });
  });

  it("closes the confirmation, restoring nothing, when the version asked about can no longer be shown", () => {
    const { result, newer } = askToRestoreOnlyVersion();

    state.historyEntries = [newer];
    state.historyDataUpdatedAt = 2;
    result.rerender(historyTree(epicHandle, false));

    expect(
      screen.queryByRole("button", { name: "Restore as new version" }),
    ).toBeNull();
    expect(
      screen.getByText("This version is no longer in history."),
    ).toBeTruthy();
    expect(
      state.mutationCalls.filter((call) => call.variables.mode === "execute"),
    ).toEqual([]);
  });

  it("loads older versions and drops accumulated pages after a first-page refetch", () => {
    state.historyEntries = [observation("observation-new", "Newest")];
    state.historyNextCursor = "older-cursor";
    state.olderEntries = [observation("observation-old", "Older")];
    const result = openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Load older versions" }),
    );

    expect(screen.getByText("Newest")).toBeTruthy();
    expect(screen.getByText("Older")).toBeTruthy();
    expect(state.mutationCalls).toContainEqual({
      method: "epic.artifactVersions.list",
      variables: {
        epicId: "epic-a",
        artifactId: "artifact-a",
        cursor: "older-cursor",
        limit: 200,
      },
    });

    state.historyEntries = [observation("observation-refetched", "Refetched")];
    state.historyNextCursor = null;
    state.historyDataUpdatedAt = 2;
    result.rerender(historyTree(epicHandle, false));

    expect(screen.getByText("Refetched")).toBeTruthy();
    expect(screen.queryByText("Older")).toBeNull();
  });

  it.each([
    {
      server: "a computer",
      hostId: "host-a",
      unavailable: 1,
      copy: "1 older version is unavailable from this computer.",
    },
    {
      server: "a computer",
      hostId: "host-a",
      unavailable: 3,
      copy: "3 older versions are unavailable from this computer.",
    },
    {
      server: "Traycer cloud",
      hostId: POOL_HOST_ID,
      unavailable: 1,
      copy: null,
    },
    {
      server: "Traycer cloud",
      hostId: POOL_HOST_ID,
      unavailable: 3,
      copy: null,
    },
  ])(
    "counts $unavailable unavailable versions on $server only where it names a computer",
    ({ hostId, unavailable, copy }) => {
      state.hostId = hostId;
      state.historyEntries = [
        observation("observation-kept", "Kept"),
        ...Array.from({ length: unavailable }, (_, at) => ({
          ...observation(`observation-gone-${at}`, `Gone ${at}`),
          available: false,
        })),
      ];

      openHistory();

      expect(
        screen.getByTestId("artifact-version-observation-observation-kept"),
      ).toBeTruthy();
      expect(
        screen.queryByText(/older versions? (is|are) unavailable/)
          ?.textContent ?? null,
      ).toBe(copy);
    },
  );

  it.each([
    { server: "a computer", hostId: "host-a" },
    { server: "Traycer cloud", hostId: POOL_HOST_ID },
  ])(
    "keeps the history panel on $server when no listed version is available",
    ({ hostId }) => {
      state.hostId = hostId;
      state.historyEntries = [
        { ...observation("observation-gone", "Gone"), available: false },
      ];

      openHistory();

      expect(screen.getByTestId("artifact-version-history-panel")).toBeTruthy();
      expect(screen.getByTestId("artifact-version-history-close")).toBeTruthy();
      expect(
        screen.queryByTestId("artifact-version-observation-observation-gone"),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Restore this version" }),
      ).toBeNull();
    },
  );

  it("shows a retry control when history loading fails", () => {
    state.historyIsError = true;
    openHistory();

    expect(screen.getByText("Couldn't load version history.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(state.historyRefetchCalls).toBe(1);
  });

  it("maximizes the panel and hides the resize handle", () => {
    state.historyEntries = [observation("observation-a", "Originating chat")];
    openHistory();

    expect(
      screen.getByTestId("artifact-version-history-resize-handle"),
    ).toBeTruthy();
    const maximize = screen.getByTestId("artifact-version-history-maximize");
    expect(maximize.getAttribute("aria-label")).toBe("Maximize panel");

    fireEvent.click(maximize);

    expect(maximize.getAttribute("aria-label")).toBe("Restore panel size");
    expect(
      screen.queryByTestId("artifact-version-history-resize-handle"),
    ).toBeNull();

    fireEvent.click(maximize);

    expect(maximize.getAttribute("aria-label")).toBe("Maximize panel");
    expect(
      screen.getByTestId("artifact-version-history-resize-handle"),
    ).toBeTruthy();
  });

  it("contains unexpected history faults at the artifact header", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    state.supportError = true;

    renderHistory();

    expect(
      screen.getByText("Version history unavailable").getAttribute("role"),
    ).toBe("status");
    expect(consoleError).toHaveBeenCalled();
  });

  it("stays hidden unless both negotiated history read methods are supported", () => {
    state.supportedMethods.delete("epic.artifactVersions.getBlob");

    renderHistory();

    expect(state.supportCalls).toEqual(
      expect.arrayContaining([
        "epic.artifactVersions.list",
        "epic.artifactVersions.getBlob",
      ]),
    );
    expect(screen.queryByTestId("artifact-version-history-entry")).toBeNull();
  });

  it("keeps read-only history available without the restore RPC", () => {
    state.supportedMethods.delete("epic.artifactVersions.restore");
    state.historyEntries = [observation("observation-a", "Read-only history")];

    openHistory();

    expect(state.supportCalls).toEqual(
      expect.arrayContaining([...HISTORY_METHODS]),
    );
    expect(screen.getByText("Read-only history")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("preserves capture order while using observation identity for duplicate content", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    state.historyEntries = [
      observation("observation-new", "Newest snapshot"),
      observation("observation-old", "Older snapshot"),
    ];
    state.blobByObservationId.set("observation-new", {
      contentHash: HASH_A,
      markdown: "new body",
    });
    state.blobByObservationId.set("observation-old", {
      contentHash: HASH_A,
      markdown: "old body",
    });

    openHistory();

    const newest = screen.getByText("Newest snapshot");
    const older = screen.getByText("Older snapshot");
    expect(
      newest.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      consoleError.mock.calls.some((call) =>
        call.some((value) => String(value).includes("same key")),
      ),
    ).toBe(false);

    state.queryCalls = [];
    fireEvent.click(
      screen.getByTestId("artifact-version-observation-observation-old"),
    );

    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.options.enabled &&
          call.params.observationId === "observation-old" &&
          call.cacheKeyIdentity?.[0] === HASH_A,
      ),
    ).toBe(true);
  });

  it("links titled agent provenance without showing its turn id", () => {
    state.historyEntries = [
      observation("observation-linked", "Auth hardening"),
    ];

    openHistory();

    const capturedAt = 1_700_000_000_000;
    const capturedTimestamp = new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(capturedAt);
    const chatLink = screen.getByRole("button", {
      name: `Auth hardening, ${capturedTimestamp}`,
    });
    expect(chatLink.getAttribute("aria-label")).toBe(
      `Auth hardening, ${capturedTimestamp}`,
    );
    expect(chatLink.parentElement?.textContent).toBe("Agent · Auth hardening");

    fireEvent.click(chatLink);

    expect(state.nodeRefCalls).toEqual([
      { chatId: "chat-observation-linked", hostId: "host-a" },
    ]);
    expect(state.openedChats).toEqual([
      {
        tabId: "tab-a",
        // `single` is what the resolver reads as a PREVIEW open.
        gesture: "single",
        node: {
          id: "chat-observation-linked",
          instanceId: "instance-chat-observation-linked",
          type: "chat",
          name: "Originating chat",
          hostId: "host-a",
        },
      },
    ]);
  });

  it("uses Untitled agent for an agent observation with no chat title", () => {
    state.historyEntries = [observation("observation-gone", null)];

    openHistory();

    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === "P" &&
          element.textContent === "Agent · Untitled agent",
      ),
    ).toBeTruthy();
  });

  it("uses Untitled agent for multiple-agent references with no title", () => {
    state.historyEntries = [
      {
        ...observation("observation-multiple-agents", null),
        provenance: {
          kind: "multiple_agents",
          agents: [
            {
              chatId: "chat-planning",
              turnId: "turn-planning",
              harnessId: "claude",
              chatTitle: "Planning",
            },
            {
              chatId: "chat-untitled",
              turnId: "turn-untitled",
              harnessId: "claude",
              chatTitle: null,
            },
          ],
        },
      },
    ];

    openHistory();

    expect(
      screen.getByText("Planning, Untitled agent", { selector: "p" }),
    ).toBeTruthy();
  });

  it("uses generic detail for a restore with an operation reference", () => {
    state.historyEntries = [
      {
        ...observation("observation-restored", null),
        provenance: {
          kind: "restore",
          restoredFromObservationId: "restore-operation-reference",
          targetHash: HASH_A,
        },
      },
    ];

    openHistory();

    expect(
      screen.getByText("Restored from an earlier version.", { selector: "p" }),
    ).toBeTruthy();
  });

  it("uses generic detail for a revive with an operation reference", () => {
    state.historyEntries = [
      {
        ...observation("observation-revived", null),
        provenance: {
          kind: "revive",
          deletionEventId: "deletion-event-reference",
          targetHash: HASH_A,
        },
      },
    ];

    openHistory();

    expect(
      screen.getByText("Restored after deletion.", { selector: "p" }),
    ).toBeTruthy();
  });

  it("shows Deleted when delete actor is absent despite an operation reference", () => {
    state.historyEntries = [
      {
        ...observation("observation-deleted-unknown-actor", null),
        provenance: {
          kind: "delete",
          deleteOpId: "delete-operation-reference",
          actorKind: null,
        },
      },
    ];

    openHistory();

    expect(screen.getByText("Deleted", { selector: "p" })).toBeTruthy();
  });

  it.each([
    { actorKind: "user_session", detail: "Deleted by a person" },
    { actorKind: "agent", detail: "Deleted by an agent" },
    { actorKind: "multiple_agents", detail: "Deleted by agents" },
    { actorKind: "external", detail: "Deleted" },
    { actorKind: "system", detail: "Deleted" },
    { actorKind: "remote_merge", detail: "Deleted" },
    { actorKind: "restore", detail: "Deleted" },
    { actorKind: "revive", detail: "Deleted" },
    { actorKind: "delete", detail: "Deleted" },
    { actorKind: "clobber", detail: "Deleted" },
  ] as const)(
    "labels delete actor kind $actorKind as $detail",
    ({ actorKind, detail }) => {
      state.historyEntries = [
        {
          ...observation("observation-delete-actor", null),
          provenance: {
            kind: "delete",
            deleteOpId: "delete-operation-reference",
            actorKind,
          },
        },
      ];

      openHistory();

      expect(screen.getByText(detail, { selector: "p" })).toBeTruthy();
    },
  );

  it("does not render system actor hints or triggers as detail text", () => {
    state.historyEntries = [
      {
        ...observation("observation-system-hint", null),
        provenance: {
          kind: "system",
          trigger: "private-system-trigger",
          originalActorHint: "private-system-hint",
        },
      },
      {
        ...observation("observation-system-trigger", null),
        provenance: {
          kind: "system",
          trigger: "private-system-trigger-only",
          originalActorHint: null,
        },
      },
    ];

    openHistory();

    const history = screen.getByTestId("artifact-version-history-list");
    expect(history.querySelectorAll("p")).toHaveLength(1);
    expect(history.textContent).not.toContain("private-system-hint");
    expect(history.textContent).not.toContain("private-system-trigger");
  });

  it("does not render the clobber source as detail text", () => {
    state.historyEntries = [
      {
        ...observation("observation-clobber", null),
        provenance: {
          kind: "clobber",
          source: "private-clobber-source",
        },
      },
    ];

    openHistory();

    const history = screen.getByTestId("artifact-version-history-list");
    expect(history.querySelectorAll("p")).toHaveLength(1);
    expect(history.textContent).not.toContain("private-clobber-source");
  });

  it("keeps accessible names tied to provenance and capture time across page changes", () => {
    const capturedAt = 1_700_000_000_000;
    const formatMinute = (value: number): string =>
      new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(value);
    const formatCapturedTimestamp = (value: number): string =>
      new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      }).format(value);
    const firstEntry = {
      ...observation("first-snapshot", "Same chat"),
      capturedAt,
      serializerVersion: 2,
      degraded: true,
    };
    const secondEntry = {
      ...observation("second-snapshot", "Same chat"),
      capturedAt: capturedAt + 1000,
    };
    const initialEntries = [firstEntry, secondEntry];
    state.historyEntries = initialEntries;
    state.historyNextCursor = "older-cursor";
    state.olderEntries = [
      {
        ...observation("older-snapshot", "Older chat"),
        capturedAt: capturedAt - 120_000,
      },
    ];
    const result = openHistory();

    const firstMinute = formatMinute(firstEntry.capturedAt);
    const secondMinute = formatMinute(secondEntry.capturedAt);
    const firstTimestamp = formatCapturedTimestamp(firstEntry.capturedAt);
    const secondTimestamp = formatCapturedTimestamp(secondEntry.capturedAt);
    expect(firstMinute).toBe(secondMinute);
    expect(firstTimestamp).not.toBe(secondTimestamp);

    const firstVersionName = [
      "Agent edit",
      firstMinute,
      "re-normalized by editor update",
      "Body only — images missing",
      firstTimestamp,
    ].join(", ");
    const secondVersionName = [
      "Agent edit",
      secondMinute,
      secondTimestamp,
    ].join(", ");
    expect(
      screen
        .getByTestId("artifact-version-observation-first-snapshot")
        .getAttribute("aria-label"),
    ).toBe(firstVersionName);
    expect(
      screen
        .getByTestId("artifact-version-observation-second-snapshot")
        .getAttribute("aria-label"),
    ).toBe(secondVersionName);

    const sameChatAccessibleNames = (): string[] =>
      screen
        .getAllByRole("button", { name: /^Same chat,/ })
        .map((button) => button.getAttribute("aria-label") ?? "");
    const firstChatName = `Same chat, ${firstTimestamp}`;
    const secondChatName = `Same chat, ${secondTimestamp}`;
    const initialChatNames = sameChatAccessibleNames();
    expect(initialChatNames).toEqual([firstChatName, secondChatName]);

    state.historyEntries = [
      {
        ...observation("new-arrival", "New chat"),
        capturedAt: capturedAt + 60_000,
      },
      ...initialEntries,
    ];
    result.rerender(historyTree(epicHandle, false));

    expect(
      screen
        .getByTestId("artifact-version-observation-first-snapshot")
        .getAttribute("aria-label"),
    ).toBe(firstVersionName);
    expect(
      screen
        .getByTestId("artifact-version-observation-second-snapshot")
        .getAttribute("aria-label"),
    ).toBe(secondVersionName);
    expect(sameChatAccessibleNames()).toEqual(initialChatNames);

    fireEvent.click(
      screen.getByRole("button", { name: "Load older versions" }),
    );
    expect(screen.getByText("Older chat")).toBeTruthy();
    expect(
      screen
        .getByTestId("artifact-version-observation-first-snapshot")
        .getAttribute("aria-label"),
    ).toBe(firstVersionName);
    expect(
      screen
        .getByTestId("artifact-version-observation-second-snapshot")
        .getAttribute("aria-label"),
    ).toBe(secondVersionName);
    expect(sameChatAccessibleNames()).toEqual(initialChatNames);
  });

  it("labels user edits without showing user or host ids", () => {
    state.hostLabels.set("named-host", "Studio Mac");
    state.historyEntries = [
      userSessionObservation(
        "named-user-edit",
        "private-user-value",
        "named-host",
      ),
      userSessionObservation(
        "unnamed-user-edit",
        "private-user-value",
        "unnamed-host",
      ),
      userSessionObservation(
        "hostless-user-edit",
        "private-user-value",
        undefined,
      ),
    ];

    openHistory();

    const historyText = screen.getByTestId(
      "artifact-version-history-list",
    ).textContent;
    expect(historyText).toContain("User edit · Studio Mac");
    expect(historyText).toContain("User edit · the host");
    expect(historyText).toContain("User edit");
    expect(historyText).not.toContain("private-user-value");
    expect(historyText).not.toContain("named-host");
    expect(historyText).not.toContain("unnamed-host");
  });

  describe("who made a version", () => {
    const OLIVE = { userId: "user-olive", userName: "Olive" };
    const PERCY = { userId: "user-percy", userName: "Percy" };

    function signIn(person: typeof OLIVE): void {
      useAuthStore
        .getState()
        .setSignedIn(
          { ...person, email: `${person.userId}@example.invalid` },
          { userId: person.userId, username: person.userName },
          [],
        );
    }

    function collaborator(person: typeof OLIVE): CollaboratorEntry {
      return {
        role: "editor",
        accessType: "direct",
        environmentId: null,
        grantedAt: 1,
        grantedBy: OLIVE.userId,
        user: {
          userId: person.userId,
          profile: {
            displayName: person.userName,
            avatarUrl: "",
            email: "",
            handle: "",
          },
        },
      };
    }

    function labels(): (string | undefined)[] {
      return screen
        .getAllByTestId(/^artifact-version-observation-/)
        .map((row) => row.getAttribute("aria-label")?.split(", ")[0]);
    }

    beforeEach(() => {
      state.historyEntries = [
        userSessionObservation("restored-by-olive", OLIVE.userId, "host-a"),
        userSessionObservation("typed-by-percy", PERCY.userId, "host-b"),
        observation("written-by-an-agent", "Chat"),
      ];
    });

    it.each([false, true])(
      "calls a change yours only for the person who made it (phone: %s)",
      (phone) => {
        viewportMock.phone = phone;
        state.collaborators = [collaborator(OLIVE), collaborator(PERCY)];

        signIn(PERCY);
        openHistory();
        expect(labels()).toEqual(["Olive's edit", "Your edit", "Agent edit"]);
        expect(screen.getByText("Olive's edit")).toBeTruthy();
        cleanup();

        signIn(OLIVE);
        openHistory();
        expect(labels()).toEqual(["Your edit", "Percy's edit", "Agent edit"]);
      },
    );

    it("says someone else when the name is not loaded, and asks no server for it", () => {
      signIn(PERCY);
      openHistory();

      expect(labels()).toEqual([
        "Someone else's edit",
        "Your edit",
        "Agent edit",
      ]);
      const nameReads = state.queryCalls.filter(
        (query) => query.method === "epic.listCollaborators",
      );
      expect(nameReads.some((query) => query.options.enabled)).toBe(false);
    });

    it("claims nobody's change as yours when it does not know who is looking", () => {
      openHistory();

      expect(labels()).toEqual(["User edit", "User edit", "Agent edit"]);
    });
  });

  it("keeps version history browsable but disables restore without a role", () => {
    // A stored viewer seat is retired and decodes to no role at all.
    state.permissionRole = null;
    state.historyEntries = [
      observation("observation-viewer", "Viewer snapshot"),
    ];

    openHistory();

    const restore = screen.getByRole("button", {
      name: "Restore this version",
    });
    expect(restore.hasAttribute("disabled")).toBe(true);
    fireEvent.click(restore);
    expect(
      state.mutationCalls.filter(
        (call) => call.method === "epic.artifactVersions.restore",
      ),
    ).toEqual([]);
  });

  it("shows a retry control when a version body cannot be loaded", () => {
    state.historyEntries = [
      observation("observation-failed-body", "Failed body"),
    ];
    state.blobErrorObservationIds.add("observation-failed-body");
    openHistory();

    expect(screen.getByText("Couldn't load this version's body.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(state.blobRefetchCalls).toEqual(["observation-failed-body"]);
  });

  it("disables retry for a cached body error during a handoff", () => {
    state.historyEntries = [observation("failed", "Failed")];
    state.blobErrorObservationIds.add("failed");
    const result = openHistory();
    expect(
      screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
    ).toBe(false);
    result.rerender(historyTree(epicHandle, true));
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(state.blobRefetchCalls).toEqual([]);
    closeHistory();
  });

  it("restores missing-image history as a new body-only version", () => {
    state.historyEntries = [
      observation("observation-target", "Target snapshot"),
    ];
    state.blobByObservationId.set("observation-target", {
      contentHash: HASH_A,
      markdown: "target body",
    });
    state.restorePreflight = {
      kind: "preflight",
      imagesMissing: [HASH_A],
      threadCount: 0,
      currentHash: HASH_B,
    };
    openHistory();

    expect(
      state.mutationInvalidationsByMethod.get("epic.artifactVersions.restore"),
    ).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );

    expect(
      screen.getByText(
        "It becomes a new version at the top of history. Nothing is deleted.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("You can restore the body only, or cancel."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore body only" }));

    expect(state.mutationCalls).toContainEqual({
      method: "epic.artifactVersions.restore",
      variables: {
        epicId: "epic-a",
        artifactId: "artifact-a",
        targetObservationId: "observation-target",
        mode: "execute",
        expectedCurrentHash: HASH_B,
        bodyOnly: true,
      },
    });
    expect(state.queryInvalidationCalls).toEqual([]);
  });

  it("keeps the restore concurrency hash in the request without showing it in the dialog", () => {
    state.historyEntries = [
      observation("observation-private-hash", "Target snapshot"),
    ];
    state.blobByObservationId.set("observation-private-hash", {
      contentHash: HASH_A,
      markdown: "target body",
    });
    state.restorePreflight = {
      kind: "preflight",
      imagesMissing: [],
      threadCount: 0,
      currentHash: HASH_B,
    };
    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );

    expect(screen.queryByText(`Current hash: ${HASH_B}`)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );
    expect(state.mutationCalls).toContainEqual({
      method: "epic.artifactVersions.restore",
      variables: {
        epicId: "epic-a",
        artifactId: "artifact-a",
        targetObservationId: "observation-private-hash",
        mode: "execute",
        expectedCurrentHash: HASH_B,
        bodyOnly: false,
      },
    });
  });

  it("renders the clean restore outcome banner and badge", () => {
    state.historyEntries = [
      observation("observation-original", "Original snapshot"),
      observation("observation-restored", "Restored snapshot"),
    ];
    state.blobByObservationId.set("observation-original", {
      contentHash: HASH_A,
      markdown: "original body",
    });
    state.restoreExecute = {
      kind: "outcome",
      status: "clean",
      newObservationId: "observation-restored",
    };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );

    expect(screen.getByText("Restored as a new version.")).toBeTruthy();
    expect(screen.getByText("Restored")).toBeTruthy();
    expect(state.queryInvalidationCalls).toHaveLength(1);
  });

  it("refreshes history when a sent restore succeeds after Cancel", async () => {
    const reply = Promise.withResolvers<ArtifactVersionsRestoreResponse>();
    state.restoreExecute = reply.promise;
    state.historyEntries = [observation("observation-a", null)];
    state.blobByObservationId.set("observation-a", {
      contentHash: HASH_A,
      markdown: "original body",
    });
    openHistory();
    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );
    expect(state.mutationCalls.at(-1)).toMatchObject({
      method: "epic.artifactVersions.restore",
      variables: { mode: "execute", targetObservationId: "observation-a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(state.queryInvalidationCalls).toEqual([]);

    await act(async () => {
      reply.resolve({
        kind: "outcome",
        status: "clean",
        newObservationId: "observation-restored",
      });
      await reply.promise;
    });

    expect(state.queryInvalidationCalls).toEqual([
      { queryKey: ["host", "host-a", "epic.artifactVersions.list"] },
    ]);
    expect(screen.queryByText("Restored as a new version.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("keeps a restore outcome banner scoped to its restored observation", () => {
    state.historyEntries = [
      observation("observation-original", "Original snapshot"),
      observation("observation-restored", "Restored snapshot"),
    ];
    state.blobByObservationId.set("observation-original", {
      contentHash: HASH_A,
      markdown: "original body",
    });
    state.restoreExecute = {
      kind: "outcome",
      status: "clean",
      newObservationId: "observation-restored",
    };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );
    expect(screen.getByText("Restored as a new version.")).toBeTruthy();

    fireEvent.click(
      screen.getByTestId("artifact-version-observation-observation-original"),
    );

    expect(screen.queryByText("Restored as a new version.")).toBeNull();
    expect(screen.getByText("Restored")).toBeTruthy();
  });

  it("renders the renormalized restore outcome banner and badge", () => {
    state.historyEntries = [
      observation("observation-original", "Original snapshot"),
      observation("observation-restored", "Restored snapshot"),
    ];
    state.blobByObservationId.set("observation-original", {
      contentHash: HASH_A,
      markdown: "original body",
    });
    state.restoreExecute = {
      kind: "outcome",
      status: "renormalized",
      newObservationId: "observation-restored",
    };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );

    expect(
      screen.getByText(
        "Restored. Content was re-normalized by a newer editor version — formatting may differ slightly.",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("re-normalized by a newer editor version — review"),
    ).toBeTruthy();
  });

  it("renders the degraded restore outcome banner and badge", () => {
    state.historyEntries = [
      observation("observation-original", "Original snapshot"),
      observation("observation-restored", "Restored snapshot"),
    ];
    state.blobByObservationId.set("observation-original", {
      contentHash: HASH_A,
      markdown: "original body",
    });
    state.restoreExecute = {
      kind: "outcome",
      status: "degraded",
      newObservationId: "observation-restored",
    };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );

    expect(
      screen.getByText(
        "Restored as a new version with missing image content. The new row is marked Body only.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Restored with missing image content"),
    ).toBeTruthy();
  });

  it("re-runs preflight after a restore conflict and clears the refreshing state", () => {
    state.historyEntries = [
      observation("observation-target", "Target snapshot"),
    ];
    state.blobByObservationId.set("observation-target", {
      contentHash: HASH_A,
      markdown: "target body",
    });
    state.restoreExecute = { kind: "conflict", currentHash: HASH_A };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );

    const preflightCalls = state.mutationCalls.filter(
      (call) =>
        call.method === "epic.artifactVersions.restore" &&
        call.variables.mode === "preflight",
    );
    expect(preflightCalls).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Restore as new version" }),
    ).toBeTruthy();
  });

  it("surfaces a failed restore preflight and allows retry", () => {
    state.historyEntries = [
      observation("observation-target", "Target snapshot"),
    ];
    state.blobByObservationId.set("observation-target", {
      contentHash: HASH_A,
      markdown: "target body",
    });
    state.preflightError = true;
    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );

    expect(
      screen.getByText("Couldn't check the current artifact. Try again."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      state.mutationCalls.filter(
        (call) =>
          call.method === "epic.artifactVersions.restore" &&
          call.variables.mode === "preflight",
      ),
    ).toHaveLength(2);
  });

  it("shows the unavailable copy when an execute call reports unavailable", () => {
    state.historyEntries = [
      observation("observation-target", "Target snapshot"),
    ];
    state.blobByObservationId.set("observation-target", {
      contentHash: HASH_A,
      markdown: "target body",
    });
    state.restoreExecute = { kind: "unavailable", reason: "missing_blob" };

    openHistory();

    fireEvent.click(
      screen.getByRole("button", { name: "Restore this version" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Restore as new version" }),
    );

    expect(
      screen.getByText("The saved body for this version is missing."),
    ).toBeTruthy();
  });

  it("compares a version against its resolvable parent", () => {
    const parent = {
      ...observation("observation-parent", "Parent snapshot"),
      contentHash: HASH_A,
    };
    const child = {
      ...observation("observation-child", "Child snapshot"),
      contentHash: HASH_B,
      parentContentHash: HASH_A,
    };
    state.historyEntries = [child, parent];
    state.blobByObservationId.set("observation-parent", {
      contentHash: HASH_A,
      markdown: "parent body",
    });
    state.blobByObservationId.set("observation-child", {
      contentHash: HASH_B,
      markdown: "child body",
    });

    openHistory();

    expect(screen.getByText("Compared with parent version")).toBeTruthy();
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.options.enabled &&
          call.params.observationId === "observation-parent" &&
          call.cacheKeyIdentity?.[0] === HASH_A,
      ),
    ).toBe(true);
  });

  it("does not fabricate a diff when a cached version's parent is uncached during a handoff", () => {
    const hashC = "c".repeat(64);
    const a = {
      ...observation("a", "A"),
      contentHash: HASH_A,
      parentContentHash: HASH_B,
    };
    const b = {
      ...observation("b", "B"),
      contentHash: HASH_B,
      parentContentHash: hashC,
    };
    const c = { ...observation("c", "C"), contentHash: hashC };
    state.historyEntries = [a, b, c];
    state.blobByObservationId.set("a", {
      contentHash: HASH_A,
      markdown: "A body",
    });
    state.blobByObservationId.set("b", {
      contentHash: HASH_B,
      markdown: "B body",
    });
    const result = openHistory();
    expect(
      state.queryCalls.some(
        (call) => call.params.observationId === "b" && call.options.enabled,
      ),
    ).toBe(true);
    result.rerender(historyTree(epicHandle, true));
    fireEvent.click(screen.getByTestId("artifact-version-observation-b"));
    expect(screen.getByText("Couldn't load this version's body.")).toBeTruthy();
    expect(screen.queryByText("Loading comparison…")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      state.queryCalls.some(
        (call) => call.params.observationId === "c" && call.options.enabled,
      ),
    ).toBe(false);
    closeHistory();
  });

  it("shows an exact Initial version state for a root version and never requests an adjacent comparison", () => {
    const root = observation("observation-root", "Root snapshot");
    const other = {
      ...observation("observation-other", "Other snapshot"),
      contentHash: HASH_B,
    };
    state.historyEntries = [root, other];
    state.blobByObservationId.set("observation-root", {
      contentHash: HASH_A,
      markdown: "root body",
    });
    state.blobByObservationId.set("observation-other", {
      contentHash: HASH_B,
      markdown: "other body",
    });

    openHistory();

    expect(screen.getByText("Initial version")).toBeTruthy();
    expect(screen.queryByText("Parent version unavailable")).toBeNull();
    const diffContent = screen.getByTestId("diff-content");
    expect(diffContent.textContent).toContain("root body");
    expect(diffContent.textContent).not.toContain("other body");
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.params.observationId === "observation-other",
      ),
    ).toBe(false);
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.params.observationId === "unselected" &&
          !call.options.enabled,
      ),
    ).toBe(true);
  });

  it("shows a parent-unavailable state and never falls back to an adjacent entry", () => {
    const missingParentHash = "c".repeat(64);
    const orphan = {
      ...observation("observation-orphan", "Orphan snapshot"),
      contentHash: HASH_B,
      parentContentHash: missingParentHash,
    };
    const adjacent = {
      ...observation("observation-adjacent", "Adjacent snapshot"),
      contentHash: HASH_A,
    };
    state.historyEntries = [orphan, adjacent];
    state.blobByObservationId.set("observation-orphan", {
      contentHash: HASH_B,
      markdown: "orphan body",
    });
    state.blobByObservationId.set("observation-adjacent", {
      contentHash: HASH_A,
      markdown: "adjacent body",
    });

    openHistory();

    expect(screen.getByText("Parent version unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "This version's recorded parent is not available in the loaded history.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("diff-content")).toBeNull();
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.options.enabled &&
          call.params.observationId === "observation-adjacent",
      ),
    ).toBe(false);
    expect(
      state.queryCalls.some(
        (call) =>
          call.method === "epic.artifactVersions.getBlob" &&
          call.params.observationId === "unselected" &&
          !call.options.enabled,
      ),
    ).toBe(true);
  });

  describe("phone layout", () => {
    afterEach(() => {
      viewportMock.phone = false;
    });

    it("covers the tile with only the list showing on a phone viewport", () => {
      viewportMock.phone = true;
      state.historyEntries = [observation("observation-a", "Originating chat")];
      openHistory();

      const panel = screen.getByTestId("artifact-version-history-panel");
      const panelClasses = panel.className.split(/\s+/);
      expect(panelClasses).toContain("absolute");
      expect(panelClasses).toContain("inset-0");

      const list = screen.getByTestId("artifact-version-history-list");
      expect(list.className.split(/\s+/)).not.toContain("hidden");
      expect(
        screen.getByTestId("artifact-version-observation-observation-a"),
      ).toBeTruthy();
      expect(screen.queryByTestId("artifact-version-history-back")).toBeNull();
      expect(
        screen.queryByTestId("artifact-version-history-maximize"),
      ).toBeNull();
      expect(
        screen.queryByTestId("artifact-version-history-resize-handle"),
      ).toBeNull();
    });

    it("hides the list behind the detail pane on selection and restores it on Back", () => {
      viewportMock.phone = true;
      state.historyEntries = [observation("observation-a", "Originating chat")];
      state.blobByObservationId.set("observation-a", {
        contentHash: HASH_A,
        markdown: "body",
      });
      openHistory();

      fireEvent.click(
        screen.getByTestId("artifact-version-observation-observation-a"),
      );

      const list = screen.getByTestId("artifact-version-history-list");
      expect(list.className.split(/\s+/)).toContain("hidden");
      const back = screen.getByTestId("artifact-version-history-back");
      expect(back.getAttribute("aria-label")).toBe("Back to versions");
      expect(
        screen.getByRole("button", { name: "Restore this version" }),
      ).toBeTruthy();

      fireEvent.click(back);

      expect(
        screen
          .getByTestId("artifact-version-history-list")
          .className.split(/\s+/),
      ).not.toContain("hidden");
      expect(screen.queryByTestId("artifact-version-history-back")).toBeNull();
    });

    it("keeps both panes visible on desktop, with no back button", () => {
      state.historyEntries = [observation("observation-a", "Originating chat")];
      state.blobByObservationId.set("observation-a", {
        contentHash: HASH_A,
        markdown: "body",
      });
      openHistory();

      expect(
        screen
          .getByTestId("artifact-version-history-list")
          .className.split(/\s+/),
      ).not.toContain("hidden");
      expect(
        screen.getByRole("button", { name: "Restore this version" }),
      ).toBeTruthy();
      expect(screen.queryByTestId("artifact-version-history-back")).toBeNull();
      expect(
        screen.getByTestId("artifact-version-history-maximize"),
      ).toBeTruthy();
    });

    it("shows the unchanged body notice without assuming a metadata change", () => {
      state.historyEntries = [
        {
          ...observation("observation-b", "Originating chat"),
          contentHash: HASH_B,
          parentContentHash: HASH_A,
          localSeq: 2,
          capturedAt: 1_700_000_002_000,
        },
        {
          ...observation("observation-a", "Originating chat"),
          contentHash: HASH_A,
          parentContentHash: null,
          localSeq: 1,
          capturedAt: 1_700_000_001_000,
        },
      ];
      state.blobByObservationId.set("observation-b", {
        contentHash: HASH_B,
        markdown: "same body",
      });
      state.blobByObservationId.set("observation-a", {
        contentHash: HASH_A,
        markdown: "same body",
      });
      openHistory();

      const notice = screen.getByText("The body matches the compared version.");
      expect(notice).toBeTruthy();
      expect(notice.textContent).not.toContain("metadata");
    });
  });
});

describe("clampArtifactVersionHistoryPanelWidthPx", () => {
  it("clamps finite widths to the configured min and max", () => {
    expect(clampArtifactVersionHistoryPanelWidthPx(300)).toBe(
      MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    );
    expect(clampArtifactVersionHistoryPanelWidthPx(500.4)).toBe(500);
    expect(clampArtifactVersionHistoryPanelWidthPx(1200)).toBe(
      MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    );
  });

  it("falls back to the default width for non-finite values", () => {
    expect(clampArtifactVersionHistoryPanelWidthPx(Number.NaN)).toBe(
      DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    );
    expect(
      clampArtifactVersionHistoryPanelWidthPx(Number.POSITIVE_INFINITY),
    ).toBe(DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX);
  });

  it("persists clamped widths through the panel store setter", () => {
    useArtifactVersionHistoryPanelStore.getState().setPanelWidthPx(2000);
    expect(useArtifactVersionHistoryPanelStore.getState().panelWidthPx).toBe(
      MAX_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    );
    useArtifactVersionHistoryPanelStore.getState().setPanelWidthPx(100);
    expect(useArtifactVersionHistoryPanelStore.getState().panelWidthPx).toBe(
      MIN_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    );
    useArtifactVersionHistoryPanelStore.setState({
      panelWidthPx: DEFAULT_ARTIFACT_VERSION_HISTORY_PANEL_WIDTH_PX,
    });
  });
});

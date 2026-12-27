/**
 * `SwitcherRowActions`'s chat delete must target the row's OWNING host, not
 * whichever host the session/window happens to be on - a host-minted id is
 * unique per host, not globally.
 *
 * Network mutation hooks are mocked; the open-epic store feeding
 * `useEpicNodeHostId` is real, since the owner-host derivation this suite
 * pins depends on it.
 */
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EpicArtifactRecord } from "@traycer/protocol/host/epic/state-subscribe";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import {
  EpicSessionContext,
  handleHostIds,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneServedSession,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { openPoolWriteAdoptionFixture } from "@/stores/epics/open-epic/test-support/pool-write-adoption-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  serveArtifactShare,
  SHARE_METHODS,
  type ShareHost,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const {
  deleteChatMutate,
  deleteArtifactMutate,
  exportMutate,
  renameArtifactMutate,
  useEpicExportArtifacts,
} = vi.hoisted(() => {
  const exportMutate = vi.fn();
  return {
    deleteChatMutate: vi.fn(),
    deleteArtifactMutate: vi.fn(),
    exportMutate,
    renameArtifactMutate: vi.fn(() => Promise.resolve({ updated: true })),
    // A hook the row's menu body calls on mount, so its call count says
    // whether the body is mounted.
    useEpicExportArtifacts: vi.fn(() => ({
      mutate: exportMutate,
      isPending: false,
    })),
  };
});

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts,
}));

const indexedExportCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/hooks/epic/use-index-artifact-export", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-index-artifact-export")
    >();
  return {
    ...actual,
    useIndexArtifactExport: (
      ...args: Parameters<typeof actual.useIndexArtifactExport>
    ) => {
      indexedExportCalls.count += 1;
      return actual.useIndexArtifactExport(...args);
    },
  };
});

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicDeleteChat: () => ({ mutate: deleteChatMutate, isPending: false }),
  useEpicRenameChat: () => ({
    mutateAsync: vi.fn(() => new Promise(() => undefined)),
    isPending: false,
  }),
}));

const realArtifactDelete = vi.hoisted(() => ({ active: false }));

vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  return {
    ...actual,
    useEpicDeleteArtifact: (artifactId: string | null) => {
      const mutation = actual.useEpicDeleteArtifact(artifactId);
      return realArtifactDelete.active
        ? mutation
        : { mutate: deleteArtifactMutate, isPending: false };
    },
    useEpicRenameArtifact: () => ({
      mutateAsync: renameArtifactMutate,
      isPending: false,
    }),
  };
});

vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-record-mutation-client")
      >();
    return { ...actual, useEpicRecordMutationClient: () => () => null };
  },
);

const deletedArtifacts = vi.hoisted(() => ({ available: false }));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => deletedArtifacts.available,
}));

const EPIC_ID = "epic-switcher-row-actions";
const VIEWER_ID = "viewer-switcher-row-actions";
const NODE_ID = "agent-shared";
const HOST_B = "host-B";

function newSession(
  writeCommand: OpenStoreForTestOptions["writeCommand"],
  artifactRecords: readonly EpicArtifactRecord[],
): LaneServedSession {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Switcher row actions",
        permissionRole: "editor",
      }),
    ),
  });
  const opened = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: driver.factories,
    writeCommand,
  });
  driver.serve(
    laneTask({
      title: "Switcher row actions",
      permissionRole: "editor",
      artifactRecords,
    }),
  );
  return { handle: opened, lanes: driver };
}

function ownedChat(hostId: string): ChatProjection {
  return {
    id: NODE_ID,
    title: "Shared agent",
    parentId: null,
    createdAt: 1,
    updatedAt: 2,
    userId: VIEWER_ID,
    ownedByViewer: true,
    hostId,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    settings: null,
    archivedAt: null,
  };
}

let handle: OpenedStoreForTest;
let lanes: LaneSessionDriver;
let tabId: string;
let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const registry = __getOpenEpicRegistryForTests();
  registry.disposeAll();
  ({ handle, lanes } = newSession(null, []));
  registry.acquireMounted(EPIC_ID, () => handle);
  // The row's owning host - `agent-shared` is bound to host-B in the record
  // plane, which is what `useEpicNodeHostId` (real, under test) resolves.
  handle.store.setState({
    chats: {
      byId: { [NODE_ID]: ownedChat(HOST_B) },
      allIds: [NODE_ID],
    },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Tab");
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  handle.store.getState().dispose();
  vi.clearAllMocks();
  deletedArtifacts.available = false;
  realArtifactDelete.active = false;
});

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

describe("SwitcherRowActions chat delete", () => {
  it("sends the delete to the row's OWNING host, derived from the real projection", () => {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="chat"
        nodeId={NODE_ID}
        name="Shared agent"
        artifactType={null}
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    // Radix's DropdownMenuTrigger opens on pointerdown, not click.
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId(`switcher-delete-${NODE_ID}`));
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(deleteChatMutate).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatId: NODE_ID,
      hostId: HOST_B,
    });
  });

  it.each([
    {
      kind: "worker",
      chatKind: "agent",
      parentId: null,
      noun: "worker",
    },
    {
      kind: "unclassified chat",
      chatKind: undefined,
      parentId: "unresolved-parent",
      noun: "agent",
    },
  ] as const)(
    "names the $kind in its delete dialog",
    ({ chatKind, parentId, noun }) => {
      handle.store.setState({
        chats: {
          byId: {
            [NODE_ID]: { ...ownedChat(HOST_B), chatKind, parentId },
          },
          allIds: [NODE_ID],
        },
      });

      render(
        <SwitcherRowActions
          epicId={EPIC_ID}
          tabId={tabId}
          kind="chat"
          nodeId={NODE_ID}
          name="Shared agent"
          artifactType={null}
          pressHandle={null}
        />,
        { wrapper: Wrapper },
      );
      fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
        button: 0,
      });
      fireEvent.click(screen.getByTestId(`switcher-delete-${NODE_ID}`));

      expect(
        within(screen.getByRole("dialog")).getByRole("heading", {
          name: `Delete ${noun} "Shared agent"?`,
        }),
      ).not.toBeNull();
    },
  );
});

describe("SwitcherRowActions chat controls when the owner's computer cannot take them", () => {
  const STAND_IN = "host-stand-in";

  function openMenu(): { rename: HTMLElement; delete: HTMLElement } {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="chat"
        nodeId={NODE_ID}
        name="Shared agent"
        artifactType={null}
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    return {
      rename: screen.getByTestId(`switcher-rename-${NODE_ID}`),
      delete: screen.getByTestId(`switcher-delete-${NODE_ID}`),
    };
  }

  function isDisabled(item: HTMLElement): boolean {
    return item.getAttribute("aria-disabled") === "true";
  }

  beforeEach(() => {
    resetNegotiatedManifests();
  });
  afterEach(() => {
    resetNegotiatedManifests();
  });

  it("shows Rename and Delete disabled on Traycer cloud, and a press sends nothing", () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { [HOST_B]: "offline" },
    });
    const menu = openMenu();

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);
    fireEvent.click(menu.delete);
    expect(screen.queryByTestId("confirm-action")).toBeNull();
    expect(deleteChatMutate).not.toHaveBeenCalled();
  });

  it("enables Delete for a ready stand-in on Traycer cloud, and keeps Rename disabled", () => {
    recordNegotiatedHostManifest(STAND_IN, {
      "epic.setChatArchived": { major: 1, minor: 1 },
      "epic.deleteChat": { major: 1, minor: 2 },
    });
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { [HOST_B]: "offline", [STAND_IN]: "ready" },
    });
    const menu = openMenu();

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(false);
    fireEvent.click(menu.delete);
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(deleteChatMutate).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatId: NODE_ID,
      hostId: HOST_B,
    });
  });

  it.each([
    ["team computer", "teamComputers"],
    ["cloud sandbox", "sandboxes"],
  ] as const)(
    "leaves Rename and Delete enabled on Traycer cloud for a %s that is up and not dialed",
    (_name, field) => {
      mountWriteGateFleet({
        servedBy: "cloud",
        computers: {},
        [field]: { [HOST_B]: "connecting" },
      });
      const menu = openMenu();

      expect(isDisabled(menu.rename)).toBe(false);
      expect(isDisabled(menu.delete)).toBe(false);
    },
  );

  it("shows Rename and Delete disabled on Traycer cloud for a team computer whose lease is dead", () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: {},
      teamComputers: { [HOST_B]: "offline" },
    });
    const menu = openMenu();

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);
  });

  it("shows Rename and Delete disabled on a computer whose chat's computer is offline", () => {
    mountWriteGateFleet({
      servedBy: { computer: STAND_IN },
      computers: { [HOST_B]: "offline", [STAND_IN]: "ready" },
    });
    const menu = openMenu();

    expect(isDisabled(menu.rename)).toBe(true);
    expect(isDisabled(menu.delete)).toBe(true);
  });

  it("leaves Rename and Delete enabled on a computer whose chat's computer is not yet dialed", () => {
    mountWriteGateFleet({
      servedBy: { computer: STAND_IN },
      computers: { [HOST_B]: "connecting", [STAND_IN]: "ready" },
    });
    const menu = openMenu();

    expect(isDisabled(menu.rename)).toBe(false);
    expect(isDisabled(menu.delete)).toBe(false);
  });
});

const ARTIFACT_NODE_ID = "artifact-1";
const BUSY_RENAME_SPEC = {
  id: ARTIFACT_NODE_ID,
  kind: "spec",
  title: "Artifact One",
  parentId: null,
  revision: 1,
} as const;

function artifactProjection(
  overrides: Partial<ArtifactProjection> &
    Pick<ArtifactProjection, "id" | "kind">,
): ArtifactProjection {
  return {
    title: "Artifact One",
    folderName: "artifact-one",
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 2,
    status: null,
    createdManually: true,
    ...overrides,
  };
}

/** Export requires a Markdown body, resolved from the real projection. */
function seedArtifact(artifact: ArtifactProjection): void {
  handle.store.setState({
    artifacts: { byId: { [artifact.id]: artifact }, allIds: [artifact.id] },
  });
}

describe("artifact export", () => {
  beforeEach(() => {
    seedArtifact(artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" }));
  });

  it("lists both export items ahead of Rename on an artifact row, and exporting calls the mutation", () => {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(
      screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
      { button: 0 },
    );

    const markdownItem = screen.getByTestId(
      `switcher-export-markdown-${ARTIFACT_NODE_ID}`,
    );
    const pdfItem = screen.getByTestId(
      `switcher-export-pdf-${ARTIFACT_NODE_ID}`,
    );
    const renameItem = screen.getByTestId(
      `switcher-rename-${ARTIFACT_NODE_ID}`,
    );
    expect(
      markdownItem.compareDocumentPosition(renameItem) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      pdfItem.compareDocumentPosition(renameItem) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    const nestedPdfItem = screen.getByTestId(
      `switcher-export-nested-pdf-${ARTIFACT_NODE_ID}`,
    );
    expect(nestedPdfItem.getAttribute("aria-disabled")).not.toBe("true");
    expect(
      nestedPdfItem.compareDocumentPosition(renameItem) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    fireEvent.click(pdfItem);

    expect(exportMutate).toHaveBeenCalledExactlyOnceWith({
      artifacts: [{ id: ARTIFACT_NODE_ID, title: "Artifact One" }],
      format: "pdf",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });
  });

  it("offers a nested export on a row with Markdown artifacts under it", () => {
    const artifactSlice = {
      byId: {
        [ARTIFACT_NODE_ID]: artifactProjection({
          id: ARTIFACT_NODE_ID,
          kind: "spec",
        }),
        "ticket-under": artifactProjection({
          id: "ticket-under",
          kind: "ticket",
          title: "Ticket",
          parentId: ARTIFACT_NODE_ID,
        }),
      },
      allIds: [ARTIFACT_NODE_ID, "ticket-under"],
    };
    const empty = { byId: {}, allIds: [] };
    handle.store.setState({
      artifacts: artifactSlice,
      tree: projectTreeSlice(artifactSlice, empty),
    });
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(
      screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
      { button: 0 },
    );
    fireEvent.click(
      screen.getByTestId(`switcher-export-nested-markdown-${ARTIFACT_NODE_ID}`),
    );

    expect(exportMutate).toHaveBeenCalledExactlyOnceWith({
      artifacts: [{ id: ARTIFACT_NODE_ID, title: "Artifact One" }],
      format: "markdown",
      archive: true,
      archiveTitle: "Artifact One",
      includeNested: true,
    });
  });

  it("mounts the menu, its dialogs and their hooks only once the row's … is pressed", () => {
    // A list draws one of these per row, a thousand on a big task: until a
    // row is pressed it owes the screen nothing but the button.
    useEpicExportArtifacts.mockClear();
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );
    const more = screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`);
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(useEpicExportArtifacts).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerDown(more, { button: 0 });

    expect(useEpicExportArtifacts).toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeDefined();
    expect(
      screen.getByTestId(`switcher-export-markdown-${ARTIFACT_NODE_ID}`),
    ).toBeDefined();
  });

  it("puts focus on the first item when the … is opened from the keyboard", () => {
    // The menu's own trigger focuses the first item on Enter; the menu here
    // mounts after that keydown and never saw it, so it has to do so itself
    // or a keyboard user presses ArrowDown twice to reach the first item.
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );
    const more = screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`);
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });

    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
  });

  it("has no export items on a chat row, and mounts neither exporter for it", () => {
    useEpicExportArtifacts.mockClear();
    indexedExportCalls.count = 0;
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="chat"
        nodeId={NODE_ID}
        name="Shared agent"
        artifactType={null}
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });

    expect(
      screen.queryByTestId(`switcher-export-markdown-${NODE_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId(`switcher-export-pdf-${NODE_ID}`)).toBeNull();
    expect(useEpicExportArtifacts).not.toHaveBeenCalled();
    expect(indexedExportCalls.count).toBe(0);
  });

  it("keeps the artifact menu without a role, with export enabled and Rename disabled", () => {
    // A stored viewer seat is retired and decodes to no role at all.
    handle.store.setState({
      permissionRole: null,
      confirmedPermissionRole: null,
    });

    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(
      screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
      { button: 0 },
    );

    const pdfItem = screen.getByTestId(
      `switcher-export-pdf-${ARTIFACT_NODE_ID}`,
    );
    expect(pdfItem.hasAttribute("data-disabled")).toBe(false);

    const renameItem = screen.getByTestId(
      `switcher-rename-${ARTIFACT_NODE_ID}`,
    );
    expect(renameItem.hasAttribute("data-disabled")).toBe(true);
  });

  it.each(["html", "canvas", "file"] as const)(
    "has no export items on a %s artifact row - export requires a Markdown body",
    (kind) => {
      seedArtifact(artifactProjection({ id: ARTIFACT_NODE_ID, kind }));

      render(
        <SwitcherRowActions
          epicId={EPIC_ID}
          tabId={tabId}
          kind="artifact"
          nodeId={ARTIFACT_NODE_ID}
          name="Artifact One"
          artifactType={kind}
          pressHandle={null}
        />,
        { wrapper: Wrapper },
      );

      fireEvent.pointerDown(
        screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
        { button: 0 },
      );

      expect(
        screen.queryByTestId(`switcher-export-markdown-${ARTIFACT_NODE_ID}`),
      ).toBeNull();
      expect(
        screen.queryByTestId(`switcher-export-pdf-${ARTIFACT_NODE_ID}`),
      ).toBeNull();
    },
  );
});

describe("artifact share", () => {
  afterEach(() => {
    resetNegotiatedManifests();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  function openMenu(
    kind: "artifact" | "chat",
    nodeId: string,
    environment: "staging" | "production",
  ): ShareHost {
    seedArtifact(artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" }));
    const server = createArtifactShareServer({});
    const host = serveArtifactShare({
      handle,
      methods: SHARE_METHODS,
      read: server.read,
      update: server.update,
    });
    setArtifactSharingDogfoodEnvironment(environment);
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind={kind}
        nodeId={nodeId}
        name="Row"
        artifactType={kind === "artifact" ? "spec" : null}
        pressHandle={null}
      />,
      { wrapper: host.Wrapper },
    );
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${nodeId}`), {
      button: 0,
    });
    return host;
  }

  it("opens the share dialog from an artifact row's menu", async () => {
    openMenu("artifact", ARTIFACT_NODE_ID, "staging");
    const share = screen.getByRole("menuitem", { name: "Share" });
    await waitFor(() =>
      expect(share.hasAttribute("data-disabled")).toBe(false),
    );

    fireEvent.click(share);

    const dialog = await screen.findByRole("dialog", {
      name: "Share artifact",
    });
    expect(
      await within(dialog).findByRole("switch", { name: "Public link" }),
    ).toBeTruthy();
  });

  it("has no Share on an artifact row in a production install", () => {
    const host = openMenu("artifact", ARTIFACT_NODE_ID, "production");

    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Share" })).toBeNull();
    expect(host.queryClient.isFetching()).toBe(0);
    expect(host.reads).toEqual([]);
  });

  it("has no Share on an agent row", () => {
    openMenu("chat", NODE_ID, "staging");

    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Share" })).toBeNull();
  });
});

describe("artifact rename while the field becomes busy", () => {
  beforeEach(async () => {
    __getOpenEpicRegistryForTests().disposeAll();
    handle.dispose();
    ({ handle, lanes } = newSession(
      () => Promise.resolve({ hostId: "test-host" }),
      [laneArtifactRecord(BUSY_RENAME_SPEC)],
    ));
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    await handle.flush();
  });

  it("keeps the mobile dialog draft while a real rename is occupied, then admits its save after the echo", async () => {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
        artifactType="spec"
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(
      screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
      { button: 0 },
    );
    fireEvent.click(screen.getByTestId(`switcher-rename-${ARTIFACT_NODE_ID}`));

    const input = screen.getByTestId(
      `switcher-rename-input-${ARTIFACT_NODE_ID}`,
    );
    fireEvent.change(input, { target: { value: "Draft title" } });
    const busyKey = writeFieldKey("rename", ARTIFACT_NODE_ID);
    const submission = handle.store.getState().submitWriteCommand({
      kind: "rename-artifact",
      artifactId: ARTIFACT_NODE_ID,
      title: "Busy title",
    });
    if (submission === "busy")
      throw new Error("the switcher fixture's first rename was refused");
    const commandId = await submission;
    if (commandId === null)
      throw new Error("expected artifact rename admission");
    await act(async () => {
      await handle.flush();
    });
    const terminal = await handle.store
      .getState()
      .waitForWriteCommand(commandId);
    expect(terminal.state).toBe("committed");
    expect(handle.store.getState().occupiedWriteFields[busyKey]).toBe(true);

    expect(input).toHaveProperty("value", "Draft title");
    expect(
      screen.getByTestId(`switcher-rename-save-${ARTIFACT_NODE_ID}`),
    ).toHaveProperty("disabled", true);
    expect(renameArtifactMutate).not.toHaveBeenCalled();

    await act(async () => {
      lanes.deliverStateDelta({
        ...NO_LANE_STATE_CHANGES,
        artifactUpserts: [
          laneArtifactRecord({
            ...BUSY_RENAME_SPEC,
            title: "Busy title",
            revision: 2,
          }),
        ],
      });
      await handle.flush();
    });
    await waitFor(() =>
      expect(handle.store.getState().occupiedWriteFields[busyKey]).not.toBe(
        true,
      ),
    );

    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();
    expect(input).toHaveProperty("value", "Draft title");
    const save = screen.getByTestId(`switcher-rename-save-${ARTIFACT_NODE_ID}`);
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);

    expect(renameArtifactMutate).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_NODE_ID,
      title: "Draft title",
    });
    expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
  });
});

/**
 * The switcher reads the disclosure the sidebar reads, so these expect the
 * sidebar's own sentences (`epic-sidebar-selection-mode.test.tsx`) for the same
 * trees. The tree comes out of the real projector over the seeded slices.
 */
describe("delete disclosure", () => {
  const CHILD_AGENT_ID = "agent-child";
  const CHAT_ID = "chat-child";
  const UNDONE = "This action cannot be undone.";

  function seedTree(
    artifacts: readonly ArtifactProjection[],
    chats: readonly ChatProjection[],
  ): void {
    const artifactSlice = {
      byId: Object.fromEntries(artifacts.map((entry) => [entry.id, entry])),
      allIds: artifacts.map((entry) => entry.id),
    };
    const chatSlice = {
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
      allIds: chats.map((entry) => entry.id),
    };
    handle.store.setState({
      artifacts: artifactSlice,
      chats: chatSlice,
      tree: projectTreeSlice(artifactSlice, chatSlice),
    });
  }

  function chatProjection(parentId: string): ChatProjection {
    return {
      id: CHAT_ID,
      title: "Chat under an artifact",
      parentId,
      createdAt: 1,
      updatedAt: 2,
      userId: VIEWER_ID,
      ownedByViewer: true,
      hostId: HOST_B,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      settings: null,
      archivedAt: null,
    };
  }

  function openDeleteDialog(
    kind: "artifact" | "chat",
    nodeId: string,
  ): HTMLElement {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind={kind}
        nodeId={nodeId}
        name="Row"
        artifactType={kind === "artifact" ? "spec" : null}
        pressHandle={null}
      />,
      { wrapper: Wrapper },
    );
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${nodeId}`), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId(`switcher-delete-${nodeId}`));
    return screen.getByTestId("confirm-destructive-dialog");
  }

  function markChatListAnswered(): void {
    handle.store.getState().markChatRecordListAuthoritative();
  }

  it("counts an artifact's subtree in the sidebar's sentence, whatever the agent lists have answered", () => {
    seedTree(
      [
        artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" }),
        artifactProjection({
          id: "ticket-child",
          kind: "ticket",
          parentId: ARTIFACT_NODE_ID,
        }),
      ],
      [],
    );

    const dialog = openDeleteDialog("artifact", ARTIFACT_NODE_ID);

    expect(within(dialog).getByText(UNDONE)).toBeTruthy();
    expect(within(dialog).getByTestId("confirm-cascade-meta").textContent).toBe(
      "This will also delete 1 ticket nested under it.",
    );
  });

  it("offers the restore in the sidebar's sentence where the host serves it", () => {
    deletedArtifacts.available = true;
    seedTree(
      [
        artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" }),
        artifactProjection({
          id: "ticket-child",
          kind: "ticket",
          parentId: ARTIFACT_NODE_ID,
        }),
      ],
      [],
    );

    const dialog = openDeleteDialog("artifact", ARTIFACT_NODE_ID);

    expect(
      within(dialog).getByText(
        "You can bring it back from Deleted artifacts. Artifacts nested under it come back separately.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByTestId("confirm-cascade-meta").textContent).toBe(
      "This will also delete 1 ticket nested under it.",
    );
  });

  /**
   * The delete leaves a chat standing when its `parentId` corruptly names the
   * artifact. The switcher used to walk the raw `parentId` and promise to
   * delete it. This pins the count at the consumer: the family rule itself is
   * what the next case reads, since a chat is not an artifact kind either way.
   */
  it("promises no delete of an agent whose parent corruptly names the artifact", () => {
    seedTree(
      [artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" })],
      [chatProjection(ARTIFACT_NODE_ID)],
    );

    const dialog = openDeleteDialog("artifact", ARTIFACT_NODE_ID);

    expect(within(dialog).getByText(UNDONE)).toBeTruthy();
    expect(within(dialog).queryByTestId("confirm-cascade-meta")).toBeNull();
  });

  /**
   * The family rule: nothing walks through the chat, so the artifact beyond it
   * is promoted to the root and survives. A walk through it would count a row
   * the delete keeps.
   */
  it("promises no delete of an artifact reached only through a corrupt agent parent", () => {
    seedTree(
      [
        artifactProjection({ id: ARTIFACT_NODE_ID, kind: "spec" }),
        artifactProjection({
          id: "ticket-beyond-chat",
          kind: "ticket",
          parentId: CHAT_ID,
        }),
      ],
      [chatProjection(ARTIFACT_NODE_ID)],
    );

    const dialog = openDeleteDialog("artifact", ARTIFACT_NODE_ID);

    expect(within(dialog).queryByTestId("confirm-cascade-meta")).toBeNull();
  });

  it("states no agent count while the chat list is unanswered", () => {
    seedTree(
      [],
      [
        ownedChat(HOST_B),
        {
          ...ownedChat(HOST_B),
          id: CHILD_AGENT_ID,
          title: "Nested agent",
          parentId: NODE_ID,
        },
      ],
    );

    const dialog = openDeleteDialog("chat", NODE_ID);

    expect(
      within(dialog).getByText(
        `${UNDONE} Any agents nested under it will be kept and moved to the top level.`,
      ),
    ).toBeTruthy();
  });

  it("states the count once the chat list has answered", () => {
    seedTree(
      [],
      [
        ownedChat(HOST_B),
        {
          ...ownedChat(HOST_B),
          id: CHILD_AGENT_ID,
          title: "Nested agent",
          parentId: NODE_ID,
        },
      ],
    );
    markChatListAnswered();

    const dialog = openDeleteDialog("chat", NODE_ID);

    expect(
      within(dialog).getByText(
        `${UNDONE} 1 agent nested under it will be kept and moved to the top level.`,
      ),
    ).toBeTruthy();
  });
});

it("submits the switcher delete witness for a pool parent with a moved child", async () => {
  const predecessorReply = Promise.withResolvers<{
    readonly hostId: string;
  }>();
  const predecessorStarted = Promise.withResolvers<void>();
  const fixture = openPoolWriteAdoptionFixture({
    epoch: "switcher-confirmation",
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    artifactIds: [ARTIFACT_NODE_ID, "artifact-source", "ticket-child"],
    initialParents: { "ticket-child": "artifact-source" },
    write: (_commandId, intent) => {
      if (
        intent.kind === "reparent-artifact" &&
        intent.artifactId === "ticket-child"
      ) {
        predecessorStarted.resolve();
        return predecessorReply.promise;
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  });
  handleHostIds.set(fixture.handle, POOL_HOST_ID);
  useAuthStore.getState().setSignedIn(
    {
      userId: VIEWER_ID,
      userName: "Test viewer",
      email: "viewer@example.com",
    },
    { userId: VIEWER_ID, username: "test-viewer" },
    [],
  );
  realArtifactDelete.active = true;

  try {
    const moveSubmission = fixture.handle.store.getState().submitWriteCommand({
      kind: "reparent-artifact",
      artifactId: "ticket-child",
      parentId: ARTIFACT_NODE_ID,
    });
    if (moveSubmission === "busy")
      throw new Error("the fixture unexpectedly occupied its child move");
    const moveId = await moveSubmission;
    if (moveId === null) throw new Error("the fixture refused its child move");
    await predecessorStarted.promise;
    await waitFor(() => {
      expect(
        fixture.handle.store.getState().artifacts.byId["ticket-child"]
          ?.parentId,
      ).toBe(ARTIFACT_NODE_ID);
    });

    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={fixture.handle}>
          <SwitcherRowActions
            epicId={EPIC_ID}
            tabId={tabId}
            kind="artifact"
            nodeId={ARTIFACT_NODE_ID}
            name="Original artifact title"
            artifactType="spec"
            pressHandle={null}
          />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.pointerDown(
      screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`),
      { button: 0 },
    );
    fireEvent.click(screen.getByTestId(`switcher-delete-${ARTIFACT_NODE_ID}`));
    expect(
      await screen.findByTestId("confirm-destructive-dialog"),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("confirm-action"));

    let submittedDelete = fixture.handle.store
      .getState()
      .writeCommands.find(
        (command) => command.intent.kind === "delete-artifact",
      );
    await waitFor(() => {
      submittedDelete = fixture.handle.store
        .getState()
        .writeCommands.find(
          (command) => command.intent.kind === "delete-artifact",
        );
      expect(submittedDelete).toBeDefined();
    });
    if (
      submittedDelete === undefined ||
      submittedDelete.intent.kind !== "delete-artifact"
    ) {
      throw new Error("the confirmed delete was not submitted locally");
    }
    expect(submittedDelete.intent.confirmedWitness).toEqual({
      kind: "delete-artifact",
      taskId: EPIC_ID,
      artifact: { id: ARTIFACT_NODE_ID, kind: "spec", createdAt: 10 },
      parentId: null,
      descendants: [
        {
          artifact: { id: "ticket-child", kind: "spec", createdAt: 10 },
          parentId: ARTIFACT_NODE_ID,
        },
      ],
    });

    predecessorReply.resolve({ hostId: POOL_HOST_ID });
    const [moveOutcome, deleteOutcome] = await Promise.all([
      fixture.handle.store.getState().waitForWriteCommand(moveId),
      fixture.handle.store
        .getState()
        .waitForWriteCommand(submittedDelete.commandId),
    ]);
    expect(moveOutcome.state).toBe("committed");
    expect(deleteOutcome.state).toBe("committed");
  } finally {
    predecessorReply.resolve({ hostId: POOL_HOST_ID });
    fixture.handle.dispose();
    useAuthStore.getState().setSignedOut();
  }
});

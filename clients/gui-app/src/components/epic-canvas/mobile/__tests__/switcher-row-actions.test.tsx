/**
 * `SwitcherRowActions`'s terminal-agent delete must target the row's OWNING
 * host, not whichever host the session/window happens to be on - a
 * host-minted id is unique per host, not globally. Tile-close and
 * closed-payload cleanup for the delete are owned by the mutation hook
 * itself (`useEpicDeleteTuiAgent`, mocked here) and covered by that hook's
 * own regression suite, not this component-level one.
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
import * as Y from "yjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import {
  EpicSessionContext,
  handleHostIds,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import type {
  ArtifactProjection,
  ChatProjection,
  TuiAgentProjection,
} from "@/stores/epics/open-epic/types";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { openPoolWriteAdoptionFixture } from "@/stores/epics/open-epic/test-support/pool-write-adoption-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const {
  deleteTuiAgentMutate,
  deleteChatMutate,
  deleteArtifactMutate,
  exportMutate,
  renameArtifactMutate,
  useEpicExportArtifacts,
} = vi.hoisted(() => {
  const exportMutate = vi.fn();
  return {
    deleteTuiAgentMutate: vi.fn(),
    deleteChatMutate: vi.fn(),
    deleteArtifactMutate: vi.fn(),
    exportMutate,
    renameArtifactMutate: vi.fn(),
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

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicDeleteChat: () => ({ mutate: deleteChatMutate, isPending: false }),
  useEpicRenameChat: () => ({
    mutateAsync: vi.fn(() => new Promise(() => undefined)),
    isPending: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-tui-agent-mutations", () => ({
  useEpicDeleteTuiAgent: () => ({
    mutate: deleteTuiAgentMutate,
    isPending: false,
  }),
  useEpicRenameTuiAgent: () => ({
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
      mutate: renameArtifactMutate,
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

vi.mock("@/hooks/epic/use-epic-record-mutation-client", () => ({
  useEpicRecordMutationClient: () => () => null,
}));

const deletedArtifacts = vi.hoisted(() => ({ available: false }));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => deletedArtifacts.available,
}));

const EPIC_ID = "epic-switcher-row-actions";
const VIEWER_ID = "viewer-switcher-row-actions";
const NODE_ID = "agent-shared";
const HOST_B = "host-B";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Switcher row actions",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: VIEWER_ID,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

function newSession(
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand,
  });
  if (captured.value === null) throw new Error("stream factory not invoked");
  const seed = new Y.Doc();
  seed.getMap("epic").set("chats", new Y.Map<unknown>());
  if (writeCommand !== null)
    captured.value.onConnectionStatus("open", null, false, null);
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(seed));
  return handle;
}

function seedArtifactRecord(id: string): void {
  const entry = new Y.Map<unknown>();
  entry.set("id", id);
  entry.set("kind", "spec");
  entry.set("title", "Artifact One");
  entry.set("parentId", null);
  entry.set("createdAt", 1);
  entry.set("updatedAt", 2);
  const artifacts = new Y.Map<unknown>();
  artifacts.set(id, entry);
  handle.doc.transact(() => {
    handle.doc.getMap("epic").set("artifacts", artifacts);
  });
}

function tuiAgentProjection(hostId: string): TuiAgentProjection {
  return {
    id: NODE_ID,
    docResident: false,
    origin: "registry",
    harnessId: null,
    title: "Shared terminal agent",
    parentId: null,
    createdAt: 1,
    updatedAt: 2,
    userId: VIEWER_ID,
    hostId,
    workspaceFolders: [],
    workspaceMode: undefined,
    model: null,
    reasoningEffort: null,
    agentMode: "regular",
    archivedAt: null,
    profileId: null,
    harnessSessionId: null,
    terminalAgentArgs: null,
    terminalShellCommand: null,
    terminalShellArgs: null,
    sessionState: null,
    lastExit: null,
  };
}

let handle: OpenedStoreForTest;
let tabId: string;
let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const registry = __getOpenEpicRegistryForTests();
  registry.disposeAll();
  handle = newSession(null);
  registry.acquireMounted(EPIC_ID, () => handle);
  // The row's owning host - `agent-shared` is bound to host-B in the record
  // plane, which is what `useEpicNodeHostId` (real, under test) resolves.
  handle.store.setState({
    tuiAgents: {
      byId: { [NODE_ID]: tuiAgentProjection(HOST_B) },
      allIds: [NODE_ID],
    },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Tab");
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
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

describe("SwitcherRowActions terminal-agent delete", () => {
  it("disables registry Rename and Delete on the pool, then enables both for the serving owner", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: HOST_B,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="terminal-agent"
        nodeId={NODE_ID}
        name="Shared terminal agent"
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    const poolRename = screen.getByTestId(`switcher-rename-${NODE_ID}`);
    const poolDelete = screen.getByTestId(`switcher-delete-${NODE_ID}`);
    expect(poolRename.getAttribute("aria-disabled")).toBe("true");
    expect(poolDelete.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(poolRename);
    fireEvent.keyDown(poolRename, { key: "Enter", code: "Enter" });
    fireEvent.click(poolDelete);
    fireEvent.keyDown(poolDelete, { key: "Enter", code: "Enter" });
    expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
    expect(screen.queryByTestId("confirm-action")).toBeNull();
    expect(deleteTuiAgentMutate).not.toHaveBeenCalled();

    act(() => {
      authority.connectComputer(HOST_B);
      authority.finishReturnDamping();
    });
    expect(poolRename.getAttribute("aria-disabled")).not.toBe("true");
    expect(poolDelete.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(poolRename);
    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });

    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId(`switcher-delete-${NODE_ID}`));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(deleteTuiAgentMutate).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      tuiAgentId: NODE_ID,
      hostId: HOST_B,
    });
  });

  it("keeps doc-resident Rename available on the pool while Delete stays disabled", () => {
    handle.store.setState({
      tuiAgents: {
        byId: {
          [NODE_ID]: {
            ...tuiAgentProjection(HOST_B),
            docResident: true,
            origin: "doc",
          },
        },
        allIds: [NODE_ID],
      },
    });
    mountTestSelectionAuthority({ hosts: [] });
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="terminal-agent"
        nodeId={NODE_ID}
        name="Shared terminal agent"
      />,
      { wrapper: Wrapper },
    );

    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    const rename = screen.getByTestId(`switcher-rename-${NODE_ID}`);
    const remove = screen.getByTestId(`switcher-delete-${NODE_ID}`);
    expect(rename.getAttribute("aria-disabled")).not.toBe("true");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(rename);
    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();
    fireEvent.click(remove);
    expect(screen.queryByTestId("confirm-action")).toBeNull();
    expect(deleteTuiAgentMutate).not.toHaveBeenCalled();
  });

  it("sends the delete to the row's OWNING host, derived from the real projection", () => {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="terminal-agent"
        nodeId={NODE_ID}
        name="Shared terminal agent"
      />,
      { wrapper: Wrapper },
    );

    // Radix's DropdownMenuTrigger opens on pointerdown, not click.
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${NODE_ID}`), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId(`switcher-delete-${NODE_ID}`));
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(deleteTuiAgentMutate).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      tuiAgentId: NODE_ID,
      hostId: HOST_B,
    });
  });
});

const ARTIFACT_NODE_ID = "artifact-1";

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

    // A leaf has nothing nested to carry. Checked while the menu is open:
    // selecting an item closes it, after which every item is absent.
    expect(
      screen.queryByTestId(`switcher-export-nested-pdf-${ARTIFACT_NODE_ID}`),
    ).toBeNull();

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
      tree: projectTreeSlice(artifactSlice, empty, empty),
    });
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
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
      />,
      { wrapper: Wrapper },
    );
    const more = screen.getByTestId(`switcher-more-${ARTIFACT_NODE_ID}`);
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });

    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
  });

  it("has no export items on a terminal-agent row", () => {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="terminal-agent"
        nodeId={NODE_ID}
        name="Shared terminal agent"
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
  });

  it("keeps the artifact menu without a role, with export enabled and Rename disabled", () => {
    // A stored viewer seat is retired and decodes to no role at all.
    handle.store.setState({ permissionRole: null });

    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind="artifact"
        nodeId={ARTIFACT_NODE_ID}
        name="Artifact One"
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

describe("artifact rename while the field becomes busy", () => {
  beforeEach(async () => {
    __getOpenEpicRegistryForTests().disposeAll();
    handle.dispose();
    handle = newSession(() => Promise.resolve({ hostId: "test-host" }));
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    seedArtifactRecord(ARTIFACT_NODE_ID);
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

    const rawArtifacts: unknown = handle.doc.getMap("epic").get("artifacts");
    if (!(rawArtifacts instanceof Y.Map))
      throw new Error("expected artifact map");
    const rawEntry: unknown = rawArtifacts.get(ARTIFACT_NODE_ID);
    if (!(rawEntry instanceof Y.Map)) throw new Error("expected artifact row");
    await act(async () => {
      handle.doc.transact(() => {
        rawEntry.set("title", "Busy title");
        rawEntry.set("updatedAt", 4);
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
    tuiAgents: readonly TuiAgentProjection[],
    chats: readonly ChatProjection[],
  ): void {
    const artifactSlice = {
      byId: Object.fromEntries(artifacts.map((entry) => [entry.id, entry])),
      allIds: artifacts.map((entry) => entry.id),
    };
    const tuiSlice = {
      byId: Object.fromEntries(tuiAgents.map((entry) => [entry.id, entry])),
      allIds: tuiAgents.map((entry) => entry.id),
    };
    const chatSlice = {
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
      allIds: chats.map((entry) => entry.id),
    };
    handle.store.setState({
      artifacts: artifactSlice,
      tuiAgents: tuiSlice,
      chats: chatSlice,
      tree: projectTreeSlice(artifactSlice, chatSlice, tuiSlice),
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
      settings: null,
      archivedAt: null,
    };
  }

  function openDeleteDialog(
    kind: "artifact" | "terminal-agent",
    nodeId: string,
  ): HTMLElement {
    render(
      <SwitcherRowActions
        epicId={EPIC_ID}
        tabId={tabId}
        kind={kind}
        nodeId={nodeId}
        name="Row"
      />,
      { wrapper: Wrapper },
    );
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${nodeId}`), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId(`switcher-delete-${nodeId}`));
    return screen.getByTestId("confirm-destructive-dialog");
  }

  function markBothListsAnswered(): void {
    handle.store.getState().markChatRecordListAuthoritative();
    handle.store.getState().markTuiAgentRecordListAuthoritative();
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
      [],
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
      [],
      [chatProjection(ARTIFACT_NODE_ID)],
    );

    const dialog = openDeleteDialog("artifact", ARTIFACT_NODE_ID);

    expect(within(dialog).queryByTestId("confirm-cascade-meta")).toBeNull();
  });

  it("states no agent count while only the terminal-agent list is unanswered", () => {
    seedTree([], [tuiAgentProjection(HOST_B)], []);
    handle.store.getState().markChatRecordListAuthoritative();

    const dialog = openDeleteDialog("terminal-agent", NODE_ID);

    expect(
      within(dialog).getByText(
        `${UNDONE} Any agents nested under it will be kept and moved to the top level.`,
      ),
    ).toBeTruthy();
  });

  it("states the count once both agent lists have answered", () => {
    seedTree(
      [],
      [
        tuiAgentProjection(HOST_B),
        {
          ...tuiAgentProjection(HOST_B),
          id: CHILD_AGENT_ID,
          parentId: NODE_ID,
        },
      ],
      [],
    );
    markBothListsAnswered();

    const dialog = openDeleteDialog("terminal-agent", NODE_ID);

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

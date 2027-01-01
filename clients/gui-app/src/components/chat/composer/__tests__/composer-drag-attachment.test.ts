import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_AGENT_DND_TYPE,
  ARTIFACT_TAB_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  SIMULATOR_TILE_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { taskBotMentionEntries } from "@/components/chat/composer/picker/task-bot-mention-entries";
import {
  EMPTY_GITHUB_SECTION_CONTEXT,
  mentionProviderRegistry,
  type ComposerMentionProviderContext,
} from "@/lib/composer/mentions/providers";
import type { MentionAttachment } from "@/lib/composer/types";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { makeSimulatorTileRef } from "@/stores/epics/canvas/tile-schema/simulator-tile";
import type {
  GitDiffTileRef,
  SnapshotDiffTileRef,
} from "@/stores/epics/canvas/types";
import {
  makeSnapshotCumulativeBundleDiffTile,
  makeSnapshotCumulativeDiffTile,
  makeSnapshotHashDiffTile,
  makeSnapshotSegmentDiffTile,
  withSnapshotDiffChatHost,
} from "@/lib/chat/snapshot-diff-tile";
import { makePrDiffTile } from "@/lib/pr/pr-diff-tile";
import {
  chatMentionRefusal,
  isOwnChatTab,
  mentionAttachmentFromDragSource,
  type ComposerMentionDropBox,
} from "@/components/chat/composer/composer-drag-attachment";

const { peekOpenEpicMock, epicTreeRecordMock, canvasMock } = vi.hoisted(() => ({
  peekOpenEpicMock: vi.fn(),
  epicTreeRecordMock: vi.fn(),
  canvasMock: vi.fn(),
}));
const hostBinding = vi.hoisted(() => ({ current: null as object | null }));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => hostBinding.current,
}));

vi.mock("@/stores/epics/canvas/store", () => ({
  useEpicCanvasStore: { getState: canvasMock },
}));

// The drop code now reaches the @-menu's modules, which subscribe to the real
// registry as they load: the registry stays real, and only `peek` is replaced.
vi.mock("@/lib/registries/epic-session-registry", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/registries/epic-session-registry")
    >();
  return {
    ...original,
    getOpenEpicRegistry: () => {
      const real = original.getOpenEpicRegistry();
      return new Proxy(real, {
        get: (target, key) => {
          if (key === "peek") return peekOpenEpicMock;
          const member: unknown = Reflect.get(target, key);
          if (typeof member !== "function") return member;
          return (...args: ReadonlyArray<unknown>): unknown =>
            Reflect.apply(member, target, args);
        },
      });
    },
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  epicTreeRecordForNodeId: epicTreeRecordMock,
}));

const NO_ARTIFACTS = { allIds: [], byId: {} };
/** A task that draws its whole list, which a sidebar artifact drag reads. */
const WHOLE_LIST = { pair: "state1" };
const NO_CHATS = { allIds: [], byId: {} };

const SCOPE = { epicId: "epic-1", viewTabId: "view-1" } as const;
const TARGET_HOST_ID = "host-1";
const TARGET: ComposerMentionDropBox = {
  hostId: TARGET_HOST_ID,
  chatId: null,
  mentionRoots: [],
};
const OTHER_HOST_TARGET: ComposerMentionDropBox = {
  hostId: "host-2",
  chatId: null,
  mentionRoots: [],
};

beforeEach(() => {
  peekOpenEpicMock.mockReset();
  epicTreeRecordMock.mockReset();
  canvasMock.mockReset();
  canvasMock.mockReturnValue({ canvasByTabId: {} });
  peekOpenEpicMock.mockReturnValue(null);
  hostBinding.current = null;
  // The dragged row's tab reads the handle the registry holds.
  const controller = getEpicSessionController();
  const readTabSnapshot = controller.readTabSnapshot.bind(controller);
  vi.spyOn(controller, "readTabSnapshot").mockImplementation(
    (epicId, tabId) => ({
      ...readTabSnapshot(epicId, tabId),
      handle: getOpenEpicRegistry().peek(epicId),
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function chatRecord(overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id: "bot-1",
    title: "Builder, renamed",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: "user-1",
    ownedByViewer: true,
    hostId: TARGET_HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    pendingMove: false,
    chatKind: "bot",
    ...overrides,
  };
}

function taskState(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
) {
  return {
    epic: { title: "Drag attachments" },
    snapshotLoaded: true,
    artifactRecordMode: WHOLE_LIST,
    artifacts: {
      allIds: artifacts.map((artifact) => artifact.id),
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
    },
    deletedArtifacts: NO_ARTIFACTS,
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  };
}

function holdTaskWith(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
): void {
  peekOpenEpicMock.mockReturnValue({
    store: { getState: () => taskState(chats, artifacts) },
  });
}

function holdTask(chats: ReadonlyArray<ChatProjection>): void {
  holdTaskWith(chats, []);
}

/**
 * The mention attachment the real @-menu provider registry offers for `chatId`
 * in a box of `currentChatId`, checking both root search and the Workers step.
 */
function pickerMentionFor(
  chats: ReadonlyArray<ChatProjection>,
  chatId: string,
  currentChatId: string | null,
): MentionAttachment | null {
  const state = taskState(chats, []);
  const epicTitle = taskMentionTitleFromRawTitle(state.epic.title);
  const { bots, threads, unlisted, workers } = taskBotMentionEntries({
    state,
    epicId: SCOPE.epicId,
    epicTitle,
    currentChatId,
    cloudOnly: { bots: [], threads: new Map() },
  });
  const targetId = `chat:${SCOPE.epicId}:${chatId}`;
  const titleQuery = Object.hasOwn(state.chats.byId, chatId)
    ? state.chats.byId[chatId].title
    : "";
  const baseContext: ComposerMentionProviderContext = {
    roots: [],
    query: titleQuery,
    limit: 50,
    workspaceEntries: [],
    epicEntries: [],
    currentEpicId: SCOPE.epicId,
    teamMembers: [],
    botEntries: bots,
    botPageEntries: null,
    threadEntries: threads,
    unlistedChatEntries: unlisted,
    workerEntries: workers,
    terminalEntries: [],
    browserTabEntries: [],
    epicAttachedRoots: new Set(),
    github: {
      pullRequests: EMPTY_GITHUB_SECTION_CONTEXT,
      issues: EMPTY_GITHUB_SECTION_CONTEXT,
      supported: false,
      now: 0,
    },
    recentPicks: new Map(),
    titleSearchRanks: new Map(),
    hostCount: 1,
  };
  const fromRoot = mentionProviderRegistry
    .rootEntries(baseContext)
    .entries.find((entry) => entry.id === targetId);
  const fromWorkers = mentionProviderRegistry
    .entries(
      {
        kind: "provider",
        providerId: "workers",
        stepId: "root",
        workspacePath: null,
      },
      { ...baseContext, query: "" },
    )
    .find((entry) => entry.id === targetId);
  const matched = fromRoot ?? fromWorkers;
  if (matched === undefined || matched.action.kind !== "complete") return null;
  return matched.action.mention;
}

describe("mentionAttachmentFromDragSource", () => {
  it("resolves sidebar nodes through the open Epic projection", () => {
    peekOpenEpicMock.mockReturnValue({
      store: {
        getState: () => ({
          epic: { title: "Drag attachments" },
          snapshotLoaded: true,
          artifactRecordMode: WHOLE_LIST,
          artifacts: NO_ARTIFACTS,
          deletedArtifacts: NO_ARTIFACTS,
          chats: NO_CHATS,
          chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
        }),
      },
    });
    epicTreeRecordMock.mockReturnValue({
      id: "spec-1",
      parentId: null,
      name: "Composer spec",
      type: "spec",
      status: null,
      hostId: TARGET_HOST_ID,
    });
    const source: EpicCanvasDragSourceData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      nodeId: "spec-1",
      ownerUserId: null,
      chatRow: false,
      rowKind: null,
      title: null,
      mentionOnly: false,
    };

    expect(mentionAttachmentFromDragSource(source, TARGET)).toMatchObject({
      contextType: "spec",
      path: "spec:epic-1/spec-1",
      label: "Composer spec",
      description: "Drag attachments",
    });
  });

  it("mentions an artifact row, card and tab served by another host than the box's chat", () => {
    holdTaskWith([], [artifactRecord({})]);
    epicTreeRecordMock.mockReturnValue({
      id: "ticket-1",
      parentId: null,
      name: "Fix checkout",
      type: "ticket",
      status: null,
      hostId: "host-2",
    });
    holdTab({
      id: "ticket-1",
      instanceId: "tab-1",
      type: "ticket",
      name: "Fix checkout",
      hostId: "host-2",
    });
    const sources: ReadonlyArray<EpicCanvasDragSourceData> = [
      {
        kind: SIDEBAR_NODE_DND_TYPE,
        ...SCOPE,
        hostId: "host-2",
        nodeId: "ticket-1",
        ownerUserId: null,
        chatRow: false,
        rowKind: null,
        title: null,
        mentionOnly: false,
      },
      {
        kind: CHAT_ARTIFACT_DND_TYPE,
        ...SCOPE,
        artifact: {
          id: "ticket-1",
          type: "ticket",
          name: "Fix checkout",
          hostId: "host-2",
        },
      },
      TAB_SOURCE,
    ];

    for (const source of sources) {
      expect(mentionAttachmentFromDragSource(source, TARGET)).toMatchObject({
        path: "ticket:epic-1/ticket-1",
        artifactId: "ticket-1",
        label: "Fix checkout",
      });
    }
  });

  it("mentions sidebar canvas and file artifacts", () => {
    peekOpenEpicMock.mockReturnValue({
      store: {
        getState: () => ({
          epic: { title: "Drag attachments" },
          snapshotLoaded: true,
          artifactRecordMode: WHOLE_LIST,
          artifacts: NO_ARTIFACTS,
          deletedArtifacts: NO_ARTIFACTS,
          chats: NO_CHATS,
          chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
        }),
      },
    });
    const source: EpicCanvasDragSourceData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      nodeId: "canvas-1",
      ownerUserId: null,
      chatRow: false,
      rowKind: null,
      title: null,
      mentionOnly: false,
    };

    epicTreeRecordMock.mockReturnValue({
      id: "canvas-1",
      parentId: null,
      name: "Checkout screens",
      type: "canvas",
      status: null,
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(source, TARGET)).toMatchObject({
      kind: "mention",
      contextType: "canvas",
      path: "canvas:epic-1/canvas-1",
      label: "Checkout screens",
    });

    epicTreeRecordMock.mockReturnValue({
      id: "file-1",
      parentId: null,
      name: "report.pdf",
      type: "file",
      status: null,
      hostId: TARGET_HOST_ID,
    });
    // A file artifact's contextType is distinct from "file", which already
    // means a workspace file path.
    expect(
      mentionAttachmentFromDragSource({ ...source, nodeId: "file-1" }, TARGET),
    ).toMatchObject({
      kind: "mention",
      contextType: "file-artifact",
      artifactType: "file",
      path: "file-artifact:epic-1/file-1",
      label: "report.pdf",
    });
  });

  it("rejects unavailable sidebar sessions and records", () => {
    const source: EpicCanvasDragSourceData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      nodeId: "missing",
      ownerUserId: null,
      chatRow: false,
      rowKind: null,
      title: null,
      mentionOnly: false,
    };

    expect(mentionAttachmentFromDragSource(source, TARGET)).toBeNull();

    peekOpenEpicMock.mockReturnValue({
      store: {
        getState: () => ({
          epic: { title: "Drag attachments" },
          snapshotLoaded: true,
          artifactRecordMode: WHOLE_LIST,
          artifacts: NO_ARTIFACTS,
          deletedArtifacts: NO_ARTIFACTS,
          chats: NO_CHATS,
          chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
        }),
      },
    });
    epicTreeRecordMock.mockReturnValue(null);
    expect(mentionAttachmentFromDragSource(source, TARGET)).toBeNull();
  });

  it("builds the existing file and folder mention shapes", () => {
    const fileSource: EpicCanvasDragSourceData = {
      kind: WORKSPACE_FILE_DND_TYPE,
      ...SCOPE,
      ref: {
        id: "file-tab",
        instanceId: "file-instance",
        type: "workspace-file",
        name: "button.tsx",
        hostId: "host-1",
        workspacePath: "/repo",
        filePath: "src/components/button.tsx",
      },
    };
    const folderSource: EpicCanvasDragSourceData = {
      kind: WORKSPACE_FOLDER_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      workspacePath: "D:\\repo",
      folderPath: "src/components/",
      name: "components",
    };

    expect(mentionAttachmentFromDragSource(fileSource, TARGET)).toEqual({
      kind: "mention",
      contextType: "file",
      path: "src/components/button.tsx",
      pathKind: "file",
      relPath: "src/components/button.tsx",
      absolutePath: "/repo/src/components/button.tsx",
      workspacePath: "/repo",
      hostId: "host-1",
      hostName: null,
      label: "button.tsx",
      description: "src/components",
    });
    expect(mentionAttachmentFromDragSource(folderSource, TARGET)).toEqual({
      kind: "mention",
      contextType: "folder",
      path: "src/components/",
      pathKind: "folder",
      relPath: "src/components/",
      absolutePath: "D:\\repo\\src\\components",
      workspacePath: "D:\\repo",
      hostId: TARGET_HOST_ID,
      hostName: null,
      label: "components",
      description: "src",
    });
    expect(
      mentionAttachmentFromDragSource(
        {
          ...fileSource,
          ref: {
            ...fileSource.ref,
            filePath: "../../etc/passwd",
          },
        },
        TARGET,
      ),
    ).toMatchObject({
      path: "etc/passwd",
      relPath: "etc/passwd",
      absolutePath: "/repo/etc/passwd",
    });
  });

  it("turns artifact and chat agent sources into entity mentions", () => {
    const artifactSource: EpicCanvasDragSourceData = {
      kind: CHAT_ARTIFACT_DND_TYPE,
      ...SCOPE,
      artifact: {
        id: "spec-1",
        type: "spec",
        name: "Composer spec",
        hostId: "host-1",
      },
    };
    holdTask([
      chatRecord({
        id: "agent-1",
        title: "Implementation agent",
        chatKind: undefined,
      }),
    ]);
    const agentSource: EpicCanvasDragSourceData = {
      kind: ACTIVE_AGENT_DND_TYPE,
      ...SCOPE,
      agent: {
        id: "agent-1",
        type: "chat",
        name: "Implementation agent",
        hostId: "host-1",
      },
    };

    expect(
      mentionAttachmentFromDragSource(artifactSource, TARGET),
    ).toMatchObject({
      contextType: "spec",
      path: "spec:epic-1/spec-1",
      epicId: "epic-1",
      artifactId: "spec-1",
      label: "Composer spec",
    });
    expect(mentionAttachmentFromDragSource(agentSource, TARGET)).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/agent-1",
      epicId: "epic-1",
      chatId: "agent-1",
      terminalAgentId: null,
      label: "Implementation agent",
    });
  });

  it("accepts individual Git files but rejects bundles, pull request diffs and terminal sessions", () => {
    const gitFileTile: GitDiffTileRef = {
      id: "git-file",
      instanceId: "git-file-instance",
      type: "git-diff",
      name: "app.ts · Changes",
      hostId: "host-1",
      repositoryContext: null,
      diff: {
        kind: "file",
        runningDir: "/repo",
        filePath: "src/app.ts",
        stage: "unstaged",
      },
      view: { collapsedFilePaths: [] },
    };
    const gitFileSource: EpicCanvasDragSourceData = {
      kind: DIFF_TILE_DND_TYPE,
      ...SCOPE,
      tile: gitFileTile,
    };
    const bundleSource: EpicCanvasDragSourceData = {
      kind: DIFF_TILE_DND_TYPE,
      ...SCOPE,
      tile: {
        ...gitFileTile,
        diff: {
          kind: "bundle",
          runningDir: "/repo",
          bundleGroup: "changes",
        },
      },
    };
    const prSource: EpicCanvasDragSourceData = {
      kind: DIFF_TILE_DND_TYPE,
      ...SCOPE,
      tile: makePrDiffTile({
        hostId: "host-1",
        githubHost: "github.com",
        owner: "acme",
        repo: "widgets",
        prNumber: 7,
      }),
    };
    const terminalSource: EpicCanvasDragSourceData = {
      kind: TERMINAL_TILE_DND_TYPE,
      ...SCOPE,
      tile: {
        id: "terminal-1",
        instanceId: "terminal-instance",
        type: "terminal",
        name: "Terminal",
        titleSource: "default",
        hostId: "host-1",
        cwd: "/repo",
      },
    };
    const simulatorSource: EpicCanvasDragSourceData = {
      kind: SIMULATOR_TILE_DND_TYPE,
      ...SCOPE,
      tile: makeSimulatorTileRef({
        hostId: "host-1",
        simulatorId: "udid-1",
        platform: "ios",
        name: "iPhone 16",
        instanceKey: "udid-1",
      }),
    };

    expect(
      mentionAttachmentFromDragSource(gitFileSource, TARGET),
    ).toMatchObject({
      contextType: "file",
      path: "src/app.ts",
      label: "app.ts",
    });
    expect(mentionAttachmentFromDragSource(bundleSource, TARGET)).toBeNull();
    expect(mentionAttachmentFromDragSource(prSource, TARGET)).toBeNull();
    expect(mentionAttachmentFromDragSource(terminalSource, TARGET)).toBeNull();
    expect(mentionAttachmentFromDragSource(simulatorSource, TARGET)).toBeNull();
  });

  it("rejects host-local paths from a different host", () => {
    const fileSource: EpicCanvasDragSourceData = {
      kind: WORKSPACE_FILE_DND_TYPE,
      ...SCOPE,
      ref: {
        id: "file-tab",
        instanceId: "file-instance",
        type: "workspace-file",
        name: "app.ts",
        hostId: "host-2",
        workspacePath: "/repo",
        filePath: "src/app.ts",
      },
    };

    expect(mentionAttachmentFromDragSource(fileSource, TARGET)).toBeNull();
  });
});

describe("mentionAttachmentFromDragSource for a chat's changed file", () => {
  const CHAT = { hostId: TARGET_HOST_ID, chatId: "bot-1" };
  const FILE_PATH = "/repo/packages/app/src/a.ts";
  const BOX: ComposerMentionDropBox = { ...TARGET, mentionRoots: ["/repo"] };
  const CUMULATIVE = makeSnapshotCumulativeDiffTile({
    ...CHAT,
    filePath: FILE_PATH,
  });

  function mentionOf(tile: SnapshotDiffTileRef, box: ComposerMentionDropBox) {
    return mentionAttachmentFromDragSource(
      { kind: DIFF_TILE_DND_TYPE, ...SCOPE, tile },
      box,
    );
  }

  const MENTION_FROM_REPO = {
    contextType: "file",
    workspacePath: "/repo",
    relPath: "packages/app/src/a.ts",
    label: "a.ts",
  };

  it.each([
    makeSnapshotSegmentDiffTile({
      ...CHAT,
      sourceBlockIds: ["file-1"],
      filePath: FILE_PATH,
      beforeHash: "h0",
      afterHash: "h1",
    }),
    CUMULATIVE,
  ])(
    "mentions the file of a $diff.kind diff by its path in the box's folder",
    (tile) => {
      expect(mentionOf(tile, BOX)).toMatchObject(MENTION_FROM_REPO);
    },
  );

  it("takes the most specific of the box's folders", () => {
    expect(
      mentionOf(CUMULATIVE, {
        ...TARGET,
        mentionRoots: ["/repo", "/repo/packages/app"],
      }),
    ).toMatchObject({
      workspacePath: "/repo/packages/app",
      relPath: "src/a.ts",
    });
  });

  it("goes by the computer of the chat, not the one the diff is read on", () => {
    const readElsewhere = makeSnapshotCumulativeDiffTile({
      ...CHAT,
      hostId: "host-2",
      filePath: FILE_PATH,
    });

    expect(
      mentionOf(withSnapshotDiffChatHost(readElsewhere, TARGET_HOST_ID), BOX),
    ).toMatchObject(MENTION_FROM_REPO);
  });

  it.each([
    {
      what: "a file outside the box's folders",
      tile: makeSnapshotCumulativeDiffTile({
        ...CHAT,
        filePath: "/elsewhere/a.ts",
      }),
    },
    {
      what: "a relative path, which names no folder",
      tile: makeSnapshotCumulativeDiffTile({
        ...CHAT,
        filePath: "packages/app/src/a.ts",
      }),
    },
    {
      what: "a file on another computer",
      tile: makeSnapshotCumulativeDiffTile({
        ...CHAT,
        hostId: "host-2",
        filePath: FILE_PATH,
      }),
    },
    {
      what: "a published copy of another computer's chat",
      tile: withSnapshotDiffChatHost(CUMULATIVE, "host-2"),
    },
    {
      what: "a diff of many files",
      tile: makeSnapshotCumulativeBundleDiffTile({
        ...CHAT,
        filePaths: [FILE_PATH],
      }),
    },
    {
      what: "an artifact's diff",
      tile: makeSnapshotHashDiffTile({
        ...CHAT,
        filePath: FILE_PATH,
        beforeHash: "h0",
        afterHash: "h1",
        title: "Auth Spec",
      }),
    },
  ])("mentions nothing for $what", ({ tile }) => {
    expect(mentionOf(tile, BOX)).toBeNull();
  });
});

describe("mentionAttachmentFromDragSource for a task panel row", () => {
  const PANEL_SOURCE: EpicCanvasSidebarNodeDragData = {
    kind: SIDEBAR_NODE_DND_TYPE,
    ...SCOPE,
    hostId: TARGET_HOST_ID,
    nodeId: "bot-1",
    ownerUserId: "user-1",
    chatRow: true,
    rowKind: "bot",
    title: null,
    mentionOnly: true,
  };

  it("mentions the same chat under its current title, matching the picker", () => {
    const chat = chatRecord({ title: "Builder, renamed" });
    holdTask([chat]);
    const expected = pickerMentionFor([chat], "bot-1", null);
    expect(expected).not.toBeNull();
    expect(mentionAttachmentFromDragSource(PANEL_SOURCE, TARGET)).toEqual(
      expected,
    );
    expect(chatMentionRefusal(PANEL_SOURCE, TARGET)).toBeNull();
  });

  it.each([
    [
      "another owner under the same id",
      { userId: "user-2", title: "Different agent" },
    ],
    [
      "another host under the same id",
      { hostId: "host-2", title: "Different agent" },
    ],
    [
      "another owner and host under the same id",
      { userId: "user-2", hostId: "host-2", title: "Different agent" },
    ],
  ] as const)(
    "inserts nothing and shows no refusal when replaced mid-drag by %s",
    (_label, overrides) => {
      holdTask([chatRecord(overrides)]);
      expect(mentionAttachmentFromDragSource(PANEL_SOURCE, TARGET)).toBeNull();
      expect(chatMentionRefusal(PANEL_SOURCE, TARGET)).toBeNull();
      expect(
        chatMentionRefusal(PANEL_SOURCE, {
          hostId: TARGET_HOST_ID,
          chatId: "bot-1",
          mentionRoots: [],
        }),
      ).toBeNull();
    },
  );

  it.each([
    [
      "record ownedByViewer: false",
      { ownedByViewer: false },
      PANEL_SOURCE,
      TARGET,
    ],
    [
      "chat on host-2 dropped on host-1 box",
      { hostId: "host-2" },
      { ...PANEL_SOURCE, hostId: "host-2" },
      TARGET,
    ],
    [
      "chat on host-1 dropped on host-2 box",
      { hostId: TARGET_HOST_ID },
      PANEL_SOURCE,
      OTHER_HOST_TARGET,
    ],
    ["legacy record with hostId: null", { hostId: null }, PANEL_SOURCE, TARGET],
    ["legacy record with userId: null", { userId: null }, PANEL_SOURCE, TARGET],
    ["record with no chatKind", { chatKind: undefined }, PANEL_SOURCE, TARGET],
  ] as const)(
    "mentions like the real picker for %s",
    (_label, overrides, source, targetBox) => {
      const chat = chatRecord(overrides);
      holdTask([chat]);
      const expected = pickerMentionFor([chat], "bot-1", targetBox.chatId);
      expect(expected).not.toBeNull();
      expect(mentionAttachmentFromDragSource(source, targetBox)).toEqual(
        expected,
      );
      expect(chatMentionRefusal(source, targetBox)).toBeNull();
    },
  );

  it("mentions nothing and gives no refusal once the chat is deleted", () => {
    holdTask([]);
    expect(mentionAttachmentFromDragSource(PANEL_SOURCE, TARGET)).toBeNull();
    expect(chatMentionRefusal(PANEL_SOURCE, TARGET)).toBeNull();
  });

  it("still mentions an archived chat, matching the picker", () => {
    const chat = chatRecord({ archivedAt: 5 });
    holdTask([chat]);
    const expected = pickerMentionFor([chat], "bot-1", null);
    expect(expected).not.toBeNull();
    expect(mentionAttachmentFromDragSource(PANEL_SOURCE, TARGET)).toEqual(
      expected,
    );
  });
});

function holdTab(ref: object): void {
  canvasMock.mockReturnValue({
    canvasByTabId: {
      [SCOPE.viewTabId]: { tilesByInstanceId: { "tab-1": ref } },
    },
  });
}

const TAB_SOURCE: EpicCanvasDragSourceData = {
  kind: ARTIFACT_TAB_DND_TYPE,
  ...SCOPE,
  sourceGroupId: "group-1",
  tabId: "tab-1",
  isPreview: false,
};

function artifactRecord(
  overrides: Partial<ArtifactProjection>,
): ArtifactProjection {
  return {
    id: "ticket-1",
    kind: "ticket",
    title: "Fix checkout",
    folderName: "ticket-1",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: 1,
    createdManually: false,
    ...overrides,
  };
}

describe("mentionAttachmentFromDragSource for a canvas tab", () => {
  it("mentions the chat a chat tab shows, named as the @-menu names it", () => {
    holdTask([chatRecord({ id: "bot-1" })]);
    holdTab({
      id: "bot-1",
      instanceId: "tab-1",
      type: "chat",
      name: "tab name",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toMatchObject({
      contextType: "chat",
      path: "chat:epic-1/bot-1",
      chatId: "bot-1",
      label: "Builder, renamed",
    });
  });

  it("mentions the artifact an artifact tab shows, with the status the store holds", () => {
    holdTaskWith([], [artifactRecord({ status: 1 })]);
    holdTab({
      id: "ticket-1",
      instanceId: "tab-1",
      type: "ticket",
      name: "tab name",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toMatchObject({
      contextType: "ticket",
      path: "ticket:epic-1/ticket-1",
      artifactId: "ticket-1",
      artifactType: "ticket",
      label: "Fix checkout",
      status: 1,
    });
  });

  it("keeps the tab's own name for an artifact the store does not hold", () => {
    holdTask([]);
    holdTab({
      id: "ticket-9",
      instanceId: "tab-1",
      type: "ticket",
      name: "Unloaded ticket",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toMatchObject({
      artifactId: "ticket-9",
      label: "Unloaded ticket",
    });
  });

  it("refuses a terminal tab, a browser tab and a tab with no tile", () => {
    holdTask([]);
    holdTab({
      id: "terminal-1",
      instanceId: "tab-1",
      type: "terminal",
      name: "Terminal",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
    holdTab({
      id: "browser-1",
      instanceId: "tab-1",
      type: "browser",
      name: "Docs",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
    canvasMock.mockReturnValue({ canvasByTabId: {} });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
  });

  it("refuses a chat tab of another host", () => {
    holdTask([chatRecord({ id: "bot-1" })]);
    holdTab({
      id: "bot-1",
      instanceId: "tab-1",
      type: "chat",
      name: "Builder",
      hostId: "host-2",
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
  });

  it("refuses the box's own chat's tab", () => {
    holdTask([chatRecord({ id: "bot-1" })]);
    holdTab({
      id: "bot-1",
      instanceId: "tab-1",
      type: "chat",
      name: "Builder",
      hostId: TARGET_HOST_ID,
    });
    expect(
      mentionAttachmentFromDragSource(TAB_SOURCE, {
        hostId: TARGET_HOST_ID,
        chatId: "bot-1",
        mentionRoots: [],
      }),
    ).toBeNull();
  });
});

describe("mentionAttachmentFromDragSource for chats, as the @-menu offers them", () => {
  const EPIC_TITLE = taskMentionTitleFromRawTitle("Drag attachments");
  const BOT = chatRecord({ id: "bot-1", title: "Builder", createdAt: 1 });
  const THREAD = chatRecord({
    id: "thread-1",
    title: "Fix login",
    chatKind: "thread",
    threadOf: "bot-1",
    createdAt: 2,
  });
  const WORKER = chatRecord({
    id: "worker-1",
    title: "Release reviewer",
    chatKind: "agent",
    parentId: "bot-1",
    createdAt: 3,
  });
  const ALL = [BOT, THREAD, WORKER];

  function panelRow(chatId: string): EpicCanvasSidebarNodeDragData {
    return {
      kind: SIDEBAR_NODE_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      nodeId: chatId,
      ownerUserId: "user-1",
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: true,
    };
  }

  function boxOf(chatId: string | null): ComposerMentionDropBox {
    return { hostId: TARGET_HOST_ID, chatId, mentionRoots: [] };
  }

  function menuEntries() {
    const state = taskState(ALL, []);
    return taskBotMentionEntries({
      state,
      epicId: "epic-1",
      epicTitle: EPIC_TITLE,
      currentChatId: null,
      cloudOnly: { bots: [], threads: new Map() },
    });
  }

  it("names a bot row as the Bots category does", () => {
    holdTask(ALL);
    const entry = menuEntries().bots.find((row) => row.chatId === "bot-1");
    expect(entry).toBeDefined();
    expect(
      mentionAttachmentFromDragSource(panelRow("bot-1"), boxOf(null)),
    ).toMatchObject({
      chatId: "bot-1",
      label: entry?.label,
      description: entry?.description,
    });
  });

  it("names a thread row as the Threads category does, under its bot", () => {
    holdTask(ALL);
    const entry = menuEntries().threads.find(
      (row) => row.chatId === "thread-1",
    );
    expect(entry).toBeDefined();
    expect(
      mentionAttachmentFromDragSource(panelRow("thread-1"), boxOf(null)),
    ).toMatchObject({
      chatId: "thread-1",
      label: entry?.label,
      description: entry?.description,
    });
  });

  it("names a dragged worker as the Workers category does", () => {
    holdTask(ALL);
    const entry = menuEntries().workers.find(
      (row) => row.chatId === "worker-1",
    );
    expect(entry).toBeDefined();
    expect(
      mentionAttachmentFromDragSource(
        {
          kind: ACTIVE_AGENT_DND_TYPE,
          ...SCOPE,
          agent: {
            id: "worker-1",
            type: "chat",
            name: "as dragged",
            hostId: TARGET_HOST_ID,
          },
        },
        boxOf(null),
      ),
    ).toMatchObject({
      chatId: "worker-1",
      label: entry?.label,
      description: entry?.description,
    });
  });

  it("refuses a bot or thread dropped on its own box with the menu's name, and the picker omits it too", () => {
    holdTask(ALL);
    expect(pickerMentionFor(ALL, "bot-1", "bot-1")).toBeNull();
    expect(
      mentionAttachmentFromDragSource(panelRow("bot-1"), boxOf("bot-1")),
    ).toBeNull();
    expect(chatMentionRefusal(panelRow("bot-1"), boxOf("bot-1"))).toBe(
      "Can't mention Builder in its own conversation",
    );
  });

  it("mentions its parent bot while still refusing self-mentions", () => {
    holdTask(ALL);
    for (const targetChatId of ["thread-1", "worker-1"]) {
      const expected = pickerMentionFor(ALL, "bot-1", targetChatId);
      expect(expected).not.toBeNull();
      expect(
        mentionAttachmentFromDragSource(panelRow("bot-1"), boxOf(targetChatId)),
      ).toEqual(expected);
      expect(
        chatMentionRefusal(panelRow("bot-1"), boxOf(targetChatId)),
      ).toBeNull();
    }
    expect(pickerMentionFor(ALL, "thread-1", "thread-1")).toBeNull();
    expect(
      mentionAttachmentFromDragSource(panelRow("thread-1"), boxOf("thread-1")),
    ).toBeNull();
    expect(chatMentionRefusal(panelRow("thread-1"), boxOf("thread-1"))).toBe(
      "Can't mention Fix login in its own conversation",
    );
  });

  it("takes a thread dropped on its bot's box, and a bot dropped on another bot's box", () => {
    const other = chatRecord({ id: "bot-2", title: "Planner", createdAt: 4 });
    holdTask([...ALL, other]);
    expect(
      mentionAttachmentFromDragSource(panelRow("thread-1"), boxOf("bot-1")),
    ).toMatchObject({ chatId: "thread-1" });
    expect(chatMentionRefusal(panelRow("thread-1"), boxOf("bot-1"))).toBeNull();
    expect(
      mentionAttachmentFromDragSource(panelRow("bot-2"), boxOf("bot-1")),
    ).toMatchObject({ chatId: "bot-2" });
    expect(chatMentionRefusal(panelRow("bot-2"), boxOf("bot-1"))).toBeNull();
  });

  it("gives no refusal for an artifact row or a canvas tab", () => {
    holdTask(ALL);
    expect(
      chatMentionRefusal(
        {
          ...panelRow("bot-1"),
          chatRow: false,
          rowKind: null,
          title: null,
          mentionOnly: false,
        },
        boxOf("bot-1"),
      ),
    ).toBeNull();
    expect(chatMentionRefusal(TAB_SOURCE, boxOf("bot-1"))).toBeNull();
  });

  it("refuses a chat-tree row of the box's own chat, and takes one of another chat", () => {
    holdTask(ALL);
    epicTreeRecordMock.mockReturnValue({
      id: "worker-1",
      parentId: "bot-1",
      name: "Release reviewer",
      type: "chat",
      status: null,
      hostId: TARGET_HOST_ID,
    });
    const row: EpicCanvasDragSourceData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      ...SCOPE,
      hostId: TARGET_HOST_ID,
      nodeId: "worker-1",
      ownerUserId: "user-1",
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: true,
    };
    expect(mentionAttachmentFromDragSource(row, boxOf("worker-1"))).toBeNull();
    expect(
      mentionAttachmentFromDragSource(row, boxOf("thread-1")),
    ).toMatchObject({ chatId: "worker-1", label: "Release reviewer" });
  });
});

describe("mentionAttachmentFromDragSource for a workspace file's tab", () => {
  const FILE_REF: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof WORKSPACE_FILE_DND_TYPE }
  >["ref"] = {
    id: "file-tab",
    instanceId: "tab-1",
    type: "workspace-file",
    name: "app.ts",
    hostId: TARGET_HOST_ID,
    workspacePath: "/repo",
    filePath: "src/app.ts",
  };
  const ROW_SOURCE: EpicCanvasDragSourceData = {
    kind: WORKSPACE_FILE_DND_TYPE,
    ...SCOPE,
    ref: { ...FILE_REF, instanceId: "file-instance" },
  };

  it("gives the path mention the file's row in the Files panel gives", () => {
    holdTask([]);
    holdTab(FILE_REF);
    hostBinding.current = {
      directory: {
        findById: (hostId: string) =>
          hostId === TARGET_HOST_ID ? { label: "Ava's Mac" } : undefined,
      },
    };
    const fromRow = mentionAttachmentFromDragSource(ROW_SOURCE, TARGET);
    expect(fromRow).toMatchObject({
      contextType: "file",
      path: "src/app.ts",
      hostId: TARGET_HOST_ID,
      hostName: "Ava's Mac",
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toEqual(
      fromRow,
    );
  });

  it("refuses a file tab of another host", () => {
    holdTask([]);
    holdTab({ ...FILE_REF, hostId: "host-2" });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
  });

  it("refuses a pull-request tab and a published chat's tab", () => {
    holdTask([]);
    holdTab({
      id: "pr-1",
      instanceId: "tab-1",
      type: "pr-detail",
      name: "Fix login",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
    holdTab({
      id: "published-1",
      instanceId: "tab-1",
      type: "published-chat",
      name: "Shared chat",
      hostId: TARGET_HOST_ID,
    });
    expect(mentionAttachmentFromDragSource(TAB_SOURCE, TARGET)).toBeNull();
  });
});

describe("isOwnChatTab", () => {
  const CHAT_TAB = {
    id: "bot-1",
    instanceId: "tab-1",
    type: "chat",
    name: "Builder",
    hostId: TARGET_HOST_ID,
  };

  it("is true for the tab of the box's own chat", () => {
    holdTab(CHAT_TAB);
    expect(
      isOwnChatTab(TAB_SOURCE, {
        hostId: TARGET_HOST_ID,
        chatId: "bot-1",
        mentionRoots: [],
      }),
    ).toBe(true);
  });

  it("is false for another chat's tab, a box with no chat, a non-chat tab and a row", () => {
    holdTab(CHAT_TAB);
    expect(
      isOwnChatTab(TAB_SOURCE, {
        hostId: TARGET_HOST_ID,
        chatId: "bot-2",
        mentionRoots: [],
      }),
    ).toBe(false);
    expect(isOwnChatTab(TAB_SOURCE, TARGET)).toBe(false);
    holdTab({ ...CHAT_TAB, type: "ticket" });
    expect(
      isOwnChatTab(TAB_SOURCE, {
        hostId: TARGET_HOST_ID,
        chatId: "bot-1",
        mentionRoots: [],
      }),
    ).toBe(false);
    expect(
      isOwnChatTab(
        {
          kind: SIDEBAR_NODE_DND_TYPE,
          ...SCOPE,
          hostId: TARGET_HOST_ID,
          nodeId: "bot-1",
          ownerUserId: "user-1",
          chatRow: true,
          rowKind: "bot",
          title: null,
          mentionOnly: true,
        },
        { hostId: TARGET_HOST_ID, chatId: "bot-1", mentionRoots: [] },
      ),
    ).toBe(false);
  });
});

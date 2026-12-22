import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  peekChatLinkTile,
  type ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
import {
  createFileReadHostClient,
  readsOfFiles,
  type DocumentAtPath,
  type FileRead,
} from "@/components/chat/__tests__/file-read-host-client";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import {
  ChatFileLinkDragContext,
  type ChatFileLinkDrag,
} from "@/components/chat/use-file-link-drag-source";
import { DocumentTaskContext } from "@/components/courier/__tests__/courier-documents-list-test-context";
import {
  DOCUMENT_HOST_ID,
  DOCUMENT_TASK_ID,
  documentArtifact,
  openDocumentTask,
  type DocumentTaskSession,
} from "@/components/courier/__tests__/courier-documents-list-test-data";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import {
  CHAT_ARTIFACT_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
} from "@/markdown/links/markdown-link-context";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const pointer = vi.hoisted(() => ({ coarse: false }));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => pointer.coarse,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => undefined,
  useRouter: () => null,
}));

const TASK_FOLDER = `/Users/me/.traycer/epics/${DOCUMENT_TASK_ID}`;

function artifactPath(folder: string): string {
  return `${TASK_FOLDER}/artifacts/${folder}/index.md`;
}

const OTHER_TASK_DOCUMENT =
  "/Users/me/.traycer/epics/another-task/artifacts/report/index.md";

const DOCUMENT_CHIP = `[the report](${artifactPath("report")})`;
const FILE_LINK = "[the app](/repo/src/app.ts:12:3)";
const RELATIVE_FILE_LINK = "[the app](src/app.ts:12:3)";
const SPEC_CHIP = `<traycer-spec epicId="${DOCUMENT_TASK_ID}" specId="report">the report spec</traycer-spec>`;

function documentsAt(
  documents: ReadonlyArray<readonly [path: string, artifactId: string]>,
): DocumentAtPath {
  const byPath = new Map(documents);
  return (filePath) => {
    const artifactId = byPath.get(filePath);
    return artifactId === undefined ? null : { artifactId, kind: "spec" };
  };
}

/** What a chat's computer holds, and what the chat knows of it. */
interface ChatComputer {
  readonly read: FileRead;
  readonly documentAt: DocumentAtPath;
  readonly workspaceRoots: ReadonlyArray<string>;
  /** Known to be unreachable, so a click asks it nothing about a file. */
  readonly outOfReach: boolean;
}

/** Holds `src/app.ts` and knows the task's report. */
const COMPUTER: ChatComputer = {
  read: readsOfFiles(["/repo/src/app.ts"]),
  documentAt: documentsAt([
    [artifactPath("report"), "report"],
    [OTHER_TASK_DOCUMENT, "report"],
  ]),
  workspaceRoots: ["/repo"],
  outOfReach: false,
};

/** A chat on `computer`, finding what its links open as a click would. */
function chatOn(
  computer: ChatComputer,
  session: DocumentTaskSession,
  queryClient: QueryClient,
  onFound: (tile: EpicCanvasTileRef | null) => void,
): ChatFileLinkDrag {
  const client = createFileReadHostClient(
    DOCUMENT_HOST_ID,
    computer.read,
    computer.documentAt,
  );
  const deps: ChatLinkPolicyDeps = {
    tabId: session.tabId,
    hostId: DOCUMENT_HOST_ID,
    workspaceRoots: computer.workspaceRoots,
    activeHostId: DOCUMENT_HOST_ID,
    openEpicId: DOCUMENT_TASK_ID,
    epicHandle: session.handle,
    queryClient,
    client,
    workspaceClient: client,
    computerOutOfReach: computer.outOfReach,
    navigate: vi.fn(),
    openTile: vi.fn(),
    peek: false,
  };
  return {
    epicId: DOCUMENT_TASK_ID,
    viewTabId: session.tabId,
    peekTile: (link, found) =>
      peekChatLinkTile(deps, link, (tile) => {
        onFound(tile);
        found(tile);
      }),
  };
}

/**
 * A reply in the chat of a task holding one spec, "Report". `null` renders it
 * outside a chat.
 */
function renderReply(markdown: string, computer: ChatComputer | null) {
  const session = openDocumentTask([
    documentArtifact("report", "spec", "Report"),
  ]);
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  const openFileLink = vi.fn<MarkdownLinkPolicy["openFileLink"]>(() => true);
  const found = vi.fn<(tile: EpicCanvasTileRef | null) => void>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  /** A chat of this task on `next`, as the provider makes one. */
  const chatOnComputer = (next: ChatComputer) =>
    chatOn(next, session, queryClient, found);
  const chat = computer === null ? null : chatOnComputer(computer);
  const reply = (text: string, drag: ChatFileLinkDrag | null) => (
    <QueryClientProvider client={queryClient}>
      <DragSurface onDrag={onDrag}>
        <DocumentTaskContext session={session}>
          <MarkdownLinkContext.Provider
            value={{ openFileLink, supersedePendingFileLink: () => undefined }}
          >
            <ChatFileLinkDragContext.Provider value={drag}>
              <AgentReferenceMarkdown
                isStreaming={false}
                markdown={text}
                proseSize="compact"
                quotable={false}
                components={null}
              />
            </ChatFileLinkDragContext.Provider>
          </MarkdownLinkContext.Provider>
        </DocumentTaskContext>
      </DragSurface>
    </QueryClientProvider>
  );
  const view = render(reply(markdown, chat));
  /** Draws the reply again, as its text or what its chat reaches changes. */
  const redraw = (text: string, drag: ChatFileLinkDrag | null) =>
    view.rerender(reply(text, drag));
  return {
    view,
    session,
    onDrag,
    openFileLink,
    found,
    queryClient,
    chat,
    chatOnComputer,
    redraw,
  };
}

/** Resolves once all but `unanswered` of the reads asked are acted on. */
async function answersDrawn(
  queryClient: QueryClient,
  unanswered: number,
): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(unanswered));
  // The lookup goes on once a read settles; take a turn behind it.
  await act(
    () => new Promise<void>((resolve) => notifyManager.schedule(resolve)),
  );
}

/** Puts the pointer on a link and waits for the computer to make it draggable. */
async function pointUntilDraggable(link: HTMLElement): Promise<void> {
  await userEvent.hover(link);
  await waitFor(() => expect(link.classList).toContain("cursor-grab"));
}

beforeEach(() => {
  pointer.coarse = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("dragging a file link out of a chat reply", () => {
  it("asks the chat's computer only once the pointer is over the link", async () => {
    const read = vi.fn(COMPUTER.read);
    const { queryClient } = renderReply(FILE_LINK, { ...COMPUTER, read });
    const link = screen.getByRole("link", { name: "the app" });
    expect(queryClient.isFetching()).toBe(0);
    expect(read).not.toHaveBeenCalled();

    await userEvent.hover(link);
    await answersDrawn(queryClient, 0);

    // The path itself, and the `index.md` it would name as a folder.
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("asks nothing on a touch pointer, which cannot drag", async () => {
    pointer.coarse = true;
    const read = vi.fn(COMPUTER.read);
    const { queryClient } = renderReply(FILE_LINK, { ...COMPUTER, read });
    const link = screen.getByRole("link", { name: "the app" });

    await userEvent.hover(link);

    expect(queryClient.isFetching()).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(link.classList).not.toContain("cursor-grab");
  });

  it.each([
    {
      link: "naming a line",
      markdown: FILE_LINK,
      filePath: "src/app.ts",
      reveal: { line: 12, col: 3 },
    },
    {
      link: "naming no line",
      markdown: "[the app](/repo/README.md)",
      filePath: "README.md",
      reveal: undefined,
    },
  ])(
    "drags the file a link $link opens, once the computer has it",
    async ({ markdown, filePath, reveal }) => {
      const read = vi.fn(readsOfFiles([`/repo/${filePath}`]));
      const { session, onDrag } = renderReply(markdown, { ...COMPUTER, read });
      const link = screen.getByRole("link", { name: "the app" });

      await pointUntilDraggable(link);
      // Or the browser's drag of the link takes the pointer from this one.
      expect(link.getAttribute("draggable")).toBe("false");
      dragWithMouse(link, document.body);

      expect(read).toHaveBeenCalledWith({
        workspacePath: "/repo",
        filePath,
        maxBytes: 1,
      });
      expect(onDrag.mock.calls).toMatchObject([
        [
          {
            kind: WORKSPACE_FILE_DND_TYPE,
            epicId: DOCUMENT_TASK_ID,
            viewTabId: session.tabId,
            ref: {
              hostId: DOCUMENT_HOST_ID,
              workspacePath: "/repo",
              filePath,
            },
            reveal,
          },
        ],
      ]);
    },
  );

  it.each([
    {
      computer: "that has no such file",
      override: { read: readsOfFiles([]) },
    },
    {
      computer: "that cannot read it",
      override: { read: () => Promise.reject(new Error("unreadable")) },
    },
  ])(
    // A click opens an absolute path whatever the computer says about it.
    "drags an absolute path on a computer $computer, as its click opens it",
    async ({ override }) => {
      const { onDrag } = renderReply(FILE_LINK, { ...COMPUTER, ...override });
      const link = screen.getByRole("link", { name: "the app" });

      await pointUntilDraggable(link);
      dragWithMouse(link, document.body);

      expect(onDrag.mock.calls).toMatchObject([
        [{ ref: { workspacePath: "/repo", filePath: "src/app.ts" } }],
      ]);
    },
  );

  it("drags the file of an unreachable computer without asking it, as its click opens it", async () => {
    const read = vi.fn(COMPUTER.read);
    const { onDrag } = renderReply(RELATIVE_FILE_LINK, {
      ...COMPUTER,
      read,
      outOfReach: true,
    });
    const link = screen.getByRole("link", { name: "the app" });

    await pointUntilDraggable(link);
    dragWithMouse(link, document.body);

    expect(read).not.toHaveBeenCalled();
    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: WORKSPACE_FILE_DND_TYPE,
          ref: { workspacePath: "/repo", filePath: "src/app.ts" },
          reveal: { line: 12, col: 3 },
        },
      ],
    ]);
  });

  it.each([
    {
      earlier: "has the file",
      answer: () => Promise.resolve("x"),
      from: "/repo",
    },
    {
      earlier: "lacks it",
      answer: () => Promise.resolve(null),
      from: "/other",
    },
    {
      earlier: "cannot be read",
      answer: () => Promise.reject(new Error("unreadable")),
      from: "/other",
    },
  ])(
    "waits for an earlier folder that $earlier before it drags",
    async ({ answer, from }) => {
      const earlier = Promise.withResolvers<void>();
      const laterFolder = readsOfFiles(["/other/src/app.ts"]);
      const read: FileRead = async (request) => {
        if (
          request.workspacePath !== "/repo" ||
          request.filePath !== "src/app.ts"
        ) {
          return laterFolder(request);
        }
        await earlier.promise;
        return answer();
      };
      const { onDrag, queryClient } = renderReply("[the app](src/app.ts)", {
        ...COMPUTER,
        read,
        workspaceRoots: ["/repo", "/other"],
      });
      const link = screen.getByRole("link", { name: "the app" });

      await userEvent.hover(link);
      // All but the earlier folder's answer are in, the later file included.
      await answersDrawn(queryClient, 1);
      expect(link.classList).not.toContain("cursor-grab");

      earlier.resolve();
      await waitFor(() => expect(link.classList).toContain("cursor-grab"));
      dragWithMouse(link, document.body);

      expect(onDrag.mock.calls).toMatchObject([
        [{ ref: { workspacePath: from, filePath: "src/app.ts" } }],
      ]);
    },
  );

  it("drags the index.md of a folder linked without a slash", async () => {
    const { onDrag } = renderReply("[the folder](/repo/src/components)", {
      ...COMPUTER,
      read: readsOfFiles(["/repo/src/components/index.md"]),
    });
    const link = screen.getByRole("link", { name: "the folder" });

    await pointUntilDraggable(link);
    dragWithMouse(link, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [{ ref: { filePath: "src/components/index.md" } }],
    ]);
  });

  it.each([
    { computer: "that has no such file", read: readsOfFiles([]) },
    {
      computer: "that cannot read it",
      read: () => Promise.reject(new Error("unreadable")),
    },
  ])(
    "leaves a relative path on a computer $computer to the click alone",
    async ({ read }) => {
      const { onDrag, openFileLink, queryClient } = renderReply(
        RELATIVE_FILE_LINK,
        { ...COMPUTER, read },
      );
      const link = screen.getByRole("link", { name: "the app" });

      await userEvent.hover(link);
      await answersDrawn(queryClient, 0);
      dragWithMouse(link, document.body);

      expect(onDrag).not.toHaveBeenCalled();
      expect(link.classList).not.toContain("cursor-grab");
      expect(link.getAttribute("draggable")).toBeNull();
      fireEvent.click(link);
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it("stops dragging a file that is gone when it is pointed at again", async () => {
    let present = true;
    const { onDrag, queryClient } = renderReply(RELATIVE_FILE_LINK, {
      ...COMPUTER,
      read: () => Promise.resolve(present ? "x" : null),
    });
    const link = screen.getByRole("link", { name: "the app" });
    const user = userEvent.setup();
    await user.hover(link);
    await waitFor(() => expect(link.classList).toContain("cursor-grab"));
    await user.unhover(link);

    present = false;
    // A click keeps a found file for five seconds; this is a later visit.
    queryClient.clear();
    await user.hover(link);

    await waitFor(() => expect(link.classList).not.toContain("cursor-grab"));
    dragWithMouse(link, document.body);
    expect(onDrag).not.toHaveBeenCalled();
  });

  it.each(["before", "only after"])(
    "drops the file of a path that has since grown, answered %s it grew",
    async (answered) => {
      const shortRead = Promise.withResolvers<void>();
      const holds = readsOfFiles(["/repo/src/app", "/repo/src/app.ts"]);
      const read: FileRead = async (request) => {
        if (request.filePath === "src/app") await shortRead.promise;
        return holds(request);
      };
      const { chat, redraw, onDrag, found, queryClient } = renderReply(
        "[the app](/repo/src/app)",
        { ...COMPUTER, read },
      );
      const link = screen.getByRole("link", { name: "the app" });
      const user = userEvent.setup();
      await user.hover(link);
      if (answered === "before") {
        shortRead.resolve();
        await waitFor(() => expect(link.classList).toContain("cursor-grab"));
      }

      redraw("[the app](/repo/src/app.ts)", chat);
      // The pointer is still on the same link.
      expect(screen.getByRole("link", { name: "the app" })).toBe(link);
      expect(link.classList).not.toContain("cursor-grab");
      shortRead.resolve();
      await answersDrawn(queryClient, 0);

      expect(found).toHaveBeenCalledOnce();
      expect(link.classList).not.toContain("cursor-grab");
      await user.unhover(link);
      await pointUntilDraggable(link);
      dragWithMouse(link, document.body);
      expect(onDrag.mock.calls).toMatchObject([
        [{ ref: { filePath: "src/app.ts" } }],
      ]);
    },
  );

  it.each(["before", "only after"])(
    "drops the file of the chat's earlier folder, answered %s the folders changed",
    async (answered) => {
      const earlierRead = Promise.withResolvers<void>();
      const holds = readsOfFiles(["/repo/src/app.ts", "/other/src/app.ts"]);
      const read: FileRead = async (request) => {
        if (request.workspacePath === "/repo") await earlierRead.promise;
        return holds(request);
      };
      const computer = { ...COMPUTER, read };
      const { chatOnComputer, redraw, onDrag, found, queryClient } =
        renderReply("[the app](src/app.ts)", computer);
      const link = screen.getByRole("link", { name: "the app" });
      const user = userEvent.setup();
      await user.hover(link);
      if (answered === "before") {
        earlierRead.resolve();
        await waitFor(() => expect(link.classList).toContain("cursor-grab"));
      }

      redraw(
        "[the app](src/app.ts)",
        chatOnComputer({ ...computer, workspaceRoots: ["/other"] }),
      );
      expect(link.classList).not.toContain("cursor-grab");
      earlierRead.resolve();
      await answersDrawn(queryClient, 0);

      expect(found).toHaveBeenCalledOnce();
      expect(link.classList).not.toContain("cursor-grab");
      await user.unhover(link);
      await pointUntilDraggable(link);
      dragWithMouse(link, document.body);
      expect(onDrag.mock.calls).toMatchObject([
        [{ ref: { workspacePath: "/other" } }],
      ]);
    },
  );

  it("drops its lookup when the link goes away", async () => {
    const answer = Promise.withResolvers<string>();
    const { view, found, queryClient } = renderReply(RELATIVE_FILE_LINK, {
      ...COMPUTER,
      read: () => answer.promise,
    });
    await userEvent.hover(screen.getByRole("link", { name: "the app" }));
    expect(queryClient.isFetching()).toBeGreaterThan(0);

    view.unmount();
    answer.resolve("x");
    await answersDrawn(queryClient, 0);

    expect(found).not.toHaveBeenCalled();
  });

  it("drags the document a relative path leads to", async () => {
    const { onDrag } = renderReply(
      "[the document](artifacts/report/index.md)",
      {
        ...COMPUTER,
        read: readsOfFiles([artifactPath("report")]),
        workspaceRoots: [TASK_FOLDER],
      },
    );
    const link = screen.getByRole("link", { name: "the document" });

    await pointUntilDraggable(link);
    dragWithMouse(link, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: CHAT_ARTIFACT_DND_TYPE,
          artifact: { id: "report", type: "spec", name: "Report" },
        },
      ],
    ]);
  });
});

describe("dragging a document chip out of a chat reply", () => {
  it("carries the document a chip opens, once pointed at", async () => {
    const { session, onDrag } = renderReply(DOCUMENT_CHIP, COMPUTER);
    const chip = screen.getByRole("button", { name: "the report" });
    expect(chip.classList).not.toContain("cursor-grab");

    await pointUntilDraggable(chip);
    // Enter and Space open a chip, so it must not be described as one they drag.
    expect(chip.getAttribute("aria-roledescription")).toBeNull();
    dragWithMouse(chip, document.body);

    expect(onDrag.mock.calls).toEqual([
      [
        {
          kind: CHAT_ARTIFACT_DND_TYPE,
          epicId: DOCUMENT_TASK_ID,
          viewTabId: session.tabId,
          artifact: {
            id: "report",
            type: "spec",
            name: "Report",
            hostId: DOCUMENT_HOST_ID,
          },
        },
      ],
    ]);
  });

  it("waits for a document the task has not received yet", async () => {
    const { session, onDrag, queryClient } = renderReply(
      `[the plan](${artifactPath("plan")})`,
      {
        ...COMPUTER,
        documentAt: documentsAt([[artifactPath("plan"), "plan"]]),
      },
    );
    const chip = screen.getByRole("button", { name: "the plan" });
    await userEvent.hover(chip);
    await answersDrawn(queryClient, 0);
    expect(chip.classList).not.toContain("cursor-grab");

    act(() => {
      session.handle.store.setState({
        artifacts: {
          allIds: ["plan"],
          byId: { plan: documentArtifact("plan", "spec", "Plan") },
        },
      });
    });
    await waitFor(() => expect(chip.classList).toContain("cursor-grab"));
    dragWithMouse(chip, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [{ artifact: { id: "plan", name: "Plan" } }],
    ]);
  });
});

describe("references that do not drag", () => {
  it.each([
    {
      reference: "a link outside a chat",
      markdown: FILE_LINK,
      role: "link",
      name: "the app",
      computer: null,
    },
    {
      reference: "a chip outside a chat",
      markdown: DOCUMENT_CHIP,
      role: "button",
      name: "the report",
      computer: null,
    },
    {
      reference: "a chip for a document the computer does not know",
      markdown: `[the plan](${artifactPath("plan")})`,
      role: "button",
      name: "the plan",
      computer: COMPUTER,
    },
    {
      // The open task lists a document of the same id.
      reference: "a chip for another task's document",
      markdown: `[the other report](${OTHER_TASK_DOCUMENT})`,
      role: "button",
      name: "the other report",
      computer: COMPUTER,
    },
  ])(
    "offers no drag on $reference, which still opens on a click",
    async ({ markdown, role, name, computer }) => {
      const { onDrag, openFileLink, queryClient } = renderReply(
        markdown,
        computer,
      );
      const reference = screen.getByRole(role, { name });

      await userEvent.hover(reference);
      await answersDrawn(queryClient, 0);
      dragWithMouse(reference, document.body);

      expect(onDrag).not.toHaveBeenCalled();
      expect(reference.classList).not.toContain("cursor-grab");
      expect(reference.getAttribute("draggable")).toBeNull();
      fireEvent.click(reference);
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it("leaves a web link to the browser's own drag", () => {
    const { onDrag } = renderReply("[the site](https://example.com)", COMPUTER);
    const link = screen.getByRole("link", { name: "the site" });

    dragWithMouse(link, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(link.classList).not.toContain("cursor-grab");
    expect(link.getAttribute("draggable")).toBeNull();
  });
});

describe("keys on a draggable reference", () => {
  it("opens a link on Enter without starting a drag", async () => {
    const { onDrag, openFileLink } = renderReply(FILE_LINK, COMPUTER);
    const link = screen.getByRole("link", { name: "the app" });
    await pointUntilDraggable(link);
    act(() => link.focus());

    await userEvent.setup().keyboard("[Enter]");

    expect(onDrag).not.toHaveBeenCalled();
    expect(openFileLink).toHaveBeenCalledOnce();
  });

  it.each(["[Enter]", "[Space]"])(
    "opens a document chip on %s without starting a drag",
    async (key) => {
      const { onDrag, openFileLink } = renderReply(DOCUMENT_CHIP, COMPUTER);
      const chip = screen.getByRole("button", { name: "the report" });
      await pointUntilDraggable(chip);
      act(() => chip.focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it.each(["[Enter]", "[Space]"])(
    "opens a spec chip on %s without starting a drag",
    async (key) => {
      const { session, onDrag } = renderReply(SPEC_CHIP, COMPUTER);
      const chip = screen.getByRole("button", { name: "the report spec" });
      expect(chip.classList).toContain("cursor-grab");
      act(() => chip.focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(findOpenArtifactInTab(session.tabId, "report")).not.toBeNull();
    },
  );
});

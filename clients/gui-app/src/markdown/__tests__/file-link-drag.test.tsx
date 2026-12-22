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
import type { ChatFileLinkScope } from "@/components/chat/chat-file-link-targets";
import {
  createFileReadHostClient,
  readsOfFiles,
  type FileRead,
} from "@/components/chat/__tests__/file-read-host-client";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { ChatFileLinkScopeContext } from "@/components/chat/use-file-link-drag-source";
import { DocumentTaskContext } from "@/components/courier/__tests__/courier-documents-list-test-context";
import {
  DOCUMENT_HOST_ID,
  DOCUMENT_TASK_ID,
  documentArtifact,
  openDocumentTask,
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

const DOCUMENT_CHIP = `[the report](${artifactPath("report")})`;
const FILE_LINK = "[the app](/repo/src/app.ts:12:3)";
const SPEC_CHIP = `<traycer-spec epicId="${DOCUMENT_TASK_ID}" specId="report">the report spec</traycer-spec>`;

/** A chat working in `workspaceRoots`, on a computer that answers `read`. */
function chatScope(
  read: FileRead,
  workspaceRoots: ReadonlyArray<string>,
): ChatFileLinkScope {
  return {
    epicId: DOCUMENT_TASK_ID,
    hostId: DOCUMENT_HOST_ID,
    client: createFileReadHostClient(DOCUMENT_HOST_ID, read),
    workspaceRoots,
  };
}

/** A chat whose computer holds `src/app.ts`, for a case about something else. */
function chatWithTheApp(): ChatFileLinkScope {
  return chatScope(readsOfFiles(["/repo/src/app.ts"]), ["/repo"]);
}

/** A reply in the chat of a task holding one spec, "Report". */
function renderReply(markdown: string, scope: ChatFileLinkScope | null) {
  const session = openDocumentTask([
    documentArtifact("report", "spec", "Report"),
  ]);
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  const openFileLink = vi.fn<MarkdownLinkPolicy["openFileLink"]>(() => true);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <DragSurface onDrag={onDrag}>
        <DocumentTaskContext session={session}>
          <MarkdownLinkContext.Provider
            value={{ openFileLink, supersedePendingFileLink: () => undefined }}
          >
            <ChatFileLinkScopeContext.Provider value={scope}>
              <AgentReferenceMarkdown
                isStreaming={false}
                markdown={markdown}
                proseSize="compact"
                quotable={false}
                components={null}
              />
            </ChatFileLinkScopeContext.Provider>
          </MarkdownLinkContext.Provider>
        </DocumentTaskContext>
      </DragSurface>
    </QueryClientProvider>,
  );
  return { session, onDrag, openFileLink, queryClient };
}

/** Resolves once all but `unanswered` of the reads asked are on screen. */
async function answersDrawn(
  queryClient: QueryClient,
  unanswered: number,
): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(unanswered));
  // Query tells its observers on its own schedule; take a turn behind them.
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
  it("asks the chat's computer only while the pointer is over the link", async () => {
    const read = vi.fn(readsOfFiles(["/repo/src/app.ts"]));
    const { queryClient } = renderReply(FILE_LINK, chatScope(read, ["/repo"]));
    const link = screen.getByRole("link", { name: "the app" });
    expect(queryClient.isFetching()).toBe(0);
    expect(read).not.toHaveBeenCalled();

    const user = userEvent.setup();
    await user.hover(link);
    await answersDrawn(queryClient, 0);
    // The path itself, and the `index.md` it would name as a folder.
    expect(read).toHaveBeenCalledTimes(2);

    await user.unhover(link);
    await act(() => queryClient.invalidateQueries());

    expect(read).toHaveBeenCalledTimes(2);
  });

  it("asks nothing on a touch pointer, which cannot drag", async () => {
    pointer.coarse = true;
    const read = vi.fn(readsOfFiles(["/repo/src/app.ts"]));
    const { queryClient } = renderReply(FILE_LINK, chatScope(read, ["/repo"]));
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
      reveal: null,
    },
  ])(
    "drags the file a link $link opens, once the computer has it",
    async ({ markdown, filePath, reveal }) => {
      const read = vi.fn(readsOfFiles([`/repo/${filePath}`]));
      const { session, onDrag } = renderReply(
        markdown,
        chatScope(read, ["/repo"]),
      );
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
      const { onDrag, queryClient } = renderReply(
        "[the app](src/app.ts)",
        chatScope(read, ["/repo", "/other"]),
      );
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
    const { onDrag } = renderReply(
      "[the folder](/repo/src/components)",
      chatScope(readsOfFiles(["/repo/src/components/index.md"]), ["/repo"]),
    );
    const link = screen.getByRole("link", { name: "the folder" });

    await pointUntilDraggable(link);
    dragWithMouse(link, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [{ ref: { filePath: "src/components/index.md" } }],
    ]);
  });

  it.each([
    {
      link: "whose file is missing",
      read: readsOfFiles([]),
      connected: true,
      asked: 2,
    },
    {
      link: "whose computer cannot read it",
      read: () => Promise.reject(new Error("unreadable")),
      connected: true,
      asked: 2,
    },
    {
      link: "with no computer to ask",
      read: readsOfFiles(["/repo/src/app.ts"]),
      connected: false,
      asked: 0,
    },
  ])(
    "leaves a link $link to the click alone",
    async ({ read, connected, asked }) => {
      const reads = vi.fn(read);
      const scope = chatScope(reads, ["/repo"]);
      const { onDrag, openFileLink, queryClient } = renderReply(
        FILE_LINK,
        connected ? scope : { ...scope, client: null },
      );
      const link = screen.getByRole("link", { name: "the app" });

      await userEvent.hover(link);
      await answersDrawn(queryClient, 0);
      dragWithMouse(link, document.body);

      expect(reads).toHaveBeenCalledTimes(asked);
      expect(onDrag).not.toHaveBeenCalled();
      expect(link.classList).not.toContain("cursor-grab");
      expect(link.getAttribute("draggable")).toBeNull();
      fireEvent.click(link);
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      document: "the task lists",
      folder: "report",
      carried: [
        [
          {
            kind: CHAT_ARTIFACT_DND_TYPE,
            artifact: { id: "report", type: "spec", name: "Report" },
          },
        ],
      ],
    },
    { document: "the task does not list", folder: "plan", carried: [] },
  ])(
    "drags a relative path onto a document only when $document it",
    async ({ folder, carried }) => {
      const { onDrag, queryClient } = renderReply(
        `[the document](artifacts/${folder}/index.md)`,
        chatScope(readsOfFiles([artifactPath(folder)]), [TASK_FOLDER]),
      );
      const link = screen.getByRole("link", { name: "the document" });

      await userEvent.hover(link);
      await answersDrawn(queryClient, 0);
      dragWithMouse(link, document.body);

      expect(onDrag.mock.calls).toMatchObject(carried);
    },
  );
});

describe("dragging a document chip out of a chat reply", () => {
  it("carries the document a chip opens", () => {
    const { session, onDrag } = renderReply(DOCUMENT_CHIP, chatWithTheApp());
    const chip = screen.getByRole("button", { name: "the report" });
    expect(chip.classList).toContain("cursor-grab");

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
});

describe("references that do not drag", () => {
  it.each([
    {
      reference: "a link outside a chat",
      markdown: FILE_LINK,
      role: "link",
      name: "the app",
      scope: () => null,
    },
    {
      reference: "a chip outside a chat",
      markdown: DOCUMENT_CHIP,
      role: "button",
      name: "the report",
      scope: () => null,
    },
    {
      reference: "a chip for a document the task does not list",
      markdown: `[the plan](${artifactPath("plan")})`,
      role: "button",
      name: "the plan",
      scope: chatWithTheApp,
    },
  ])(
    "offers no drag on $reference, which still opens on a click",
    async ({ markdown, role, name, scope }) => {
      const { onDrag, openFileLink } = renderReply(markdown, scope());
      const reference = screen.getByRole(role, { name });

      await userEvent.hover(reference);
      dragWithMouse(reference, document.body);

      expect(onDrag).not.toHaveBeenCalled();
      expect(reference.classList).not.toContain("cursor-grab");
      expect(reference.getAttribute("draggable")).toBeNull();
      fireEvent.click(reference);
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it("leaves a web link to the browser's own drag", () => {
    const { onDrag } = renderReply(
      "[the site](https://example.com)",
      chatWithTheApp(),
    );
    const link = screen.getByRole("link", { name: "the site" });

    dragWithMouse(link, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(link.classList).not.toContain("cursor-grab");
    expect(link.getAttribute("draggable")).toBeNull();
  });
});

describe("keys on a draggable reference", () => {
  it("opens a link on Enter without starting a drag", async () => {
    const { onDrag, openFileLink } = renderReply(FILE_LINK, chatWithTheApp());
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
      const { onDrag, openFileLink } = renderReply(
        DOCUMENT_CHIP,
        chatWithTheApp(),
      );
      const chip = screen.getByRole("button", { name: "the report" });
      expect(chip.classList).toContain("cursor-grab");
      act(() => chip.focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(openFileLink).toHaveBeenCalledOnce();
    },
  );

  it.each(["[Enter]", "[Space]"])(
    "opens a spec chip on %s without starting a drag",
    async (key) => {
      const { session, onDrag } = renderReply(SPEC_CHIP, chatWithTheApp());
      const chip = screen.getByRole("button", { name: "the report spec" });
      expect(chip.classList).toContain("cursor-grab");
      act(() => chip.focus());

      await userEvent.setup().keyboard(key);

      expect(onDrag).not.toHaveBeenCalled();
      expect(findOpenArtifactInTab(session.tabId, "report")).not.toBeNull();
    },
  );
});

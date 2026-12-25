import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import {
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * A sent message's mention of a file or a pull request, through the chat's own
 * link provider and its link policy: the host answers each read a click makes.
 */

const HOST_ID = "host-1";
const OPEN_TASK = "open-task";
const VIEW_TAB = "view-tab";

type FileAnswer = boolean | "unavailable";

interface FileRead {
  readonly params: {
    readonly workspacePath: string;
    readonly filePath: string;
  };
  readonly answer: (result: FileAnswer) => void;
}

const host = vi.hoisted(
  (): {
    /** Answers each read at once with this, or holds it for the test when null. */
    result: FileAnswer | "rejected" | null;
    held: FileRead[];
  } => ({ result: null, held: [] }),
);
const spies = vi.hoisted(() => ({
  request: vi.fn(),
  openTile: vi.fn(),
  openLink: vi.fn(),
  toast: vi.fn(),
  toastError: vi.fn(),
  dragged: vi.fn<(source: EpicCanvasDragSourceData | null) => void>(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/somewhere" } } }),
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: (method: string, params: FileRead["params"]) => {
      spies.request(method, params);
      if (host.result === "rejected")
        return Promise.reject(new Error("read failed"));
      const content = (found: FileAnswer) => ({
        workspacePath: params.workspacePath,
        filePath: params.filePath,
        content: found === true ? "x" : null,
        truncated: false,
        error: found === "unavailable" ? "File is unavailable." : null,
      });
      if (host.result !== null) return Promise.resolve(content(host.result));
      return new Promise((resolve) => {
        const read: FileRead = {
          params,
          answer: (found) => resolve(content(found)),
        };
        host.held.push(read);
      });
    },
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: spies.openTile }),
}));
vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => spies.openLink,
}));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: Object.assign(spies.toast, { error: spies.toastError }),
}));

const FILE = mentionAttachmentFromAttrs({
  contextType: "file",
  path: "src/app.tsx",
  relPath: "src/app.tsx",
  absolutePath: "/repo/src/app.tsx",
  pathKind: "file",
});
const PR = mentionAttachmentFromAttrs({
  contextType: "github_pull_request",
  organizationLogin: "traycerai",
  repositoryName: "traycer",
  issueNumber: 12,
  url: "https://github.com/traycerai/traycer/pull/12",
});

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  host.result = false;
  host.held = [];
  warmEpic(OPEN_TASK, []);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  for (const spy of Object.values(spies)) spy.mockReset();
});

function inChat(computerOutOfReach: boolean, children: ReactNode): QueryClient {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  const tabId = useEpicCanvasStore.getState().openEpicTab(OPEN_TASK, "Task");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <DragSurface onDrag={spies.dragged}>
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext value={VIEW_TAB}>
            <ChatAttachmentScopeContext
              value={{
                epicId: OPEN_TASK,
                chatId: "chat-1",
                hostId: HOST_ID,
                servingHostId: POOL_HOST_ID,
                computerOutOfReach,
                imageWaitsFor: null,
                hostVersion: null,
                client: null,
              }}
            >
              <ChatMarkdownLinkProvider
                tabId={tabId}
                workspaceRoots={["/repo", "/other"]}
              >
                {children}
              </ChatMarkdownLinkProvider>
            </ChatAttachmentScopeContext>
          </EpicViewTabContext>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    </DragSurface>,
  );
  return queryClient;
}

function message(
  content: string,
  attachments: ReadonlyArray<NonNullable<typeof FILE>>,
): ReactNode {
  return (
    <ChatUserMessageContent
      content={content}
      attachments={[...attachments]}
      openMentions
    />
  );
}

function chips(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-composer-chip='mention']"),
  ];
}

function fileAndPullRequest(): ReactNode {
  if (FILE === null || PR === null) throw new Error("not a mention");
  return message(`See @${FILE.path} and @${PR.path} now`, [FILE, PR]);
}

describe("a sent mention of a file", () => {
  it("opens nothing and says the file isn't there anymore when the host finds it nowhere", async () => {
    if (FILE === null) throw new Error("not a mention");
    inChat(false, message(`See @${FILE.path} now`, [FILE]));

    await userEvent.click(chips()[0]);

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
        "This file isn't there anymore",
      );
    });
    expect(spies.openTile).not.toHaveBeenCalled();
  });

  it("opens a file the host finds", async () => {
    if (FILE === null) throw new Error("not a mention");
    host.result = true;
    inChat(false, message(`See @${FILE.path} now`, [FILE]));

    await userEvent.click(chips()[0]);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).not.toHaveBeenCalled();
  });

  it("reports an unreachable computer without probing or opening a file mention", async () => {
    if (FILE === null) throw new Error("not a mention");
    inChat(true, message(`See @${FILE.path} now`, [FILE]));

    await userEvent.click(chips()[0]);

    expect(spies.request).not.toHaveBeenCalled();
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
      "Can't reach the computer this file is on",
    );
    expect(spies.toastError).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "rejected"] as const)(
    "keeps the file closed when a read is %s and no candidate wins",
    async (answer) => {
      if (FILE === null) throw new Error("not a mention");
      host.result = answer;
      inChat(false, message(`See @${FILE.path} now`, [FILE]));

      await userEvent.click(chips()[0]);

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "This file is unavailable",
        );
      });
      expect(spies.openTile).not.toHaveBeenCalled();
    },
  );

  it("opens a file in a later root without reporting the first root's error", async () => {
    if (FILE?.contextType !== "file") throw new Error("not a file mention");
    host.result = null;
    inChat(
      false,
      message(`See @${FILE.path} now`, [{ ...FILE, absolutePath: null }]),
    );

    await userEvent.click(chips()[0]);
    await waitFor(() => {
      const roots = host.held
        .filter(({ params }) => params.filePath === "src/app.tsx")
        .map(({ params }) => params.workspacePath);
      expect(roots).toContain("/repo");
      expect(roots).toContain("/other");
    });
    for (const read of host.held) {
      read.answer(
        read.params.workspacePath === "/repo"
          ? "unavailable"
          : read.params.workspacePath === "/other" &&
              read.params.filePath === "src/app.tsx",
      );
    }

    await waitFor(() => {
      expect(spies.openTile.mock.calls).toMatchObject([
        [
          { node: { workspacePath: "/other", filePath: "src/app.tsx" } },
          "user",
        ],
      ]);
    });
    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.toastError).not.toHaveBeenCalled();
  });

  it("still opens an ordinary file link the host finds nowhere", async () => {
    inChat(
      false,
      <AgentReferenceMarkdown
        isStreaming={false}
        markdown="[Open app](/repo/src/app.tsx)"
        proseSize="compact"
        quotable={false}
        components={null}
      />,
    );

    await userEvent.click(screen.getByRole("link", { name: "Open app" }));

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).not.toHaveBeenCalled();
  });
});

describe("dragging a sent mention of a file", () => {
  /** Points at the file's chip and waits for its lookup to end. */
  async function pointAtFile(queryClient: QueryClient): Promise<HTMLElement> {
    const [chip] = chips();
    await userEvent.hover(chip);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    return chip;
  }

  function fileMessage(): ReactNode {
    if (FILE === null) throw new Error("not a mention");
    return message(`See @${FILE.path} now`, [FILE]);
  }

  it("carries the file the host finds, as the click opens it", async () => {
    host.result = true;
    const chip = await pointAtFile(inChat(false, fileMessage()));
    await waitFor(() => {
      expect(chip.classList).toContain("cursor-grab");
    });

    dragWithMouse(chip, document.body);

    expect(spies.dragged.mock.calls).toMatchObject([
      [
        {
          kind: WORKSPACE_FILE_DND_TYPE,
          epicId: OPEN_TASK,
          ref: { workspacePath: "/repo", filePath: "src/app.tsx" },
        },
      ],
    ]);
    expect(spies.openTile).not.toHaveBeenCalled();
    await userEvent.click(chip);
    await waitFor(() => {
      expect(spies.openTile.mock.calls).toMatchObject([
        [{ node: { workspacePath: "/repo", filePath: "src/app.tsx" } }, "user"],
      ]);
    });
  });

  it.each([
    { file: "the host finds nowhere", answer: false, unreachable: false },
    { file: "the host cannot read", answer: "rejected", unreachable: false },
    { file: "on an unreachable computer", answer: true, unreachable: true },
  ] as const)(
    "offers no drag, and says nothing, for a file $file",
    async ({ answer, unreachable }) => {
      host.result = answer;
      const chip = await pointAtFile(inChat(unreachable, fileMessage()));

      dragWithMouse(chip, document.body);

      expect(chip.classList).not.toContain("cursor-grab");
      expect(spies.dragged).not.toHaveBeenCalled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
      expect(spies.toastError).not.toHaveBeenCalled();
    },
  );
});

describe("a sent mention of a pull request after one of a file", () => {
  it.each([true, "unavailable"] as const)(
    "drops a superseded file result (%s) without opening or notifying",
    async (answer) => {
      host.result = null;
      const queryClient = inChat(false, fileAndPullRequest());
      const [file, pullRequest] = chips();

      await userEvent.click(file);
      await waitFor(() => {
        expect(host.held.length).toBeGreaterThan(0);
      });
      await userEvent.click(pullRequest);
      expect(spies.openLink).toHaveBeenCalledTimes(1);
      for (const read of host.held) read.answer(answer);
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    },
  );
});

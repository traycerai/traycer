import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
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

interface FileRead {
  readonly params: {
    readonly workspacePath: string;
    readonly filePath: string;
  };
  readonly answer: (found: boolean) => void;
}

const host = vi.hoisted(
  (): {
    /** Answers each read at once with this, or holds it for the test when null. */
    found: boolean | null;
    held: FileRead[];
  } => ({ found: null, held: [] }),
);
const spies = vi.hoisted(() => ({
  openTile: vi.fn(),
  openLink: vi.fn(),
  toast: vi.fn(),
  toastError: vi.fn(),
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
    request: (_method: string, params: FileRead["params"]) => {
      const content = (found: boolean) => ({
        workspacePath: params.workspacePath,
        filePath: params.filePath,
        content: found ? "x" : null,
        truncated: false,
        error: null,
      });
      if (host.found !== null) return Promise.resolve(content(host.found));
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
  host.found = false;
  host.held = [];
  warmEpic(OPEN_TASK, []);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  for (const spy of Object.values(spies)) spy.mockReset();
});

function inChat(children: ReactNode): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  const tabId = useEpicCanvasStore.getState().openEpicTab(OPEN_TASK, "Task");
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <EpicSessionContext.Provider value={handle}>
        <EpicViewTabContext value={VIEW_TAB}>
          <ChatMarkdownLinkProvider tabId={tabId} workspaceRoots={["/repo"]}>
            {children}
          </ChatMarkdownLinkProvider>
        </EpicViewTabContext>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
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
    inChat(message(`See @${FILE.path} now`, [FILE]));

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
    host.found = true;
    inChat(message(`See @${FILE.path} now`, [FILE]));

    await userEvent.click(chips()[0]);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).not.toHaveBeenCalled();
  });

  it("still opens an ordinary file link the host finds nowhere", async () => {
    inChat(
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

describe("a sent mention of a pull request after one of a file", () => {
  it("drops the file still being looked up when the pull request is opened over it", async () => {
    host.found = null;
    inChat(fileAndPullRequest());
    const [file, pullRequest] = chips();

    await userEvent.click(file);
    await waitFor(() => {
      expect(host.held.length).toBeGreaterThan(0);
    });
    await userEvent.click(pullRequest);
    expect(spies.openLink).toHaveBeenCalledTimes(1);
    await act(async () => {
      for (const read of host.held) read.answer(true);
      await Promise.resolve();
    });

    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.toast).not.toHaveBeenCalled();
  });
});

/**
 * The comments panel and what is being typed in it, across a hold of the task's
 * index and while an attached comment's place is shown over the thread.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CommentSidebarPanel } from "@/components/comments/comment-sidebar-panel";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { requestAttachedCommentReveal } from "@/lib/comments/comment-editor-registry";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  composerEditorAt,
  composerEditors,
  typeIntoEditor,
} from "./comment-submit-test-support";

const EPIC_ID = "epic-held-comments";
const TAB_ID = "tab-held-comments";
const THREAD_ID = "thread-1";

// The threads reach the panel from the state lane; one array for every render.
const laneThreads = vi.hoisted((): CommentThreadWire[] => [
  {
    threadId: "thread-1",
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: "comment-1",
        content: { type: "doc", content: [] },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "someone" },
      },
    ],
    data: { createdByUserId: "user-1", quotedText: "the quoted sentence" },
  },
]);
const noThreads = vi.hoisted((): CommentThreadWire[] => []);
/** The task session's computer: none, unless a case needs one. */
const session = vi.hoisted(
  (): { hostClient: HostClient<HostRpcRegistry> | null } => ({
    hostClient: null,
  }),
);
vi.mock(
  "@/hooks/comments/use-lane-comment-threads",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/comments/use-lane-comment-threads")
    >()),
    // One artifact here has no comments, for the panel to go to.
    useEpicLaneCommentThreads: (artifactId: string) =>
      artifactId === "uncommented" ? noThreads : laneThreads,
    useEpicLaneCommentThreadsDroppedAt: () => null,
  }),
);
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => session.hostClient,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

let rig: IndexLaneRig;

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

beforeEach(() => {
  // Comments of a cloud-backed task are reachable only to a signed-in person.
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([entryOf("doc", { kind: "ticket", title: "Design doc" })]);
});

afterEach(() => {
  cleanup();
  useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  disposeIndexLaneRig();
  session.hostClient = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function panelOn(artifactId: string, kind: EpicArtifactKind): ReactNode {
  return (
    <WhenTaskOpen>
      <TooltipProvider>
        <EpicViewTabContext value={TAB_ID}>
          <CommentSidebarPanel
            epicId={EPIC_ID}
            viewTabId={TAB_ID}
            tileInstanceId="doc-tile"
            activeArtifactId={artifactId}
            activeArtifactType={kind}
          />
        </EpicViewTabContext>
      </TooltipProvider>
    </WhenTaskOpen>
  );
}

async function pressThread(): Promise<void> {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, THREAD_ID);
  });
  await waitFor(() =>
    expect(screen.getByText("the quoted sentence")).toBeTruthy(),
  );
}

/** The panel on that artifact, with its one thread open. */
async function openThread(artifactId: string, kind: EpicArtifactKind) {
  const view = render(panelOn(artifactId, kind), { wrapper: rig.Wrapper });
  await pressThread();
  return view;
}

/** The content a "New bot" press put in the new conversation's draft. */
function quotedDraft(): string | undefined {
  const content =
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
      ?.content;
  return content === undefined ? undefined : JSON.stringify(content);
}

describe("the comments panel across a hold of the task's index", () => {
  it("keeps the panel and the reply being typed", async () => {
    await openThread("doc", "ticket");
    const editor = await waitFor(() => composerEditorAt(0));
    typeIntoEditor(editor, "half a reply");
    const box = editor.view.dom;
    expect(box.isConnected).toBe(true);
    expect(box.textContent).toBe("half a reply");

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    expect(box.isConnected).toBe(true);
    expect(box.textContent).toBe("half a reply");

    act(() => rig.lane.setIndexConfirmed(true));

    expect(box.isConnected).toBe(true);
    expect(box.textContent).toBe("half a reply");
  });

  it("never quotes the thread as an untitled artifact during the hold", async () => {
    await openThread("doc", "ticket");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New bot" }));
    expect(quotedDraft()).toContain("Design doc");
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.getState().resetForTests();

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    // The panel stays; whether its Send to can be pressed is the fix's choice.
    expect(screen.getByText("the quoted sentence")).toBeTruthy();
    const send = screen.queryByRole("button", { name: "New bot" });
    if (send !== null) await user.click(send);
    const quoted = quotedDraft();
    if (quoted !== undefined) {
      expect(quoted).toContain("Design doc");
      expect(quoted).toContain('"status":0');
    }
  });
});

/** What each open box of the thread holds, the edit's above the reply's. */
function typed(): string[] {
  return composerEditors().map((editor) => editor.getText());
}

async function typeReplyAndEdit(): Promise<void> {
  const user = userEvent.setup();
  typeIntoEditor(await waitFor(() => composerEditorAt(0)), "half a reply");
  await user.click(screen.getByRole("button", { name: "Comment actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(composerEditors()).toHaveLength(2));
  typeIntoEditor(composerEditorAt(0), "half an edit");
  expect(typed()).toEqual(["half an edit", "half a reply"]);
}

/** What pressing an attached comment's chip asks of the artifact's tile. */
function pressChip(artifactId: string, boardPath: string): void {
  act(() =>
    requestAttachedCommentReveal(
      {
        epicId: EPIC_ID,
        artifactId,
        viewTabId: TAB_ID,
        tileInstanceId: "doc-tile",
      },
      { boardPath, element: null, servedSha256: null },
    ),
  );
}

describe("a reply and an edit being typed when an attached comment's chip closes the thread", () => {
  beforeEach(() => {
    session.hostClient = rig.questions.hostClient;
  });

  it.each([
    { what: "an HTML page", kind: "html", path: "index.html" },
    { what: "a Markdown artifact", kind: "spec", path: "index.md" },
    { what: "a file", kind: "file", path: "report.pdf" },
  ] as const)(
    "are both there when the thread of $what is opened again",
    async ({ kind, path }) => {
      rig.lane.upsert([entryOf("commented", { kind, relativePath: path })]);
      await openThread("commented", kind);
      await typeReplyAndEdit();

      pressChip("commented", path);
      expect(composerEditors()).toHaveLength(0);
      await pressThread();

      await waitFor(() =>
        expect(typed()).toEqual(["half an edit", "half a reply"]),
      );
    },
  );

  it("are both there after the panel went to another artifact and came back", async () => {
    rig.lane.upsert([
      entryOf("commented", { kind: "spec" }),
      entryOf("uncommented", { kind: "spec" }),
    ]);
    const view = await openThread("commented", "spec");
    await typeReplyAndEdit();

    pressChip("uncommented", "index.md");
    view.rerender(panelOn("uncommented", "spec"));
    expect(screen.queryByText("the quoted sentence")).toBeNull();
    expect(composerEditors()).toHaveLength(0);
    view.rerender(panelOn("commented", "spec"));
    await pressThread();

    await waitFor(() =>
      expect(typed()).toEqual(["half an edit", "half a reply"]),
    );
  });
});

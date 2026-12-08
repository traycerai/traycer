import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import { ThreadAnchorHoverPopover } from "@/components/comments/thread-anchor-hover-popover";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  collaboratorEntry,
  collaboratorsResponse,
  createPersonAvatarHarness,
  type PersonAvatarHarness,
} from "./person-avatar-test-support";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "spec-1";
const THREAD_ID = "thread-1";
const QUOTED_TEXT = "the sentence this thread hangs off";

// The popover reads the thread payload from the cache only (`enabled: false`),
// so the query is stood in for rather than driven through a host: what is under
// test is which GESTURE reaches which surface.
const threads: { value: ReadonlyArray<CommentThreadWire> } = { value: [] };
vi.mock("@/hooks/comments/use-epic-comment-threads", () => ({
  useEpicCommentThreadsForClient: () => ({ data: { threads: threads.value } }),
}));

function threadFixture(): CommentThreadWire {
  return threadFixtureWith(THREAD_ID, QUOTED_TEXT);
}

function threadFixtureWith(
  threadId: string,
  quotedText: string,
): CommentThreadWire {
  return {
    threadId,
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
    data: { createdByUserId: "user-1", quotedText },
  };
}

const editors: Editor[] = [];
const elements: HTMLElement[] = [];

/**
 * A live editor with one `threadAnchor`-shaped span in its document DOM. The
 * span is appended directly because the component's whole bridge to ProseMirror
 * is a delegated listener on `editor.view.dom` plus a `[data-thread-id]`
 * `closest()` walk - the mark's own rendering is not what is under test.
 */
function makeEditorWithAnchor(): { editor: Editor; anchor: HTMLElement } {
  const element = document.createElement("div");
  document.body.appendChild(element);
  elements.push(element);
  const editor = new Editor({
    element,
    extensions: [StarterKit],
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  const anchor = document.createElement("span");
  anchor.dataset.threadId = THREAD_ID;
  anchor.textContent = QUOTED_TEXT;
  editor.view.dom.appendChild(anchor);
  return { editor, anchor };
}

function makeUnmountedEditor(): Editor {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit],
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return editor;
}

function mountEditor(editor: Editor): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  elements.push(element);
  act(() => editor.mount(element));
  return editor.view.dom;
}

function appendThreadAnchor(root: HTMLElement): HTMLElement {
  const anchor = document.createElement("span");
  anchor.dataset.threadId = THREAD_ID;
  anchor.textContent = QUOTED_TEXT;
  root.appendChild(anchor);
  return anchor;
}

/**
 * The overlap case: a thread anchor sitting ON a link. `ThreadAnchor` sets
 * `excludes: ""`, so commenting on linked text produces exactly this, and the
 * artifact link layer listens for `click` on the same editor root - so a tap
 * here is a tap both surfaces can see.
 */
function makeEditorWithLinkedAnchor(): {
  editor: Editor;
  anchor: HTMLElement;
} {
  const { editor, anchor } = makeEditorWithAnchor();
  const link = document.createElement("a");
  link.href = "https://example.com/spec";
  link.dataset.linkHref = "https://example.com/spec";
  anchor.replaceWith(link);
  link.appendChild(anchor);
  return { editor, anchor };
}

let queryClient: QueryClient;

function popoverElement(
  editor: Editor,
  onActivateThread: (threadId: string) => void,
  laneThreads: readonly CommentThreadWire[] | null,
) {
  return (
    <ThreadAnchorHoverPopover
      epicId={EPIC_ID}
      hostClient={null}
      artifactType="spec"
      artifactId={ARTIFACT_ID}
      laneThreads={laneThreads}
      laneDroppedAt={null}
      editor={editor}
      resolvedThreadIds={new Set<string>()}
      onActivateThread={onActivateThread}
    />
  );
}

function renderPopover(
  editor: Editor,
  onActivateThread: (threadId: string) => void,
  laneThreads: readonly CommentThreadWire[] | null,
) {
  return render(
    <QueryClientProvider client={queryClient}>
      {popoverElement(editor, onActivateThread, laneThreads)}
    </QueryClientProvider>,
  );
}

const HOVER_DELAY_MS = 300;

beforeEach(() => {
  queryClient = new QueryClient();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  threads.value = [threadFixture()];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  queryClient.clear();
  vi.useRealTimers();
  editors.splice(0).forEach((editor) => editor.destroy());
  elements.splice(0).forEach((element) => element.remove());
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
});

describe("<ThreadAnchorHoverPopover /> touch", () => {
  it("does not show or activate a thread while server actions are blocked", () => {
    const { editor, anchor } = makeEditorWithAnchor();
    const activate = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <ThreadAnchorHoverPopover
          epicId={EPIC_ID}
          hostClient={null}
          artifactType="spec"
          artifactId={ARTIFACT_ID}
          laneThreads={null}
          laneDroppedAt={null}
          editor={editor}
          resolvedThreadIds={new Set<string>()}
          onActivateThread={activate}
          canInteract={() => false}
        />
      </QueryClientProvider>,
    );
    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS * 2);
    });
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    fireEvent.pointerDown(anchor, { pointerType: "touch" });
    fireEvent.click(anchor);
    expect(activate).not.toHaveBeenCalled();
    expect(
      useCommentThreadsStore.getState().hoverByEpicId[EPIC_ID] ?? null,
    ).toBeNull();
  });
  it("activates the thread on a tap, with no dwell to wait out", () => {
    const { editor, anchor } = makeEditorWithAnchor();
    const onActivateThread = vi.fn();
    renderPopover(editor, onActivateThread, null);

    fireEvent.pointerDown(anchor, { pointerType: "touch" });
    fireEvent.click(anchor);

    expect(onActivateThread).toHaveBeenCalledWith(THREAD_ID);
  });

  it("yields a tap on a commented LINK to the link", () => {
    // Both surfaces listen for `click` on the same editor root, so without an
    // explicit rule the tap runs both: comments open and the link routes, and
    // for an internal link the tile underneath changes - taking the very thread
    // the tap was meant to reveal with it. The link wins because it is the only
    // one of the two with no other route on a phone; the thread is still listed
    // in the comments panel.
    const { editor, anchor } = makeEditorWithLinkedAnchor();
    const onActivateThread = vi.fn();
    renderPopover(editor, onActivateThread, null);

    fireEvent.pointerDown(anchor, { pointerType: "touch" });
    fireEvent.click(anchor);

    expect(onActivateThread).not.toHaveBeenCalled();
  });

  it("offers no dwell preview to a touch pointer", () => {
    // A touch `pointerout` lands immediately after `pointerup`, so a pending
    // show would be cancelled before it ever fired - and there is no hover state
    // to reach the preview from either.
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), null);

    fireEvent.pointerOver(anchor, { pointerType: "touch" });
    // Block body, not a concise one: `advanceTimersByTime` returns the timer
    // instance, and returning it selects `act`'s thenable overload.
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS * 2);
    });

    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
  });
});

describe("<ThreadAnchorHoverPopover /> editor mount lifecycle", () => {
  it("attaches after mount and detaches on editor replacement and component unmount", () => {
    const editor = makeUnmountedEditor();
    const replacement = makeUnmountedEditor();
    const onActivateThread = vi.fn();
    expect(() => editor.view.dom).toThrow(/editor view is not available/i);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const view = renderPopover(editor, onActivateThread, null);
    expect(consoleError).not.toHaveBeenCalled();

    const firstAnchor = appendThreadAnchor(mountEditor(editor));
    fireEvent.pointerDown(firstAnchor, { pointerType: "touch" });
    fireEvent.click(firstAnchor);
    expect(onActivateThread).toHaveBeenCalledExactlyOnceWith(THREAD_ID);

    view.rerender(
      <QueryClientProvider client={queryClient}>
        {popoverElement(replacement, onActivateThread, null)}
      </QueryClientProvider>,
    );
    fireEvent.pointerDown(firstAnchor, { pointerType: "touch" });
    fireEvent.click(firstAnchor);
    expect(onActivateThread).toHaveBeenCalledTimes(1);

    const replacementAnchor = appendThreadAnchor(mountEditor(replacement));
    fireEvent.pointerDown(replacementAnchor, { pointerType: "touch" });
    fireEvent.click(replacementAnchor);
    expect(onActivateThread).toHaveBeenCalledTimes(2);

    view.unmount();
    fireEvent.pointerDown(replacementAnchor, { pointerType: "touch" });
    fireEvent.click(replacementAnchor);
    expect(onActivateThread).toHaveBeenCalledTimes(2);
  });

  it("retires a visible mouse preview and restores it after the same editor remounts", () => {
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), null);

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });
    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
    expect(useCommentThreadsStore.getState().hoverByEpicId[EPIC_ID]).toBe(
      THREAD_ID,
    );

    act(() => editor.unmount());
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    expect(useCommentThreadsStore.getState().hoverByEpicId[EPIC_ID]).toBeNull();

    const remountedAnchor = appendThreadAnchor(mountEditor(editor));
    fireEvent.pointerOver(remountedAnchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
    expect(useCommentThreadsStore.getState().hoverByEpicId[EPIC_ID]).toBe(
      THREAD_ID,
    );
  });
});

describe("<ThreadAnchorHoverPopover /> mouse", () => {
  it("still opens the preview after the dwell", () => {
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), null);

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
  });

  it("leaves a click on the anchor to the editor, so the caret still lands", () => {
    // The preview is the desktop route to a thread; activating on the click too
    // would open the panel every time the user placed a caret in a commented
    // sentence.
    const { editor, anchor } = makeEditorWithAnchor();
    const onActivateThread = vi.fn();
    renderPopover(editor, onActivateThread, null);

    fireEvent.pointerDown(anchor, { pointerType: "mouse" });
    fireEvent.click(anchor);

    expect(onActivateThread).not.toHaveBeenCalled();
  });
});

// The popover's own query is `enabled: false` - a cache-only read - so before
// the lane arm existed the preview showed nothing until some other surface had
// already populated that exact query cache key. These pin the lane as the
// source that closes that cold-cache hole, per `resolveArtifactCommentThreads`
// (`use-lane-comment-threads.ts`).
describe("<ThreadAnchorHoverPopover /> state-lane threads", () => {
  it("shows the preview from lane rows when the query cache holds nothing for this artifact", () => {
    threads.value = [];
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), [
      threadFixtureWith(THREAD_ID, "lane quoted text"),
    ]);

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
    expect(screen.getByText("lane quoted text")).toBeTruthy();
  });

  it("prefers lane content over cached content for the same thread id", () => {
    threads.value = [threadFixtureWith(THREAD_ID, "cache quoted text")];
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), [
      threadFixtureWith(THREAD_ID, "lane quoted text"),
    ]);

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.getByText("lane quoted text")).toBeTruthy();
    expect(screen.queryByText("cache quoted text")).toBeNull();
  });

  it("renders nothing when neither the lane nor the cache holds the thread", () => {
    threads.value = [];
    const { editor, anchor } = makeEditorWithAnchor();
    renderPopover(editor, vi.fn(), null);

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
  });
});

describe("<ThreadAnchorHoverPopover /> author picture", () => {
  let harness: PersonAvatarHarness;

  beforeEach(() => {
    harness = createPersonAvatarHarness();
    stubImmediateImage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    harness.dispose();
  });

  it("draws the last comment's author from the cached collaborators list, picture and display name", () => {
    harness.publishCollaborators(
      collaboratorsResponse([
        collaboratorEntry("user-2", {
          displayName: "Grace Hopper",
          avatarUrl: "https://example.com/grace.png",
        }),
      ]),
    );
    const thread = threadFixture();
    const [comment] = thread.comments;
    const { editor, anchor } = makeEditorWithAnchor();
    render(
      harness.wrap(
        popoverElement(editor, vi.fn(), [
          {
            ...thread,
            comments: [
              {
                ...comment,
                author: { userId: "user-2", fallbackHandle: "grace-handle" },
              },
            ],
          },
        ]),
      ),
    );

    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS);
    });

    expect(screen.getByText("Grace Hopper")).toBeTruthy();
    expect(screen.queryByText("grace-handle")).toBeNull();
    expect(
      screen
        .getByTestId("person-avatar")
        .querySelector("img")
        ?.getAttribute("src"),
    ).toBe("https://example.com/grace.png");
  });
});

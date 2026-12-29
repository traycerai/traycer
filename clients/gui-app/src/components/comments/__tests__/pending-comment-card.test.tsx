import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import {
  answerError,
  answerLost,
  ARTIFACT_ID,
  closeCommentSession,
  CONTENT,
  EPIC_ID,
  openCommentSession,
  pendingDraft,
  pressComment,
  recordCommentVersion,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  clearCommentEditorRegistryForTests,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  PENDING_COMMENT_REFUSALS,
  readPendingComment,
  usePendingCommentStore,
  type PendingComment,
  type PendingCommentRefusal,
} from "@/stores/comments/pending-comment-store";
import {
  composerEditorAt,
  typeIntoEditor,
} from "./comment-submit-test-support";

const NEUTRAL = "The comment could not be saved. Try again.";
const NOT_ALLOWED = "You can't comment on this task.";
/** `null`: the card asks for a computer instead of a line. */
const REFUSAL_LINES: Record<PendingCommentRefusal, string | null> = {
  FORBIDDEN: NOT_ALLOWED,
  E_EPIC_READ_ONLY: NOT_ALLOWED,
  E_INVALID_ARGUMENT: NEUTRAL,
  E_COMMENT_BOARD_STALE:
    "The page changed. Select the element again. Your text is kept.",
  E_COMMENT_BOARD_UNAVAILABLE: null,
  E_COMMENT_TID_COLLISION: NEUTRAL,
  E_COMMENT_THREAD_ID_TAKEN: NEUTRAL,
  E_COMMENT_ARTIFACT_FULL: "This artifact has no room for more comments.",
  E_COMMENT_QUOTE_TOO_LONG: "The selected text is too long. Select less text.",
};

let session: CommentSession;

beforeEach(() => {
  session = openCommentSession();
});

afterEach(() => {
  cleanup();
  clearCommentEditorRegistryForTests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  closeCommentSession();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function renderInTask(children: ReactNode) {
  return render(
    <QueryClientProvider client={createAppQueryClient()}>
      <EpicSessionContext.Provider value={getOpenEpicRegistry().peek(EPIC_ID)}>
        <EpicSessionHostClientContext.Provider value={session.client}>
          {children}
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
}

function renderCard(entry: PendingComment, onActivateAnchor: () => void) {
  renderInTask(
    <CommentThreadCard
      epicId={EPIC_ID}
      hostClient={session.client}
      artifactType="canvas"
      artifactId={ARTIFACT_ID}
      thread={entry.thread}
      pinNumber={null}
      currentUserId="viewer"
      canModerate
      isExpanded
      hasAnchor
      onExpandedChange={() => undefined}
      onActivateAnchor={onActivateAnchor}
    />,
  );
}

/** A card for a comment the computer refused with `code`. */
async function renderRefused(
  code: PendingCommentRefusal,
  onActivateAnchor: () => void,
): Promise<PendingComment> {
  session.answer = answerError(code);
  const entry = await pressComment({});
  renderCard(entry, onActivateAnchor);
  await advance(0);
  return entry;
}

const button = (name: string | RegExp) =>
  screen.queryByRole("button", { name });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const threadIdOf = (entry: PendingComment) => entry.request.ids.threadId;

describe("the comment box", () => {
  const onCreated = vi.fn<(threadId: string) => void>();
  const onClosed = vi.fn<() => void>();

  function submitBox(): void {
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, pendingDraft({}));
    renderInTask(
      <AnchoredDraftPopover
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        tileId="tile-1"
        hostClient={session.client}
        isOnPage={() => false}
        onCreated={onCreated}
        onClosed={onClosed}
        captureFrameDocument={() => () => true}
        sendToChat={null}
      />,
    );
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
  }

  afterEach(() => {
    onCreated.mockReset();
    onClosed.mockReset();
  });

  it("closes and frees the draft before any answer", async () => {
    submitBox();
    await advance(0);

    const [entry] = Object.values(
      usePendingCommentStore.getState().byEpicId[EPIC_ID] ?? {},
    );
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(threadIdOf(entry));
    expect(onClosed).toHaveBeenCalledOnce();
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(button(/^Comment/)).toBeNull();
  });

  it("stays open and sends no ids to a computer below 1.4", async () => {
    recordCommentVersion(3);
    session.handshakeMinor = 3;

    submitBox();
    await advance(0);

    expect(session.sends).toHaveLength(1);
    expect(session.sends[0].request.ids).toBeUndefined();
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.submitting).toBe(
      true,
    );
    expect(onClosed).not.toHaveBeenCalled();
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
  });
});

describe("the card of a pending comment", () => {
  const serverControls = /^(Reply|Resolve|Delete thread|Comment actions)$/;

  it("says it is saving, then still saving with a Discard, and no reply, resolve or delete", async () => {
    session.handshakeMinor = 3;
    const entry = await pressComment({});
    renderCard(entry, () => undefined);

    expect(screen.getByRole("status").textContent).toBe("Saving");
    expect(button("Discard")).toBeNull();
    await advance(30_000);
    expect(screen.getByRole("status").textContent).toBe("Still saving");
    expect(button("Edit")).not.toBeNull();
    expect(screen.queryAllByRole("button", { name: serverControls })).toEqual(
      [],
    );

    press("Discard");
    expect(readPendingComment(EPIC_ID, threadIdOf(entry))).toBeNull();
    expect(
      screen.getAllByRole("button", { name: serverControls }),
    ).not.toHaveLength(0);
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(60_000);
    expect(session.sends).toHaveLength(0);
  });

  it("offers no Edit on Still saving once a send has left", async () => {
    renderCard(await pressComment({}), () => undefined);
    await advance(30_000);

    expect(screen.getByRole("status").textContent).toBe("Still saving");
    expect(button("Edit")).toBeNull();
    expect(button("Discard")).not.toBeNull();
  });

  it("offers Retry and Discard when the save could not be confirmed", async () => {
    session.answer = (request) => ({
      threadId: request.ids?.threadId ?? "",
      commentId: "another-comment",
    });
    const entry = await pressComment({});
    renderCard(entry, () => undefined);
    await advance(0);

    expect(screen.getByRole("alert").textContent).toBe(
      "This comment could not be confirmed.",
    );
    expect(button("Discard")).not.toBeNull();
    expect(button("Edit")).toBeNull();
    press("Retry");
    await advance(0);
    expect(session.sends).toHaveLength(2);
    expect(session.sends[1].request).toEqual(session.sends[0].request);
  });

  it.each([
    // These are refused only once the server found no comment with these ids.
    ...(
      [
        "E_COMMENT_BOARD_STALE",
        "E_COMMENT_TID_COLLISION",
        "E_COMMENT_BOARD_UNAVAILABLE",
      ] as const
    ).map((code) => ({ code, provesNoSave: true })),
    { code: "FORBIDDEN", provesNoSave: false } as const,
  ])(
    "offers what $code allows after a lost answer",
    async ({ code, provesNoSave }) => {
      session.answer = answerLost;
      renderCard(await pressComment({}), () => undefined);
      await advance(0);
      session.answer = answerError(code);
      await advance(2_000);

      const line = provesNoSave
        ? REFUSAL_LINES[code]
        : "This comment could not be confirmed.";
      if (line === null)
        expect(
          screen.getByTestId("pending-comment-computer-needed"),
        ).toBeDefined();
      else expect(screen.getByRole("alert").textContent).toBe(line);
      expect(button("Edit") !== null).toBe(provesNoSave);
      expect(button("Retry") !== null).toBe(!provesNoSave);
      expect(button("Discard")).not.toBeNull();
    },
  );

  it("offers Edit and Discard for a comment that never left", async () => {
    session.handshakeMinor = 3;
    renderCard(await pressComment({}), () => undefined);
    await advance(10 * 60_000);

    expect(screen.getByRole("alert").textContent).toBe(NEUTRAL);
    expect(button("Edit")).not.toBeNull();
    expect(button("Discard")).not.toBeNull();
    expect(button("Retry")).toBeNull();
  });

  it.each(PENDING_COMMENT_REFUSALS)(
    "offers Edit and Discard after %s, with no server text",
    async (code) => {
      await renderRefused(code, () => undefined);

      const line = REFUSAL_LINES[code];
      if (line === null)
        expect(
          screen.getByTestId("pending-comment-computer-needed"),
        ).toBeDefined();
      else expect(screen.getByRole("alert").textContent).toBe(line);
      expect(screen.queryByText(/transport text/)).toBeNull();
      expect(button("Edit")).not.toBeNull();
      expect(button("Discard")).not.toBeNull();
      expect(button("Retry")).toBeNull();
    },
  );

  /** A surface showing the artifact now, in another tile than the press. */
  function mountSurface(): void {
    onTestFinished(
      registerCommentEditor({
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        tileInstanceId: "tile-now",
        isActive: true,
        isOnScreen: true,
        draftOwner: { tileId: "tile-now" },
        reveal: () => true,
      }),
    );
  }

  const openDraft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];

  it.each([
    { code: "E_COMMENT_BOARD_STALE", selectAgain: true },
    { code: "E_INVALID_ARGUMENT", selectAgain: false },
  ] as const)(
    "reopens the box with its text in the surface mounted now on Edit after $code",
    async ({ code, selectAgain }) => {
      mountSurface();
      const onActivateAnchor = vi.fn<() => void>();
      const entry = await renderRefused(code, onActivateAnchor);

      press("Edit");

      expect(openDraft()).toMatchObject({
        tileId: "tile-now",
        content: CONTENT,
        anchor: entry.draft.anchor,
        selectAgain,
      });
      expect(openDraft()?.draftId).not.toBe(entry.draft.draftId);
      expect(onActivateAnchor).toHaveBeenCalledOnce();
      expect(readPendingComment(EPIC_ID, threadIdOf(entry))).toBeNull();
    },
  );

  it("reopens a comment that has not left, and then sends nothing", async () => {
    mountSurface();
    session.handshakeMinor = 3;
    renderCard(await pressComment({}), () => undefined);
    await advance(30_000);

    press("Edit");

    expect(openDraft()?.content).toEqual(CONTENT);
    session.handshakeMinor = 4;
    recordCommentVersion(4);
    await advance(10 * 60_000);
    expect(session.sends).toHaveLength(0);
  });

  it("disables Edit until a surface shows the artifact", async () => {
    await renderRefused("E_INVALID_ARGUMENT", () => undefined);
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit.hasAttribute("disabled")).toBe(true);

    act(() => {
      mountSurface();
    });

    expect(edit.hasAttribute("disabled")).toBe(false);
  });

  it("changes nothing on Edit when the person keeps another draft", async () => {
    mountSurface();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    const entry = await renderRefused("E_INVALID_ARGUMENT", () => undefined);
    const other = pendingDraft({ draftId: "other-draft", content: CONTENT });
    act(() => {
      useAnchoredDraftStore.getState().setDraft(EPIC_ID, other);
    });

    press("Edit");

    expect(confirm).toHaveBeenCalledOnce();
    expect(openDraft()).toBe(other);
    expect(readPendingComment(EPIC_ID, threadIdOf(entry))).not.toBeNull();
  });

  it("opens the box at the pin in the tile that takes the draft", async () => {
    mountSurface();
    const entry = await renderRefused("E_INVALID_ARGUMENT", () => undefined);
    const tiles = document.createElement("div");
    document.body.appendChild(tiles);
    onTestFinished(() => tiles.remove());
    for (const [tileId, x] of [
      ["tile-other", 1],
      ["tile-now", 40],
    ] as const) {
      const tile = document.createElement("div");
      tile.dataset.tileInstanceId = tileId;
      const pin = document.createElement("button");
      pin.dataset.commentPin = threadIdOf(entry);
      pin.getBoundingClientRect = () => new DOMRect(x, 2, 3, 4);
      tile.append(pin);
      tiles.append(tile);
    }

    press("Edit");

    expect(openDraft()?.rect).toEqual({ x: 40, y: 2, width: 3, height: 4 });
  });

  it("removes the comment on Discard", async () => {
    const entry = await renderRefused("E_INVALID_ARGUMENT", () => undefined);

    press("Discard");

    expect(readPendingComment(EPIC_ID, threadIdOf(entry))).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

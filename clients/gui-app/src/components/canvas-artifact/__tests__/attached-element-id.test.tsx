// The id an element gets once its comment is attached to a chat: the real
// selection provider, board frames, comment box and edit hook, with only the
// pages and the computer faked.
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { onScreen } from "@/components/sandbox/__tests__/served-page-test-support";
import type { AnchoredDraftSendToChatSurface } from "@/components/comments/anchored-draft-send-to-chat";
import {
  EPIC_ID,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { appLogger } from "@/lib/logger";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { withElementTid } from "@/stores/comments/attached-comment-revision-store";
import type { CanvasSelection } from "../canvas-selection-store";
import {
  BOARD,
  BOARD_HTML,
  framesOf,
  installLiveCommentHooks,
  openLiveBoards,
  sha256,
  type LiveBoards,
} from "./live-board-test-support";
import {
  becomeUnverified,
  LOSSES_OF_THE_RIGHT_TO_WRITE,
} from "./canvas-edit-test-support";
import { fields, holdEdits, pageTexts, retype } from "./live-board-retype";
import { titleOf } from "./live-board-title";

const attached = vi.hoisted(() => ({
  /** No routing of an element edit needs a computer today. */
  computerNeeded: false,
  /** The comments attached so far, oldest first. */
  comments: new Array<CanvasAnnotationRecord>(),
  /** What the attached selection's element is said to be, beyond the pick. */
  element: {} as Partial<CanvasSelection["element"]>,
}));

vi.mock("@/hooks/host/use-computer-needed", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-computer-needed")>();
  return {
    ...actual,
    useComputerNeededFor: (host: string | null, method: string) =>
      actual.useComputerNeededFor(host, method) ||
      (attached.computerNeeded && method === "epic.editArtboard"),
  };
});
// Attaching to a chat needs the app's host runtime. The stand-in records the
// comment as an attach does and hands it to the real hook.
vi.mock("@/components/comments/anchored-draft-send-to-chat", async () => {
  const { useAttachedElementId } = await import("../use-attached-element-id");
  const { canvasSelectionAnnotationRecord } =
    await import("../canvas-annotation-send");
  function Attach(props: {
    readonly surface: AnchoredDraftSendToChatSurface;
    readonly selection: CanvasSelection;
    readonly onSent: () => void;
  }) {
    const { scope, revisions, authorityFor } = props.surface;
    const startGivingId = useAttachedElementId(scope.artifactId, revisions);
    return (
      <button
        type="button"
        onClick={() => {
          const giveId = startGivingId();
          const selection = {
            ...props.selection,
            element: { ...props.selection.element, ...attached.element },
          };
          const record = canvasSelectionAnnotationRecord(
            scope,
            selection,
            {
              source: {
                kind: "text",
                text: "",
                mediaType: "text/html",
                networkPolicy: "open",
              },
              authority: authorityFor(selection.boardPath),
            },
            "",
          );
          attached.comments.push(record);
          giveId(record.annotationId, selection);
          // The box closes as it does once the real attach has landed.
          props.onSent();
        }}
      >
        Attach
      </button>
    );
  }
  return {
    AnchoredDraftSendToChatSlot: (props: {
      readonly surface: AnchoredDraftSendToChatSurface | null;
      readonly selection: CanvasSelection | null;
      readonly onSent: () => void;
    }) =>
      props.surface === null || props.selection === null ? null : (
        <Attach
          surface={props.surface}
          selection={props.selection}
          onSent={props.onSent}
        />
      ),
  };
});
// The selection bar's Send to needs the app's host runtime too.
vi.mock("../canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

let session: CommentSession;
installLiveCommentHooks((opened) => {
  session = opened;
});
beforeEach(() => {
  attached.comments.length = 0;
  attached.element = {};
  attached.computerNeeded = false;
});

const SOMEONE_ELSES = "<main><p>One</p><p>Theirs</p></main>";

function openTask(): OpenEpicStoreHandle {
  const task = getOpenEpicRegistry().peek(EPIC_ID);
  if (task === null) throw new Error("the task has no session");
  return task;
}

function setRole(role: PermissionRole | null): void {
  openTask().store.setState({
    permissionRole: role,
    confirmedPermissionRole: role,
  });
}

async function openEditable(html: string): Promise<LiveBoards> {
  const boards = await openLiveBoards(session, { [BOARD]: html });
  setRole("editor");
  session.editAnswer = boards.files.edit;
  return boards;
}

const openEditableBoard = (): Promise<LiveBoards> => openEditable(BOARD_HTML);

/** Picks an element and waits for its comment box. */
async function pick(boards: LiveBoards, index: number): Promise<void> {
  boards.pointAt(BOARD, index);
  await boards.until(() =>
    expect(screen.getByRole("button", { name: "Attach" })).toBeDefined(),
  );
}

const pressAttach = () =>
  fireEvent.click(screen.getByRole("button", { name: "Attach" }));

/** Picks an element and attaches a comment on it; answers when it was pressed. */
async function attach(boards: LiveBoards, index: number): Promise<number> {
  await pick(boards, index);
  const pressedAt = Date.now();
  pressAttach();
  return pressedAt;
}

/** The computer takes each edit as it arrives, and its answer waits here. */
function holdEditAnswers(boards: LiveBoards): Array<() => void> {
  const held: Array<() => void> = [];
  session.editAnswer = (request) => {
    const answer = boards.files.edit(request);
    return new Promise<EpicEditArtboardResponse>((resolve) => {
      held.push(() => resolve(answer));
    });
  };
  return held;
}

/** The id the attached comment is known by now, if any. */
function idOf(comment: number): string | null {
  return withElementTid(attached.comments[comment]).elements[0].tid;
}

async function untilIdOf(boards: LiveBoards, comment: number): Promise<string> {
  await boards.until(() => expect(idOf(comment)).not.toBeNull());
  await boards.settle();
  const tid = idOf(comment);
  if (tid === null) throw new Error("no id");
  return tid;
}

const withIdOnTwo = (tid: string): string =>
  `<main><p>One</p><p data-tid="${tid}">Two</p></main>`;

const tidsOnPage = (boards: LiveBoards) =>
  boards.page(BOARD).elements.map(({ tid }) => tid);

describe("an element whose comment was attached to a chat", () => {
  it("gets an id in the file and on the page, which is not loaded again when that file arrives", async () => {
    const boards = await openEditableBoard();
    const page = onScreen(titleOf(BOARD));

    await attach(boards, 1);
    const tid = await untilIdOf(boards, 0);

    expect(session.edits.map(({ edit }) => edit.kind)).toEqual([
      "insert-tid-only",
    ]);
    expect(boards.files.text(BOARD)).toBe(withIdOnTwo(tid));
    expect(tidsOnPage(boards)).toEqual([null, tid]);
    await boards.show(BOARD);
    expect(framesOf(BOARD)).toEqual([page]);
  });

  it("keeps the page when the new file is served before the answer, and loads someone else's later one", async () => {
    const boards = await openEditableBoard();
    const page = onScreen(titleOf(BOARD));
    const held = holdEditAnswers(boards);

    await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    await boards.show(BOARD);
    expect(framesOf(BOARD)).toEqual([page]);
    held[0]();
    const tid = await untilIdOf(boards, 0);

    expect(tidsOnPage(boards)).toEqual([null, tid]);
    expect(framesOf(BOARD)).toEqual([page]);
    boards.files.write(BOARD, SOMEONE_ELSES);
    await boards.show(BOARD);
    expect(framesOf(BOARD)).toHaveLength(2);
  });

  it("loads someone else's file served meanwhile once the answer is that the element is stale", async () => {
    const boards = await openEditableBoard();
    const warn = vi.spyOn(appLogger, "warn");
    const toasts = [vi.spyOn(toast, "error"), vi.spyOn(toast, "warning")];
    let answer = (): void => undefined;
    session.editAnswer = (request) =>
      new Promise<EpicEditArtboardResponse>((resolve) => {
        answer = () => resolve(boards.files.edit(request));
      });

    await attach(boards, 1);
    await boards.until(() => expect(session.edits).toHaveLength(1));
    boards.files.write(BOARD, SOMEONE_ELSES);
    await boards.show(BOARD);
    answer();
    await boards.until(() => expect(warn).toHaveBeenCalledOnce());

    expect(framesOf(BOARD)).toHaveLength(2);
    await boards.serveReplacement(BOARD);
    expect(boards.page(BOARD).elements.map(({ text }) => text)).toEqual([
      "One",
      "Theirs",
    ]);
    expect(boards.files.text(BOARD)).toBe(SOMEONE_ELSES);
    expect(idOf(0)).toBeNull();
    for (const shown of toasts) expect(shown).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("loads the served file 5 seconds after asking, when no answer has come", async () => {
    const boards = await openEditableBoard();
    const held = holdEditAnswers(boards);

    const pressedAt = await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    await boards.show(BOARD);
    await act(() =>
      vi.advanceTimersByTimeAsync(pressedAt + 4_999 - Date.now()),
    );
    expect(framesOf(BOARD)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(framesOf(BOARD)).toHaveLength(2);

    await boards.serveReplacement(BOARD);
    const loaded = framesOf(BOARD);
    held[0]();
    await untilIdOf(boards, 0);

    expect(framesOf(BOARD)).toEqual(loaded);
    expect(
      boards
        .page(BOARD)
        .served.requests.filter(
          ({ method }) => method === "traycer/canvas/stamp-tid",
        ),
    ).toEqual([]);
  });

  it.each(["before", "after"] as const)(
    "loads the file that is put back without the id, the id's file served %s the answer",
    async (order) => {
      const boards = await openEditableBoard();
      const held = holdEditAnswers(boards);

      await attach(boards, 1);
      await boards.until(() => expect(held).toHaveLength(1));
      if (order === "before") await boards.show(BOARD);
      held[0]();
      await untilIdOf(boards, 0);
      if (order === "after") await boards.show(BOARD);
      expect(framesOf(BOARD)).toHaveLength(1);

      boards.files.write(BOARD, BOARD_HTML);
      await boards.show(BOARD);
      expect(framesOf(BOARD)).toHaveLength(2);

      // A pick on that page is on that file, not the one that had the id.
      await boards.serveReplacement(BOARD);
      session.editAnswer = boards.files.edit;
      await attach(boards, 1);
      const tid = await untilIdOf(boards, 1);
      expect(session.edits[1].servedSha256).toBe(sha256(BOARD_HTML));
      expect(boards.files.text(BOARD)).toBe(withIdOnTwo(tid));
    },
  );

  it.each(["before", "after"] as const)(
    "gets its own id for each of two elements, each file served %s its answer",
    async (order) => {
      const boards = await openEditableBoard();
      const page = onScreen(titleOf(BOARD));
      // The computer writes the file as the edit arrives, or only as it answers.
      const held: ReadonlyArray<() => void | Promise<void>> =
        order === "before"
          ? holdEditAnswers(boards)
          : holdEdits(session, boards);

      await attach(boards, 1);
      await boards.until(() => expect(held).toHaveLength(1));
      await attach(boards, 0);
      if (order === "before") await boards.show(BOARD);
      await held[0]();
      await boards.until(() => expect(held).toHaveLength(2));
      await boards.show(BOARD);
      await held[1]();
      const first = await untilIdOf(boards, 0);
      const second = await untilIdOf(boards, 1);

      expect(boards.files.text(BOARD)).toBe(
        `<main><p data-tid="${second}">One</p><p data-tid="${first}">Two</p></main>`,
      );
      expect(tidsOnPage(boards)).toEqual([second, first]);
      await boards.show(BOARD);
      expect(framesOf(BOARD)).toEqual([page]);
    },
  );

  it("takes a text edit of another element, asked for while its answer is out, and keeps the page", async () => {
    const boards = await openEditableBoard();
    const page = onScreen(titleOf(BOARD));
    const held = holdEditAnswers(boards);

    await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    boards.setCommenting(false);
    await retype(boards, 0, "One", "Uno");
    await boards.show(BOARD);
    held[0]();
    await boards.until(() => expect(held).toHaveLength(2));
    held[1]();
    await boards.until(() => expect(fields()).toEqual([]));
    const tid = await untilIdOf(boards, 0);

    const text = boards.files.text(BOARD);
    expect(text).toMatch(
      new RegExp(
        `^<main><p data-tid="[^"]+">Uno</p><p data-tid="${tid}">Two</p></main>$`,
      ),
    );
    expect(pageTexts(boards)).toEqual(["Uno", "Two"]);
    expect(tidsOnPage(boards)[1]).toBe(tid);
    await boards.show(BOARD);
    expect(framesOf(BOARD)).toEqual([page]);
  });

  it("shows the file as it is after it is put back between two answers, and attaches on that revision", async () => {
    const boards = await openEditableBoard();
    const held = holdEdits(session, boards);

    await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    await attach(boards, 0);
    await held[0]();
    await boards.until(() => expect(held).toHaveLength(2));
    await boards.show(BOARD);
    boards.files.write(BOARD, BOARD_HTML);
    await boards.show(BOARD);
    await held[1]();

    await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
    await boards.serveReplacement(BOARD);
    expect(tidsOnPage(boards)).toEqual([null, null]);
    session.editAnswer = boards.files.edit;
    await attach(boards, 1);
    const tid = await untilIdOf(boards, 2);
    expect(session.edits[2].servedSha256).toBe(sha256(BOARD_HTML));
    expect(boards.files.text(BOARD)).toBe(withIdOnTwo(tid));
  });

  it.each(["stamp-tid", "shift-markers"])(
    "is loaded again from the file when the page refuses %s",
    async (refused) => {
      const boards = await openEditableBoard();
      boards.page(BOARD).refused.add(`traycer/canvas/${refused}`);

      await attach(boards, 0);
      const tid = await untilIdOf(boards, 0);
      expect(boards.files.text(BOARD)).toBe(
        `<main><p data-tid="${tid}">One</p><p>Two</p></main>`,
      );
      await boards.show(BOARD);

      await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
      await boards.serveReplacement(BOARD);
      expect(tidsOnPage(boards)).toEqual([tid, null]);
    },
  );

  it.each([
    { reason: "the person has no role on the task", role: null },
    { reason: "a computer is needed", computerNeeded: true },
    { reason: "it has an id", element: { tid: "own" } },
    { reason: "a script made it", element: { generated: true } },
    { reason: "it has no marker", element: { marker: null } },
    { reason: "it is the page's html", element: { tagName: "html" } },
    { reason: "it is the page's body", element: { tagName: "body" } },
  ])(
    "asks the computer for nothing when $reason",
    async ({ role, computerNeeded, element }) => {
      const boards = await openEditableBoard();
      const warn = vi.spyOn(appLogger, "warn");
      if (role !== undefined) setRole(role);
      attached.computerNeeded = computerNeeded === true;
      attached.element = element ?? {};

      await attach(boards, 1);
      await boards.settle();

      expect(attached.comments).toHaveLength(1);
      expect(session.edits).toEqual([]);
      // Not asked, rather than asked and refused on the way.
      expect(warn).not.toHaveBeenCalled();
    },
  );
});

describe("the id for an attached comment's element, which nobody asked for", () => {
  const WENT_WITHOUT = "[comments] attached element got no id";

  it("is not asked for when the session is already unverified at the press", async () => {
    const boards = await openEditableBoard();
    const warn = vi.spyOn(appLogger, "warn");
    const toasts = [vi.spyOn(toast, "error"), vi.spyOn(toast, "warning")];

    await pick(boards, 1);
    act(becomeUnverified);
    pressAttach();
    await boards.settle();

    expect(attached.comments).toHaveLength(1);
    expect(session.edits).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    for (const shown of toasts) expect(shown).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(LOSSES_OF_THE_RIGHT_TO_WRITE)(
    "is not sent once its turn comes when $loss while it waits",
    async ({ lose }) => {
      const boards = await openEditableBoard();
      const warn = vi.spyOn(appLogger, "warn");
      const toasts = [vi.spyOn(toast, "error"), vi.spyOn(toast, "warning")];
      const held = holdEditAnswers(boards);

      await attach(boards, 1);
      await boards.until(() => expect(held).toHaveLength(1));
      await attach(boards, 0);
      act(() => lose(openTask()));
      held[0]();
      // The one waiting has ended, either refused here or sent to the computer.
      await boards.until(() =>
        expect(
          session.edits.length +
            warn.mock.calls.filter(([message]) => message === WENT_WITHOUT)
              .length,
        ).toBe(2),
      );

      expect(session.edits).toHaveLength(1);
      expect(idOf(1)).toBeNull();
      for (const shown of toasts) expect(shown).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each([
    { session: "stays verified", onThisComputer: false },
    {
      session: "is unverified on a task that lives on this computer",
      onThisComputer: true,
    },
  ])(
    "is asked for, at once and after a wait, when the session $session",
    async ({ onThisComputer }) => {
      const boards = await openEditableBoard();
      const held = holdEditAnswers(boards);
      if (onThisComputer)
        act(() => {
          openTask().store.setState({ durabilityStatus: "local" });
          becomeUnverified();
        });

      await attach(boards, 1);
      await boards.until(() => expect(held).toHaveLength(1));
      await attach(boards, 0);
      held[0]();
      await boards.until(() => expect(held).toHaveLength(2));
      held[1]();
      const first = await untilIdOf(boards, 0);
      const second = await untilIdOf(boards, 1);

      expect(boards.files.text(BOARD)).toBe(
        `<main><p data-tid="${second}">One</p><p data-tid="${first}">Two</p></main>`,
      );
    },
  );

  it("leaves a person's own text edit to be sent when the session becomes unverified while it waits", async () => {
    const boards = await openEditableBoard();
    const held = holdEditAnswers(boards);

    await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    boards.setCommenting(false);
    await retype(boards, 0, "One", "Uno");
    act(becomeUnverified);
    held[0]();
    await boards.until(() => expect(held).toHaveLength(2));
    held[1]();
    await boards.until(() => expect(fields()).toEqual([]));

    expect(session.edits[1].edit.kind).not.toBe("insert-tid-only");
    expect(boards.files.text(BOARD)).toContain(">Uno</p>");
  });
});

describe("the page kept while ids and a text edit are written", () => {
  const THREE_ROWS = "<main><p>One</p><p>Two</p><p>Three</p></main>";

  it.each([
    { file: "goes back to having only the first id", goesBack: true },
    { file: "only goes forward", goesBack: false },
  ])(
    "shows what the file says after the last answer when the file $file",
    async ({ goesBack }) => {
      const boards = await openEditable(THREE_ROWS);
      const page = onScreen(titleOf(BOARD));
      const held = holdEditAnswers(boards);

      // All three are pressed before the first answer.
      await attach(boards, 1);
      boards.setCommenting(false);
      await retype(boards, 0, "One", "Uno");
      boards.setCommenting(true);
      await attach(boards, 2);
      await boards.until(() => expect(held).toHaveLength(1));
      const withFirstId = boards.files.text(BOARD);
      await boards.show(BOARD);
      held[0]();
      await boards.until(() => expect(held).toHaveLength(2));
      await boards.show(BOARD);
      held[1]();
      await boards.until(() => expect(held).toHaveLength(3));
      await boards.show(BOARD);
      if (goesBack) {
        boards.files.write(BOARD, withFirstId);
        await boards.show(BOARD);
      }
      expect(framesOf(BOARD)).toEqual([page]);
      held[2]();
      const first = await untilIdOf(boards, 0);
      const last = await untilIdOf(boards, 1);

      if (goesBack) {
        await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
        await boards.serveReplacement(BOARD);
        expect(boards.files.text(BOARD)).toBe(withFirstId);
        expect(pageTexts(boards)).toEqual(["One", "Two", "Three"]);
        expect(tidsOnPage(boards)).toEqual([null, first, null]);
      } else {
        await boards.show(BOARD);
        expect(framesOf(BOARD)).toEqual([page]);
        expect(pageTexts(boards)).toEqual(["Uno", "Two", "Three"]);
        expect(tidsOnPage(boards).slice(1)).toEqual([first, last]);
      }
    },
  );

  it("is loaded again 5 seconds after the first press, however late the second one comes", async () => {
    const boards = await openEditableBoard();
    const held = holdEditAnswers(boards);

    const pressedAt = await attach(boards, 1);
    await boards.until(() => expect(held).toHaveLength(1));
    await act(() =>
      vi.advanceTimersByTimeAsync(pressedAt + 4_000 - Date.now()),
    );
    await attach(boards, 0);
    await boards.show(BOARD);
    await act(() =>
      vi.advanceTimersByTimeAsync(pressedAt + 4_999 - Date.now()),
    );
    expect(framesOf(BOARD)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(framesOf(BOARD)).toHaveLength(2);
  });

  /** An id is written on the second row, and the app is not served that file. */
  async function openBoardAheadOfItsSource(): Promise<LiveBoards> {
    const boards = await openEditableBoard();
    await attach(boards, 1);
    await untilIdOf(boards, 0);
    return boards;
  }

  it("is loaded again once when an id is refused on a file put back to what the app last had", async () => {
    const boards = await openBoardAheadOfItsSource();
    const page = onScreen(titleOf(BOARD));
    boards.files.write(BOARD, BOARD_HTML);

    await attach(boards, 0);

    await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
    await boards.serveReplacement(BOARD);
    const loaded = framesOf(BOARD);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).not.toBe(page);
    expect(attached.comments).toHaveLength(2);
    expect(idOf(1)).toBeNull();
    expect(tidsOnPage(boards)).toEqual([null, null]);
    expect(boards.files.text(BOARD)).toBe(BOARD_HTML);

    await attach(boards, 0);
    const tid = await untilIdOf(boards, 2);
    expect(boards.files.text(BOARD)).toBe(
      `<main><p data-tid="${tid}">One</p><p>Two</p></main>`,
    );
    expect(framesOf(BOARD)).toEqual(loaded);
  });

  it.each([
    { page: "was never edited", editedFirst: false },
    { page: "took in an id the app has been served", editedFirst: true },
  ])(
    "waits for the new file when an id is refused on a page that $page",
    async ({ editedFirst }) => {
      const boards = await openEditableBoard();
      const page = onScreen(titleOf(BOARD));
      const warn = vi.spyOn(appLogger, "warn");
      if (editedFirst) {
        await attach(boards, 1);
        await untilIdOf(boards, 0);
        await boards.show(BOARD);
      }
      boards.files.write(BOARD, SOMEONE_ELSES);

      await attach(boards, 0);
      await boards.until(() => expect(warn).toHaveBeenCalled());
      await boards.settle();
      expect(framesOf(BOARD)).toEqual([page]);

      await boards.show(BOARD);
      await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
      await boards.serveReplacement(BOARD);
      expect(framesOf(BOARD)).toHaveLength(1);
      expect(framesOf(BOARD)[0]).not.toBe(page);
    },
  );

  it("is not loaded again when a person's own text edit is refused on a file put back", async () => {
    const boards = await openBoardAheadOfItsSource();
    const page = onScreen(titleOf(BOARD));
    boards.files.write(BOARD, BOARD_HTML);

    boards.setCommenting(false);
    await retype(boards, 0, "One", "Uno");
    // The reader is told of this one, beside the field.
    await boards.until(() =>
      expect(screen.getByText(/The artboard changed/)).toBeDefined(),
    );

    expect(session.edits[1].edit.kind).toBe("set-text-node");
    expect(boards.files.text(BOARD)).toBe(BOARD_HTML);
    expect(framesOf(BOARD)).toEqual([page]);
  });
});

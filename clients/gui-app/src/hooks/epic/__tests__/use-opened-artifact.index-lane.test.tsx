/**
 * The end of an editor's opening when what it opened on is replaced by another
 * index session or authority epoch whose rows read the same, as the hook tells
 * a caller that has not closed yet.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  ROOT_LEVEL,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  renameBaselineOf,
  useOpenedArtifact,
} from "@/hooks/epic/use-opened-artifact";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { connectedIndexSession } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";

const opened: ArtifactIndexSession[] = [];

/** A session whose index lists `doc`, as every session here does. */
async function sessionWithDoc() {
  const connected = await connectedIndexSession("epic-1");
  opened.push(connected.session);
  connected.lane.upsert([entryOf("doc", { title: "Design doc" })]);
  return connected;
}

function Editor(props: {
  readonly session: ArtifactIndexSession;
  readonly fromRow: boolean;
  readonly onEnded: () => void;
}) {
  const drawn = props.fromRow
    ? listedArtifactsOf(props.session.store.getState(), "doc")[0]
    : undefined;
  const { writable, openedOn } = useOpenedArtifact({
    session: props.session,
    nodeId: "doc",
    fromRow: props.fromRow,
    ...(drawn === undefined ? {} : { rowBaseline: renameBaselineOf(drawn) }),
    open: true,
    onEnded: props.onEnded,
  });
  return (
    <>
      <output>{writable ? "writable" : "blocked"}</output>
      <span data-testid="opened-on">
        {openedOn?.identity.createdAt ?? "nothing"}
      </span>
    </>
  );
}

/** An editor that stays open whatever it is told. */
function editorOn(
  session: ArtifactIndexSession,
  fromRow: boolean,
  onEnded: () => void,
) {
  return (
    <ArtifactIndexSessionContext.Provider value={session}>
      <Editor session={session} fromRow={fromRow} onEnded={onEnded} />
    </ArtifactIndexSessionContext.Provider>
  );
}

async function writable(): Promise<void> {
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("writable"),
  );
}

/** What doc's pin holds and what its level lists, by creation time. */
function createdAtOf(session: ArtifactIndexSession) {
  const state = session.store.getState();
  const answer = state.pins["doc"]?.answer;
  return {
    pin: answer?.state === "live" ? answer.row.artifact.createdAt : null,
    listed: listedArtifactsOf(state, "doc").map((row) => row.createdAt),
  };
}

afterEach(() => {
  cleanup();
  for (const session of opened.splice(0)) session.dispose();
});

describe("an editor's artifact when the same row comes back as another's", () => {
  it("ends under a new authority epoch of the same session", async () => {
    const { lane, session } = await sessionWithDoc();
    const onEnded = vi.fn();
    render(editorOn(session, false, onEnded));
    await writable();
    expect(onEnded).not.toHaveBeenCalled();

    act(() => lane.changeAuthorityEpoch("epoch-2"));

    await waitFor(() => expect(session.pinAnswerConfirmed("doc")).toBe(true));
    expect(session.store.getState().authorityEpoch).toBe("epoch-2");
    expect(onEnded).toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("blocked");
  });

  it("ends under another session at the same epoch", async () => {
    const first = await sessionWithDoc();
    const second = await sessionWithDoc();
    second.session.acquirePin("doc", "row");
    await waitFor(() =>
      expect(second.session.pinAnswerConfirmed("doc")).toBe(true),
    );
    expect(second.session.store.getState().authorityEpoch).toBe(
      first.session.store.getState().authorityEpoch,
    );
    const onEnded = vi.fn();
    const view = render(editorOn(first.session, false, onEnded));
    await writable();
    expect(onEnded).not.toHaveBeenCalled();

    view.rerender(editorOn(second.session, false, onEnded));

    expect(onEnded).toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("blocked");
  });
});

const OPENERS = [
  { opener: "a list row", fromRow: true },
  { opener: "a tab", fromRow: false },
];

function openedOn(): string | null {
  return screen.getByTestId("opened-on").textContent;
}

describe("what an editor says it opened on", () => {
  it.each(OPENERS)(
    "is, for $opener, the one of a listed row and a confirmed pin that it draws",
    async ({ fromRow }) => {
      const { lane, session } = await sessionWithDoc();
      session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      session.acquirePin("doc", "row");
      await waitFor(() => expect(session.pinAnswerConfirmed("doc")).toBe(true));
      // One pins frame rewritten: the pin hears of a replacement ahead of the
      // level that lists the row.
      const sent = lane.session.deliveredFrames.findLast(
        (frame) =>
          frame.kind === "pins" &&
          frame.answers.some((entry) => entry.artifactId === "doc"),
      );
      if (sent?.kind !== "pins") throw new Error("the pin has no answer");
      lane.session.deliver({
        ...sent,
        answers: sent.answers.map((entry) =>
          entry.answer.state !== "live"
            ? entry
            : {
                ...entry,
                answer: {
                  ...entry.answer,
                  row: {
                    ...entry.answer.row,
                    artifact: { ...entry.answer.row.artifact, createdAt: 2 },
                  },
                },
              },
        ),
      });
      await waitFor(() =>
        expect(createdAtOf(session)).toEqual({ pin: 2, listed: [1] }),
      );
      expect(session.pinAnswerConfirmed("doc")).toBe(true);

      const onEnded = vi.fn();
      render(editorOn(session, fromRow, onEnded));

      expect(openedOn()).toBe(fromRow ? "1" : "2");
      expect(screen.getByRole("status").textContent).toBe(
        fromRow ? "blocked" : "writable",
      );
      expect(onEnded).toHaveBeenCalledTimes(fromRow ? 1 : 0);
    },
  );

  it.each(OPENERS)(
    "keeps the drawn creation for $opener only when that opener draws it from the retained pin",
    async ({ fromRow }) => {
      const { lane, session } = await sessionWithDoc();
      session.acquirePin("doc", "row");
      await waitFor(() => expect(session.pinAnswerConfirmed("doc")).toBe(true));
      const earlier = lane.session.deliveredFrames.findLast(
        (frame) => frame.kind === "pins",
      );
      if (earlier === undefined) throw new Error("the pin has no answer");
      // The pin hears of the replacement during a hold, and then of the
      // earlier creation last.
      act(() => lane.setIndexConfirmed(false));
      act(() => {
        lane.upsert([entryOf("doc", { title: "Design doc", createdAt: 2 })]);
      });
      await waitFor(() => expect(createdAtOf(session).pin).toBe(2));
      act(() => lane.session.deliver(earlier));
      lane.mode = "queued";
      act(() => lane.setIndexConfirmed(true));
      await waitFor(() =>
        expect(session.store.getState().indexConfirmed).toBe(true),
      );
      expect(createdAtOf(session)).toEqual({ pin: 1, listed: [] });
      expect(session.pinAnswerConfirmed("doc")).toBe(false);
      const onEnded = vi.fn();
      render(editorOn(session, fromRow, onEnded));
      expect(openedOn()).toBe(fromRow ? "nothing" : "1");
      expect(onEnded).not.toHaveBeenCalled();

      act(() => {
        lane.mode = "sync";
        lane.flush();
      });
      await waitFor(() => expect(session.pinAnswerConfirmed("doc")).toBe(true));

      // A tab drew the earlier creation, so the answer replaces it.
      if (fromRow) {
        await waitFor(() => expect(openedOn()).toBe("2"));
        expect(onEnded).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(onEnded).toHaveBeenCalled());
        expect(openedOn()).toBe("1");
      }
    },
  );
});

describe("an editor's artifact when its level lists another creation", () => {
  it.each(OPENERS)(
    "keeps $opener's editor writable while the pin's present answer is the creation it opened on",
    async ({ fromRow }) => {
      const { lane, session } = await sessionWithDoc();
      session.acquirePin("doc", "row");
      await waitFor(() => expect(session.pinAnswerConfirmed("doc")).toBe(true));
      const earlier = lane.session.deliveredFrames.findLast(
        (frame) => frame.kind === "pins",
      );
      if (earlier === undefined) throw new Error("the pin has no answer");
      // The pin hears of the replacement and then of the earlier creation
      // last, before any level is held to list the row.
      act(() => {
        lane.upsert([entryOf("doc", { title: "Design doc", createdAt: 2 })]);
      });
      await waitFor(() => expect(createdAtOf(session).pin).toBe(2));
      act(() => lane.session.deliver(earlier));
      expect(createdAtOf(session)).toEqual({ pin: 1, listed: [] });
      const onEnded = vi.fn();
      render(editorOn(session, fromRow, onEnded));
      expect(openedOn()).toBe("1");

      act(() => {
        session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
      });
      await waitFor(() =>
        expect(createdAtOf(session)).toEqual({ pin: 1, listed: [2] }),
      );

      expect(session.pinAnswerConfirmed("doc")).toBe(true);
      expect(screen.getByRole("status").textContent).toBe("writable");
      expect(onEnded).not.toHaveBeenCalled();

      // A hold leaves that row listed, and the index says nothing during it.
      act(() => lane.setIndexConfirmed(false));
      expect(createdAtOf(session).listed).toEqual([2]);
      expect(session.pinAnswerConfirmed("doc")).toBe(false);
      expect(screen.getByRole("status").textContent).toBe("blocked");
      expect(onEnded).not.toHaveBeenCalled();
    },
  );
});

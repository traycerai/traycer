import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasSubscribeClientFrameSchemaV11 } from "@traycer/protocol/host/epic/canvas-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { CanvasOutstandingCommands } from "../canvas-outstanding-commands";
import { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  BOARD,
  FakePeer,
  layout,
  NOTE,
  NOTE_AND_BOARD,
  openOn,
  type SentFrame,
} from "./canvas-peer-test-support";

describe("RecordsCanvasLayoutStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes an edit made while no peer serves the task to the next one, once", () => {
    const computer = new FakePeer(1, "computer");
    const pool = new FakePeer(1, POOL_HOST_ID);
    const store = openOn(computer, NOTE_AND_BOARD);

    store.setPeer(null);
    expect(store.getSnapshot().readOnly).toBe(false);
    store.setNoteText("n", "typed during the drop");
    expect(store.getSnapshot().layout.notes.n.text).toBe(
      "typed during the drop",
    );
    expect(store.hasUnsentEdits()).toBe(true);
    expect(computer.last.edits()).toEqual([]);

    store.setPeer(pool);
    expect(pool.last.params().seenPosition).toBe(10);
    expect(pool.last.edits()).toEqual([]);
    pool.last.snapshot(layout(NOTE, BOARD), 12, 0);
    pool.last.snapshot(layout(NOTE, BOARD), 12, 0);
    expect(pool.last.edits()).toEqual([
      expect.objectContaining({
        kind: "updateNote",
        editSeq: 1,
        basePosition: 10,
        patch: { text: "typed during the drop" },
      }),
    ]);
    expect(store.getSnapshot().layout.notes.n.text).toBe(
      "typed during the drop",
    );

    pool.last.snapshot(
      layout({ n: { ...NOTE.n, text: "typed during the drop" } }, BOARD),
      13,
      1,
    );
    expect(store.hasUnsentEdits()).toBe(false);
  });

  it("resends an edit whose answer was lost with the values of its first send", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.moveItems([{ boardPath: "a.html", x: 5, y: 6 }], []);
    store.setNoteText("n", "new");
    const [move, text] = peer.last.edits();
    expect([move.editSeq, text.editSeq]).toEqual([1, 2]);
    // The clock has not moved between the two edits.
    expect(Number(text.editedAt)).toBeGreaterThan(Number(move.editedAt));

    vi.setSystemTime(1_000_000_500_000);
    peer.last.status("reconnecting", null, null, null);
    peer.last.status("open", null, null, null);
    peer.last.sent.length = 0;
    peer.last.snapshot(layout(NOTE, BOARD), 20, 0);
    expect(peer.last.edits()).toEqual([move, text]);
  });

  it("sends only the latest value of each field, numbered without a gap", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.setPeer(null);
    store.setNoteText("n", "one");
    store.moveItems(
      [{ boardPath: "a.html", x: 1, y: 1 }],
      [{ noteId: "n", x: 1, y: 1 }],
    );
    store.setNoteText("n", "two");
    store.moveItems([{ boardPath: "a.html", x: 2, y: 2 }], []);
    store.setPeer(peer);
    peer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(
      peer.last.edits().map(({ editedAt: _editedAt, ...frame }) => frame),
    ).toMatchObject([
      { editSeq: 1, boards: [], notes: [{ noteId: "n", x: 1, y: 1 }] },
      { editSeq: 2, patch: { text: "two" } },
      { editSeq: 3, boards: [{ boardPath: "a.html", x: 2, y: 2 }], notes: [] },
    ]);
  });

  describe("sending an edit again to the computer that may have saved it", () => {
    const at = (x: number, y: number) => ({
      "a.html": { ...BOARD["a.html"], x, y },
    });
    /** Makes edits on `start`, loses the stream unanswered, reopens on `now`. */
    function resent(
      start: CanvasLayoutSnapshot,
      now: CanvasLayoutSnapshot,
      edit: (store: RecordsCanvasLayoutStore) => void,
    ): { store: RecordsCanvasLayoutStore; peer: FakePeer; edits: SentFrame[] } {
      const peer = new FakePeer(1, "computer");
      const store = new RecordsCanvasLayoutStore("task", "canvas");
      store.setPeer(peer);
      peer.last.snapshot(start, 10, 0);
      edit(store);
      store.setPeer(null);
      store.setPeer(peer);
      peer.last.snapshot(now, 11, 0);
      for (const frame of peer.last.edits())
        expect(canvasSubscribeClientFrameSchemaV11.parse(frame)).toEqual(frame);
      return { store, peer, edits: peer.last.edits() };
    }
    const move = (x: number, y: number) => (store: RecordsCanvasLayoutStore) =>
      store.moveItems([{ boardPath: "a.html", x, y }], []);

    it("sends it over the value from before and over its own", () => {
      const start = layout(NOTE, BOARD);
      expect(resent(start, start, move(5, 5)).edits).toHaveLength(1);
      expect(
        resent(start, layout(NOTE, at(5, 5)), move(5, 5)).edits,
      ).toHaveLength(1);
    });

    it("leaves someone else's value alone", () => {
      const { store, edits } = resent(
        layout(NOTE, BOARD),
        layout(NOTE, at(9, 9)),
        move(5, 5),
      );
      expect(edits).toEqual([]);
      expect(store.getSnapshot().layout.boards["a.html"].x).toBe(9);
      expect(store.hasUnsentEdits()).toBe(false);
    });

    it("sends it over a value someone else changed and changed back", () => {
      // The snapshot cannot tell this from an edit that never arrived.
      const start = layout(NOTE, BOARD);
      expect(resent(start, start, move(5, 5)).edits).toEqual([
        expect.objectContaining({
          boards: [{ boardPath: "a.html", x: 5, y: 5 }],
        }),
      ]);
    });

    it("moves an item only when nobody else moved it either way", () => {
      expect(
        resent(layout(NOTE, BOARD), layout(NOTE, at(9, 0)), move(5, 5)).edits,
      ).toEqual([]);
    });

    it("drops only the part someone else changed", () => {
      const theirs = { n: { ...NOTE.n, color: "#ff0000" } };
      const { edits } = resent(
        layout(NOTE, BOARD),
        layout(theirs, BOARD),
        (store) => {
          store.updateNote("n", { text: "mine", color: "#00ff00" }, false);
          store.moveItems(
            [{ boardPath: "a.html", x: 5, y: 5 }],
            [{ noteId: "n", x: 5, y: 5 }],
          );
        },
      );
      expect(edits).toEqual([
        expect.objectContaining({ patch: { text: "mine" } }),
        expect.objectContaining({ kind: "moveItems", editSeq: 2 }),
      ]);
    });

    it("does not clear a note's field that someone else has set since", () => {
      const colored = (color: string) =>
        layout({ n: { ...NOTE.n, text: "mine", color } }, BOARD);
      const { store, edits } = resent(
        layout(NOTE, BOARD),
        colored("#ff0000"),
        (next) => {
          next.updateNote("n", { text: "mine", color: "#00ff00" }, false);
          next.undo();
        },
      );
      expect(edits).toEqual([
        expect.objectContaining({ kind: "updateNote", patch: { text: "old" } }),
      ]);
      expect(edits[0].clear).toBeUndefined();
      expect(store.getSnapshot().layout.notes.n.color).toBe("#ff0000");
    });

    it("clears only the fields of a board that nobody else has set since", () => {
      const board = (fields: { title?: string; page?: string }) =>
        layout(NOTE, { "a.html": { ...BOARD["a.html"], ...fields } });
      const start = board({ title: "Old", page: "p" });
      const clearsOn = (now: CanvasLayoutSnapshot) => {
        const commands = new CanvasOutstandingCommands();
        commands.add(
          {
            editSeq: 1,
            stamp: { editedAt: 1, basePosition: 10 },
            frame: {
              kind: "setBoardMetadata",
              hasBinaryPayload: false,
              boardPath: "a.html",
              patch: { x: 5, y: 5 },
              clear: ["title", "page"],
            },
          },
          [start],
        );
        commands.endOpen();
        return commands
          .startOpen("computer", now, () => 1)
          .map(({ frame }) => ("clear" in frame ? frame.clear : undefined));
      };
      expect(clearsOn(start)).toEqual([["title", "page"]]);
      expect(clearsOn(board({ title: "Theirs", page: "p" }))).toEqual([
        ["page"],
      ]);
      expect(clearsOn(board({ title: "Theirs", page: "q" }))).toEqual([
        undefined,
      ]);
    });

    it("tells its own earlier value from someone else's", () => {
      const twice = (store: RecordsCanvasLayoutStore): void => {
        store.setNoteText("n", "one");
        store.setNoteText("n", "two");
      };
      const text = (value: string) =>
        layout({ n: { ...NOTE.n, text: value } }, BOARD);
      for (const shown of ["old", "one", "two"]) {
        const { store, edits } = resent(text("old"), text(shown), twice);
        expect(edits).toEqual([
          expect.objectContaining({ patch: { text: "two" } }),
        ]);
        expect(store.getSnapshot().layout.notes.n.text).toBe("two");
      }
      expect(resent(text("old"), text("theirs"), twice).edits).toEqual([]);
    });

    it("treats a chain of its own moves as one edit", () => {
      const moves = (store: RecordsCanvasLayoutStore): void => {
        for (const x of [1, 2, 3]) move(x, 0)(store);
      };
      // None, the first, the first two or all of them arrived.
      for (const x of [0, 1, 2, 3])
        expect(
          resent(layout(NOTE, at(0, 0)), layout(NOTE, at(x, 0)), moves).edits,
        ).toEqual([
          expect.objectContaining({
            boards: [{ boardPath: "a.html", x: 3, y: 0 }],
          }),
        ]);
      expect(
        resent(layout(NOTE, at(0, 0)), layout(NOTE, at(7, 0)), moves).edits,
      ).toEqual([]);
    });

    it("keeps one edit per field while a computer answers late", () => {
      const peer = new FakePeer(1, "computer");
      const store = openOn(peer, NOTE_AND_BOARD);
      for (let x = 1; x <= 50; x += 1) {
        move(x, 0)(store);
        peer.last.snapshot(layout(NOTE, at(x, 0)), 10, 0);
      }
      store.setPeer(null);
      store.setPeer(peer);
      // One of its own values: a computer can still have the rest to save.
      peer.last.snapshot(layout(NOTE, at(3, 0)), 11, 0);
      expect(peer.last.edits()).toEqual([
        expect.objectContaining({
          boards: [{ boardPath: "a.html", x: 50, y: 0 }],
        }),
      ]);
    });

    it("keeps a value whose earlier one was refused", () => {
      const peer = new FakePeer(1, "computer");
      const store = openOn(peer, NOTE_AND_BOARD);
      store.setNoteText("n", "far too long");
      store.setNoteText("n", "short");
      peer.last.refuse(1);
      store.setPeer(null);
      store.setPeer(peer);
      peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
      expect(peer.last.edits()).toEqual([
        expect.objectContaining({ patch: { text: "short" } }),
      ]);
    });

    it("always sends an edit made without a connection, then compares it", () => {
      const peer = new FakePeer(1, "computer");
      const store = openOn(peer, NOTE_AND_BOARD);
      const theirs = layout({ n: { ...NOTE.n, text: "theirs" } }, BOARD);
      store.setPeer(null);
      store.setNoteText("n", "mine");
      for (let open = 0; open < 2; open += 1) {
        store.setPeer(null);
        store.setPeer(peer);
        peer.last.snapshot(theirs, 11, 0);
        expect(peer.last.edits()).toHaveLength(1);
      }
      store.setPeer(null);
      store.setPeer(peer);
      peer.last.snapshot(
        layout({ n: { ...NOTE.n, text: "newer" } }, BOARD),
        12,
        0,
      );
      expect(peer.last.edits()).toEqual([]);
    });

    it("sends an add with its edits, and lets a deleted note stay gone", () => {
      const start = layout(NOTE, BOARD);
      const { store, peer, edits } = resent(start, start, (next) => {
        next.addNote("m", { type: "sticky", x: 1, y: 1, text: "" });
        next.setNoteText("m", "hello");
      });
      expect(edits.map((frame) => frame.kind)).toEqual([
        "addNote",
        "updateNote",
      ]);
      peer.last.snapshot(start, 12, 2);
      expect(store.getSnapshot().layout.notes).not.toHaveProperty("m");
      expect(store.hasUnsentEdits()).toBe(false);
    });

    it("removes a note again only if nobody edited it since", () => {
      const start = layout(NOTE, BOARD);
      const remove = (store: RecordsCanvasLayoutStore) =>
        store.removeNotes(["n"]);
      expect(resent(start, start, remove).edits).toHaveLength(1);
      expect(resent(start, layout({}, BOARD), remove).edits).toEqual([]);
      const edited = layout({ n: { ...NOTE.n, text: "keep me" } }, BOARD);
      const { store, edits } = resent(start, edited, remove);
      expect(edits).toEqual([]);
      expect(store.getSnapshot().layout.notes.n.text).toBe("keep me");
    });

    it("removes a page again only if nothing newer is on it", () => {
      const page = (
        notes: CanvasLayoutSnapshot["notes"],
      ): CanvasLayoutSnapshot => ({
        ...layout(notes, BOARD),
        pages: [{ id: "p", name: "Page", pos: "V" }],
      });
      const start = page({ n: { ...NOTE.n, page: "p" } });
      const remove = (store: RecordsCanvasLayoutStore) => store.removePage("p");
      expect(resent(start, start, remove).edits).toHaveLength(1);
      expect(resent(start, page({}), remove).edits).toHaveLength(1);
      expect(resent(start, layout(NOTE, BOARD), remove).edits).toEqual([]);
      const newer = page({
        n: { ...NOTE.n, page: "p" },
        m: { ...NOTE.n, page: "p" },
      });
      const { store, edits } = resent(start, newer, remove);
      expect(edits).toEqual([]);
      expect(store.getSnapshot().layout.pages).toHaveLength(1);
    });

    it("compares on any computer, whichever peer it was sent to before", () => {
      for (const first of [POOL_HOST_ID, "computer"]) {
        const store = openOn(new FakePeer(1, first), NOTE_AND_BOARD);
        const other = new FakePeer(1, "other");
        move(5, 5)(store);
        store.setPeer(other);
        other.last.snapshot(layout(NOTE, at(9, 9)), 11, 0);
        expect(other.last.edits()).toEqual([]);
        expect(store.getSnapshot().layout.boards["a.html"].x).toBe(9);
      }
    });

    it("does not take what the pool showed in between for a value from before", () => {
      const theirs = layout({ n: { ...NOTE.n, text: "theirs" } }, BOARD);
      const store = openOn(new FakePeer(1, "computer"), NOTE_AND_BOARD);
      store.setNoteText("n", "mine");
      const pool = new FakePeer(1, POOL_HOST_ID);
      store.setPeer(pool);
      pool.last.snapshot(theirs, 11, 0);
      expect(pool.last.edits()).toHaveLength(1);

      const next = new FakePeer(1, "other computer");
      store.setPeer(next);
      next.last.snapshot(theirs, 11, 0);
      expect(next.last.edits()).toEqual([]);
      expect(store.getSnapshot().layout.notes.n.text).toBe("theirs");
    });

    it("sends everything to the pool, which compares the times itself", () => {
      const store = openOn(new FakePeer(1, "computer"), NOTE_AND_BOARD);
      const pool = new FakePeer(1, POOL_HOST_ID);
      move(5, 5)(store);
      for (let open = 0; open < 2; open += 1) {
        store.setPeer(null);
        store.setPeer(pool);
        pool.last.snapshot(layout(NOTE, at(9, 9)), 11, 0);
        expect(pool.last.edits()).toHaveLength(1);
      }
    });
  });

  it("lets a newer change by someone else stand once the resend is answered", () => {
    const computer = new FakePeer(1, "computer");
    const pool = new FakePeer(1, POOL_HOST_ID);
    const store = openOn(computer, NOTE_AND_BOARD);
    store.moveItems([{ boardPath: "a.html", x: 5, y: 5 }], []);
    store.setPeer(pool);
    const theirs = { "a.html": { ...BOARD["a.html"], x: 90, y: 90 } };
    pool.last.snapshot(layout(NOTE, theirs), 30, 0);
    // The store orders the two by these, so the resend must not renew them.
    expect(pool.last.edits()).toEqual([
      expect.objectContaining({
        basePosition: 10,
        editedAt: computer.last.edits()[0].editedAt,
      }),
    ]);
    pool.last.snapshot(layout(NOTE, theirs), 30, 1);
    expect(store.getSnapshot().layout.boards["a.html"].x).toBe(90);
    expect(store.hasUnsentEdits()).toBe(false);
  });

  it("takes back only the edit that was refused", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.moveItems([{ boardPath: "a.html", x: 5, y: 5 }], []);
    store.setNoteText("n", "far too long");
    store.renameBoard("a.html", "Home");
    peer.last.refuse(2);
    const { layout: shown, writeRefusal } = store.getSnapshot();
    expect(shown.notes.n.text).toBe("old");
    expect(shown.boards["a.html"]).toMatchObject({ x: 5, title: "Home" });
    expect(writeRefusal?.reason).toBe("tooLarge");

    store.setPeer(null);
    store.setPeer(peer);
    peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
    expect(peer.last.edits().map((frame) => frame.kind)).toEqual([
      "moveItems",
      "setBoardMetadata",
    ]);
  });

  it("never resends an automatic fit", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.updateNote("n", { h: 40 }, true);
    store.resizeBoard("a.html", { x: 0, y: 0, w: 100, h: 300 }, true);
    expect(peer.last.edits().map((frame) => frame.editSeq)).toEqual([1, 2]);
    expect(store.getLatestLayout().boards["a.html"].h).toBe(300);
    expect(store.hasUnsentEdits()).toBe(false);
    store.setPeer(null);
    expect(store.getLatestLayout().boards["a.html"].h).toBe(100);
    store.setPeer(peer);
    peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
    expect(peer.last.edits()).toEqual([]);
  });

  it("does not bring back a note removed before the peer saw it", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.setPeer(null);
    store.addNote("m", { type: "sticky", x: 1, y: 1, text: "" });
    store.setNoteText("m", "hello");
    expect(store.getSnapshot().layout.notes.m.text).toBe("hello");
    store.removeNotes(["m"]);
    store.setPeer(peer);
    peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
    expect(peer.last.edits().at(-1)).toMatchObject({
      kind: "removeNotes",
      noteIds: ["m"],
    });
    expect(store.getSnapshot().layout.notes).not.toHaveProperty("m");
  });

  it("keeps a held stream's edits on that stream when it resumes", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    peer.last.status("reconnecting", null, null, "held");
    store.setNoteText("n", "during the hold");
    peer.last.status("open", null, null, "continued");
    peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
    expect(peer.last.edits()).toHaveLength(1);
  });

  it("drops the edits when the next peer says the person may only read", () => {
    const store = openOn(new FakePeer(1, "computer"), NOTE_AND_BOARD);
    const pool = new FakePeer(1, POOL_HOST_ID);
    store.setPeer(null);
    store.setNoteText("n", "too late");
    store.setPeer(pool);
    pool.last.readOnlySnapshot(layout(NOTE, BOARD), 11);
    expect(pool.last.edits()).toEqual([]);
    expect(store.hasUnsentEdits()).toBe(false);
    expect(store.getSnapshot().layout.notes.n.text).toBe("old");
    pool.last.snapshot(layout(NOTE, BOARD), 12, 0);
    expect(pool.last.edits()).toEqual([]);
  });

  /** An edit the peer has not answered as it ends the stream for good. */
  function closeWithEdit(code: string, doorReason: string | undefined) {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.setNoteText("n", "mine");
    peer.last.status(
      "closed",
      {
        kind: "fatalError",
        details: {
          code,
          reason: code,
          ...(doorReason === undefined ? {} : { doorReason }),
          incompatibleMethods: [],
          upgradeGuidance: null,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
    expect(store.getSnapshot().readOnly).toBe(true);
    return { peer, store };
  }

  it.each([
    ["FORBIDDEN", undefined],
    ["EPIC_ACCESS_DENIED", undefined],
    ["UNAUTHORIZED", "membership_removed"],
  ])(
    "drops the edits when the task refuses the person: %s %s",
    (code, door) => {
      const { store } = closeWithEdit(code, door);
      expect(store.hasUnsentEdits()).toBe(false);
    },
  );

  it.each([
    ["RPC_ERROR", undefined],
    ["UNAUTHORIZED", undefined],
    ["UNAUTHORIZED", "token_expired"],
  ])(
    "keeps them when a peer fails or a sign-in has to be renewed: %s %s",
    (code, door) => {
      const { peer, store } = closeWithEdit(code, door);
      expect(store.hasUnsavedEdits()).toBe(true);
      store.reopenIfClosed();
      peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
      expect(peer.last.edits()).toHaveLength(1);
    },
  );

  it("keeps them while a peer cannot read the canvas, and sends them once it can", () => {
    const peer = new FakePeer(1, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.setNoteText("n", "mine");
    peer.last.recordsUnavailable();
    expect(store.hasUnsavedEdits()).toBe(true);
    expect(store.getSnapshot().readOnly).toBe(false);
    peer.last.status("open", null, null, null);
    peer.last.snapshot(layout(NOTE, BOARD), 11, 0);
    expect(peer.last.edits()).toHaveLength(2);
    peer.last.snapshot(layout(NOTE, BOARD), 12, 1);
    expect(store.hasUnsentEdits()).toBe(false);
  });

  it("is read-only without a connection on a computer that speaks 1.0", () => {
    const peer = new FakePeer(0, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    store.setNoteText("n", "new");
    expect(peer.last.edits()).toEqual([
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n",
        patch: { text: "new" },
        auto: false,
      },
    ]);
    expect(store.hasUnsentEdits()).toBe(false);
    peer.last.status("reconnecting", null, null, null);
    expect(store.getSnapshot().readOnly).toBe(true);
    store.setNoteText("n", "dropped");
    peer.last.snapshot(layout(NOTE, BOARD), 0, 0);
    expect(peer.last.edits()).toHaveLength(1);
  });

  it("leaves undo to a computer that speaks 1.0", () => {
    const peer = new FakePeer(0, "computer");
    const store = openOn(peer, NOTE_AND_BOARD);
    expect(store.getSnapshot().canUndo).toBe(true);
    store.undo();
    store.redo();
    expect(peer.last.edits()).toEqual([
      { kind: "undo", hasBinaryPayload: false },
      { kind: "redo", hasBinaryPayload: false },
    ]);
  });

  it("starts counting anew when the peer's store was restored to an older state", () => {
    const peer = new FakePeer(1, POOL_HOST_ID);
    const store = openOn(peer, NOTE_AND_BOARD);
    const [open] = peer.opens;
    expect(open.params()).toMatchObject({
      seenPosition: 10,
      restoreEpoch: "store",
    });
    store.setNoteText("n", "mine");
    open.status("reconnecting", null, null, null);
    open.status("open", null, null, null);
    open.restoreEpoch = "restored";
    open.snapshot(layout(NOTE, BOARD), 4, 0);

    expect(open.edits().at(-1)).toMatchObject({ editSeq: 1, basePosition: 4 });
    expect(open.params()).toMatchObject({
      seenPosition: 4,
      restoreEpoch: "restored",
    });
  });
});

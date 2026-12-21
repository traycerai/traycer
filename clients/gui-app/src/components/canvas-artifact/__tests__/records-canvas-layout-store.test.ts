import { describe, expect, it, vi } from "vitest";
import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import {
  CANVAS_PRESENCE_MAX_DRAG_ITEMS,
  CANVAS_SUBSCRIBE_METHOD,
  canvasSubscribeClientFrameSchemaV10,
  type CanvasSubscribeOpenRequestV10,
  type CanvasSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import {
  RecordsCanvasLayoutStore,
  type CanvasStreamClient,
} from "../records-canvas-layout-store";

interface CapturedSession {
  readonly method: string;
  readonly params: CanvasSubscribeOpenRequestV10;
  readonly sent: StreamFrameEnvelope[];
  readonly emit: (frame: CanvasSubscribeServerFrameV10) => void;
  readonly emitStatus: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
  ) => void;
  closed: boolean;
}

function createFakeStreamClient(): {
  readonly client: CanvasStreamClient;
  readonly sessions: CapturedSession[];
} {
  const sessions: CapturedSession[] = [];
  const client: CanvasStreamClient = {
    subscribe: (method, params): IStreamSession => {
      let frameHandler:
        | ((envelope: StreamFrameEnvelope, binary: Uint8Array | null) => void)
        | null = null;
      let statusHandler: StatusChangeHandler | null = null;
      const captured: CapturedSession = {
        method,
        params,
        sent: [],
        emit: (frame) => {
          frameHandler?.(frame, null);
        },
        emitStatus: (status, continuity) => {
          statusHandler?.(status, null, null, continuity);
        },
        closed: false,
      };
      sessions.push(captured);
      return {
        sendClientFrame: (envelope) => {
          captured.sent.push(envelope);
        },
        onServerFrame: (handler) => {
          frameHandler = handler;
        },
        onStatusChange: (handler) => {
          statusHandler = handler;
        },
        requestReconnect: () => undefined,
        hasSentOpenRequest: () => true,
        getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
        close: () => {
          captured.closed = true;
        },
      };
    },
  };
  return { client, sessions };
}

function baseSnapshotFrame(overrides: {
  readonly tooLarge: boolean;
  readonly readOnly: boolean;
  readonly byteLength: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}): CanvasSubscribeServerFrameV10 {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    artifactId: "art-1",
    snapshot: {
      v: 1,
      title: "Demo",
      pages: [{ id: "p1", name: "Page 1", pos: "a0" }],
      boards: {
        "a.html": { x: 0, y: 0, w: 300, h: 400, pos: "a0", page: "p1" },
        "b.html": { x: 400, y: 0, w: 300, h: 400, pos: "a1", page: "p1" },
      },
      order: ["a.html", "b.html"],
      notes: {
        n1: {
          type: "sticky",
          x: 10,
          y: 20,
          w: 120,
          h: 80,
          text: "hi",
          page: "p1",
        },
      },
      extra: {},
    },
    canUndo: overrides.canUndo,
    canRedo: overrides.canRedo,
    revision: 1,
    byteLength: overrides.byteLength,
    tooLarge: overrides.tooLarge,
    readOnly: overrides.readOnly,
  };
}

function reconnectSnapshot(readOnly: boolean): CanvasSubscribeServerFrameV10 {
  return baseSnapshotFrame({
    tooLarge: false,
    readOnly,
    byteLength: 512,
    canUndo: false,
    canRedo: false,
  });
}

describe("RecordsCanvasLayoutStore", () => {
  it("subscribes on canvas.subscribe, waits for first snapshot, and sends typed mutations", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    expect(sessions).toHaveLength(1);
    expect(sessions[0].method).toBe(CANVAS_SUBSCRIBE_METHOD);
    expect(sessions[0].params).toEqual({
      epicId: "epic-1",
      artifactId: "art-1",
    });
    expect(store.isReady()).toBe(false);

    const listener = vi.fn<() => void>();
    const unsub = store.subscribe(listener);

    sessions[0].emit(
      baseSnapshotFrame({
        tooLarge: false,
        readOnly: false,
        byteLength: 512,
        canUndo: true,
        canRedo: false,
      }),
    );

    expect(store.isReady()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().canUndo).toBe(true);
    expect(store.getSnapshot().byteLength).toBe(512);

    store.renameBoard("a.html", "Home");
    store.resizeBoard("a.html", { x: 0, y: 0, w: 320, h: 500 }, true);
    store.moveItems(
      [{ boardPath: "a.html", x: 50, y: 60 }],
      [{ noteId: "n1", x: 15, y: 25 }],
    );
    store.addNote("n2", {
      type: "sticky",
      x: 1,
      y: 2,
      text: "new",
      page: "p1",
    });
    store.setNoteText("n1", "updated");
    store.updateNote("n1", { h: 180 }, true);
    store.removeNotes(["n1"]);
    store.addPage("p2", "Page 2");
    store.renamePage("p2", "Flows");
    store.removePage("p2");
    store.undo();
    store.redo();

    expect(sessions[0].sent).toEqual([
      {
        kind: "setBoardMetadata",
        hasBinaryPayload: false,
        boardPath: "a.html",
        patch: { title: "Home" },
      },
      {
        kind: "resizeBoard",
        hasBinaryPayload: false,
        boardPath: "a.html",
        x: 0,
        y: 0,
        w: 320,
        h: 500,
        auto: true,
      },
      {
        kind: "moveItems",
        hasBinaryPayload: false,
        boards: [{ boardPath: "a.html", x: 50, y: 60 }],
        notes: [{ noteId: "n1", x: 15, y: 25 }],
      },
      {
        kind: "addNote",
        hasBinaryPayload: false,
        noteId: "n2",
        note: { type: "sticky", x: 1, y: 2, text: "new", page: "p1" },
      },
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "updated" },
        auto: false,
      },
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { h: 180 },
        auto: true,
      },
      {
        kind: "removeNotes",
        hasBinaryPayload: false,
        noteIds: ["n1"],
      },
      {
        kind: "addPage",
        hasBinaryPayload: false,
        pageId: "p2",
        name: "Page 2",
        pos: null,
      },
      {
        kind: "renamePage",
        hasBinaryPayload: false,
        pageId: "p2",
        name: "Flows",
      },
      {
        kind: "removePage",
        hasBinaryPayload: false,
        pageId: "p2",
      },
      { kind: "undo", hasBinaryPayload: false },
      { kind: "redo", hasBinaryPayload: false },
    ]);

    unsub();
    store.dispose();
    expect(sessions[0].closed).toBe(true);
  });

  it("surfaces non-auto writeRefused, ignores auto writeRefused, and keeps deletions enabled while tooLarge", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(
      baseSnapshotFrame({
        tooLarge: true,
        readOnly: false,
        byteLength: 5_000_000,
        canUndo: false,
        canRedo: false,
      }),
    );

    sessions[0].emit({
      kind: "writeRefused",
      hasBinaryPayload: false,
      artifactId: "art-1",
      reason: "tooLarge",
      commandKind: "resizeBoard",
      auto: true,
      message: "Canvas layout exceeds cap",
    });
    expect(store.getSnapshot().writeRefusal).toBeNull();

    sessions[0].emit({
      kind: "writeRefused",
      hasBinaryPayload: false,
      artifactId: "art-1",
      reason: "tooLarge",
      commandKind: "addNote",
      auto: false,
      message: "Canvas layout exceeds cap",
    });
    expect(store.getSnapshot().writeRefusal).toEqual({
      reason: "tooLarge",
      commandKind: "addNote",
      message: "Canvas layout exceeds cap",
    });

    store.removeNotes(["n1"]);
    expect(sessions[0].sent).toContainEqual({
      kind: "removeNotes",
      hasBinaryPayload: false,
      noteIds: ["n1"],
    });
    expect(store.getSnapshot().writeRefusal).toBeNull();

    store.dispose();
  });

  it("drops local mutations in viewer readOnly mode", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(
      baseSnapshotFrame({
        tooLarge: false,
        readOnly: true,
        byteLength: 512,
        canUndo: false,
        canRedo: false,
      }),
    );

    store.renameBoard("a.html", "Blocked");
    store.addNote("n2", {
      type: "sticky",
      x: 0,
      y: 0,
      text: "blocked",
      page: "p1",
    });
    store.removeNotes(["n1"]);
    store.presence.publishDrag("p1", { name: "Viewer", color: "#112233" }, [
      { kind: "board", id: "a.html", x: 10, y: 20 },
    ]);
    expect(sessions[0].sent).toHaveLength(0);

    store.dispose();
  });

  it("publishes monotonic cursor/drag presence, filters out self, and clears on dispose", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(reconnectSnapshot(false));
    const user = { name: "Ada", color: "#2244aa" };
    store.presence.publishCursor("p1", 10, 20, user);
    store.presence.publishDrag("p1", user, [
      { kind: "board", id: "a.html", x: 100, y: 200, w: 300, h: 400 },
    ]);

    const cursorFrame = sessions[0].sent[0];
    expect(cursorFrame.kind).toBe("presence.cursor");
    const ownSessionId =
      typeof cursorFrame["sessionId"] === "string"
        ? cursorFrame["sessionId"]
        : "";
    expect(ownSessionId.length).toBeGreaterThan(0);

    sessions[0].emit({
      kind: "presence",
      hasBinaryPayload: false,
      artifactId: "art-1",
      cursors: [
        {
          hostId: "host-a",
          local: true,
          sessionId: ownSessionId,
          page: "p1",
          x: 10,
          y: 20,
          user,
          updatedAtMs: 100,
        },
        {
          hostId: "host-a",
          local: true,
          sessionId: "other-tab",
          page: "p1",
          x: 30,
          y: 40,
          user: { name: "Second Tab", color: "#33aa55" },
          updatedAtMs: 101,
        },
        {
          hostId: "host-b",
          local: false,
          sessionId: "peer-1",
          page: "p1",
          x: 50,
          y: 60,
          user: { name: "Grace", color: "#aa3355" },
          updatedAtMs: 102,
        },
      ],
      drags: [
        {
          hostId: "host-a",
          local: true,
          sessionId: ownSessionId,
          page: "p1",
          user,
          items: [{ kind: "board", id: "a.html", x: 100, y: 200 }],
          updatedAtMs: 100,
        },
        {
          hostId: "host-b",
          local: false,
          sessionId: "peer-1",
          page: "p1",
          user: { name: "Grace", color: "#aa3355" },
          items: [{ kind: "board", id: "b.html", x: 555, y: 666 }],
          updatedAtMs: 105,
        },
      ],
    });

    const snap = store.presence.getSnapshot();
    expect(snap.cursors.map((c) => c.key)).toEqual([
      "host-a:other-tab",
      "host-b:peer-1",
    ]);
    expect(snap.drags.map((d) => d.key)).toEqual(["host-b:peer-1"]);

    store.dispose();
    expect(sessions[0].sent.slice(-2)).toEqual([
      {
        kind: "presence.cursor.clear",
        hasBinaryPayload: false,
        sessionId: ownSessionId,
        seq: 2,
      },
      {
        kind: "presence.drag.end",
        hasBinaryPayload: false,
        page: "p1",
        sessionId: ownSessionId,
        seq: 2,
      },
    ]);
  });

  it("drops a removed note on rebuild and only sends text after a held reconnect", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    const fresh = reconnectSnapshot(false);
    if (fresh.kind !== "snapshot") throw new Error("Expected a snapshot");
    sessions[0].emit(fresh);
    sessions[0].emitStatus("reconnecting", "held");
    store.setNoteText("n1", "removed while offline");
    sessions[0].emitStatus("reconnecting", null);
    sessions[0].emitStatus("open", null);
    sessions[0].emit({ ...fresh, snapshot: { ...fresh.snapshot, notes: {} } });
    expect(store.getSnapshot().layout.notes).toEqual({});
    sessions[0].emit(fresh);
    expect(sessions[0].sent).toEqual([]);

    sessions[0].emitStatus("reconnecting", "held");
    expect(store.getSnapshot().readOnly).toBe(true);
    store.setNoteText("n1", "first held note");
    store.setNoteText("n1", "latest held note");
    store.renameBoard("a.html", "first held title");
    store.renameBoard("a.html", "latest held title");

    store.moveItems(
      [{ boardPath: "a.html", x: 10, y: 20 }],
      [{ noteId: "n1", x: 30, y: 40 }],
    );
    expect(
      store.resizeBoard("a.html", { x: 0, y: 0, w: 320, h: 500 }, false),
    ).toBe(false);
    store.updateNote("n1", { color: "#112233" }, false);
    store.addNote("n2", {
      type: "sticky",
      x: 0,
      y: 0,
      text: "blocked add",
      page: "p1",
    });
    store.removeNotes(["n1"]);
    expect(sessions[0].sent).toHaveLength(0);

    sessions[0].emitStatus("open", "continued");
    expect(store.getSnapshot().readOnly).toBe(false);
    expect(sessions[0].sent).toHaveLength(2);
    expect(sessions[0].sent).toEqual([
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "latest held note" },
        auto: false,
      },
      {
        kind: "setBoardMetadata",
        hasBinaryPayload: false,
        boardPath: "a.html",
        patch: { title: "latest held title" },
      },
    ]);

    sessions[0].emitStatus("closed", null);
    expect(store.getSnapshot().readOnly).toBe(true);
    store.setNoteText("n1", "blocked after close");
    store.renameBoard("a.html", "blocked after close");
    expect(sessions[0].sent).toHaveLength(2);
    store.dispose();
  });

  it.each([
    { outcome: "continued", rebuild: false, readOnly: false },
    { outcome: "continued as read-only", rebuild: false, readOnly: true },
    { outcome: "rebuilt", rebuild: true, readOnly: false },
  ])(
    "blocks a late first snapshot until the host returns ($outcome)",
    ({ rebuild, readOnly }) => {
      let hostAttached = true;
      const attachedListeners = new Set<() => void>();
      const sendStreamFrame = vi.fn();
      const stream = new LogicalStream({
        streamId: 1,
        method: CANVAS_SUBSCRIBE_METHOD,
        paramsProvider: () => ({ epicId: "epic-1", artifactId: "art-1" }),
        schemaVersion: { major: 1, minor: 0 },
        requiredSchemaVersion: null,
        qos: QosClass.INTERACTIVE,
        port: {
          sendStreamFrame,
          closeStream: vi.fn(),
          requestSessionReconnect: vi.fn(),
          streamOutboundDebtBytes: () => 0,
        },
        hostAttachment: {
          isHostAttached: () => hostAttached,
          subscribeAttachmentChange: (listener) => {
            attachedListeners.add(listener);
            return () => {
              attachedListeners.delete(listener);
            };
          },
        },
      });
      const client: CanvasStreamClient = {
        subscribe: () => stream,
      };
      const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");

      const setHostAttached = (attached: boolean): void => {
        hostAttached = attached;
        for (const listener of attachedListeners) listener();
      };
      setHostAttached(false);
      stream.notifyHeld();
      stream.deliverServerFrame(reconnectSnapshot(readOnly), null);
      expect(store.isReady()).toBe(true);
      expect(store.getSnapshot().readOnly).toBe(true);
      store.renameBoard("a.html", "blocked while detached");
      expect(sendStreamFrame).not.toHaveBeenCalled();

      if (rebuild) stream.notifyStatus("reconnecting", null, null);
      setHostAttached(true);
      if (!rebuild) stream.notifyContinued();
      if (rebuild) {
        expect(store.getSnapshot().readOnly).toBe(true);
        store.renameBoard("a.html", "blocked until a fresh snapshot");
        expect(sendStreamFrame).not.toHaveBeenCalled();
        stream.deliverServerFrame(reconnectSnapshot(false), null);
      }
      expect(store.getSnapshot().readOnly).toBe(readOnly);
      store.renameBoard("a.html", "after the host returns");
      expect(sendStreamFrame).toHaveBeenCalledTimes(readOnly ? 0 : 1);
      store.dispose();
      expect(attachedListeners.size).toBe(0);
    },
  );

  it("keeps the latest note edit across a writable held straggler until continued open", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(reconnectSnapshot(false));

    sessions[0].emitStatus("reconnecting", "held");
    expect(store.getSnapshot().readOnly).toBe(true);
    sessions[0].emit(reconnectSnapshot(false));
    expect(store.getSnapshot().readOnly).toBe(true);

    store.setNoteText("n1", "held note draft");
    store.setNoteText("n1", "latest held note draft");
    expect(sessions[0].sent).toHaveLength(0);

    sessions[0].emitStatus("open", "continued");
    expect(store.getSnapshot().readOnly).toBe(false);
    expect(sessions[0].sent).toEqual([
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "latest held note draft" },
        auto: false,
      },
    ]);
    store.dispose();
  });

  it("keeps a viewer straggler read-only after a held stream continues", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(reconnectSnapshot(false));

    sessions[0].emitStatus("reconnecting", "held");
    store.setNoteText("n1", "held draft before viewer snapshot");
    store.renameBoard("a.html", "held title before viewer snapshot");
    sessions[0].emit(reconnectSnapshot(true));
    expect(store.getSnapshot().readOnly).toBe(true);

    sessions[0].emitStatus("open", "continued");
    expect(store.getSnapshot().readOnly).toBe(true);
    store.setNoteText("n1", "viewer cannot edit");
    store.renameBoard("a.html", "viewer cannot rename");
    expect(sessions[0].sent).toHaveLength(0);
    store.dispose();
  });

  it("flushes only the latest text after reset when the fresh snapshot arrives", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(reconnectSnapshot(false));

    sessions[0].emitStatus("reconnecting", "held");
    store.setNoteText("n1", "first draft before replacement");
    store.renameBoard("a.html", "first title before replacement");
    sessions[0].emitStatus("reconnecting", null);
    sessions[0].emit(reconnectSnapshot(false));
    expect(store.getSnapshot().readOnly).toBe(true);
    expect(store.getSnapshot().layout.notes.n1.text).toBe(
      "first draft before replacement",
    );
    expect(sessions[0].sent).toHaveLength(0);

    sessions[0].emitStatus("open", null);
    expect(store.getSnapshot().readOnly).toBe(true);
    store.setNoteText("n1", "latest draft before fresh snapshot");
    store.renameBoard("a.html", "latest title before fresh snapshot");
    expect(sessions[0].sent).toHaveLength(0);

    sessions[0].emit(reconnectSnapshot(false));
    expect(store.getSnapshot().readOnly).toBe(false);
    expect(sessions[0].sent).toEqual([
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "latest draft before fresh snapshot" },
        auto: false,
      },
      {
        kind: "setBoardMetadata",
        hasBinaryPayload: false,
        boardPath: "a.html",
        patch: { title: "latest title before fresh snapshot" },
      },
    ]);
    store.dispose();
  });

  it("preserves host readOnly when a stream reconnects", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(
      baseSnapshotFrame({
        tooLarge: false,
        readOnly: true,
        byteLength: 512,
        canUndo: false,
        canRedo: false,
      }),
    );
    expect(store.getSnapshot().readOnly).toBe(true);

    sessions[0].emitStatus("reconnecting", "held");
    sessions[0].emitStatus("open", "continued");
    expect(store.getSnapshot().readOnly).toBe(true);
    store.renameBoard("a.html", "still viewer read-only");
    expect(sessions[0].sent).toHaveLength(0);

    store.dispose();
  });

  it("preserves back-to-back unconfirmed resizes and note text edits before the next snapshot, and caps drag presence items", () => {
    const { client, sessions } = createFakeStreamClient();
    const store = new RecordsCanvasLayoutStore(client, "epic-1", "art-1");
    sessions[0].emit(
      baseSnapshotFrame({
        tooLarge: false,
        readOnly: false,
        byteLength: 512,
        canUndo: false,
        canRedo: false,
      }),
    );

    // Back-to-back width then height edit before a snapshot arrives preserves both dimensions.
    const initialBoard = store.getLatestLayout().boards["a.html"];
    expect(
      store.resizeBoard(
        "a.html",
        {
          x: initialBoard.x ?? 0,
          y: initialBoard.y ?? 0,
          w: 640,
          h: initialBoard.h ?? 400,
        },
        false,
      ),
    ).toBe(true);
    const afterWidth = store.getLatestLayout().boards["a.html"];
    expect(afterWidth.w).toBe(640);
    expect(
      store.resizeBoard(
        "a.html",
        {
          x: afterWidth.x ?? 0,
          y: afterWidth.y ?? 0,
          w: afterWidth.w ?? 300,
          h: 900,
        },
        false,
      ),
    ).toBe(true);

    expect(sessions[0].sent.slice(0, 2)).toEqual([
      {
        kind: "resizeBoard",
        hasBinaryPayload: false,
        boardPath: "a.html",
        x: 0,
        y: 0,
        w: 640,
        h: 400,
        auto: false,
      },
      {
        kind: "resizeBoard",
        hasBinaryPayload: false,
        boardPath: "a.html",
        x: 0,
        y: 0,
        w: 640,
        h: 900,
        auto: false,
      },
    ]);

    // Back-to-back note edits "hi" -> "draft" -> "draft" (no-op) -> "hi" (must NOT be dropped!).
    store.setNoteText("n1", "draft");
    store.setNoteText("n1", "draft");
    store.setNoteText("n1", "hi");
    expect(sessions[0].sent.slice(2, 4)).toEqual([
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "draft" },
        auto: false,
      },
      {
        kind: "updateNote",
        hasBinaryPayload: false,
        noteId: "n1",
        patch: { text: "hi" },
        auto: false,
      },
    ]);

    // Drag presence caps items to CANVAS_PRESENCE_MAX_DRAG_ITEMS so the frame remains wire-valid.
    const oversizedItems = Array.from(
      { length: CANVAS_PRESENCE_MAX_DRAG_ITEMS + 25 },
      (_, idx) => ({
        kind: "note" as const,
        id: `n-${idx}`,
        x: idx,
        y: idx,
      }),
    );
    store.presence.publishDrag(
      "p1",
      { name: "Ada", color: "#2244aa" },
      oversizedItems,
    );
    const dragFrame = sessions[0].sent.at(-1);
    const parsedDrag = canvasSubscribeClientFrameSchemaV10.safeParse(dragFrame);
    expect(parsedDrag.success).toBe(true);
    if (parsedDrag.success && parsedDrag.data.kind === "presence.drag") {
      expect(parsedDrag.data.items).toHaveLength(
        CANVAS_PRESENCE_MAX_DRAG_ITEMS,
      );
    }

    store.dispose();
  });
});

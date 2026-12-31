import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  CANVAS_SUBSCRIBE_METHOD,
  canvasSubscribeClientFrameSchemaV10,
  canvasSubscribeOpenRequestSchemaV10,
  canvasSubscribeServerFrameSchemaV10,
  canvasSubscribeV10,
  canvasSubscribeClientFrameSchemaV11,
  canvasSubscribeOpenRequestSchemaV11,
  canvasSubscribeServerFrameSchemaV11,
  canvasSubscribeV11,
} from "@traycer/protocol/host/epic/canvas-subscribe";

describe("canvas.subscribe@1.0 contract", () => {
  it("stays registered beside 1.1", () => {
    const line = hostStreamRpcRegistry[CANVAS_SUBSCRIBE_METHOD][1];
    expect(line.latestMinor).toBe(1);
    expect(line.versions[0].contract).toBe(canvasSubscribeV10);
  });

  it("accepts valid open requests and rejects empty identifiers", () => {
    expect(
      canvasSubscribeOpenRequestSchemaV10.parse({
        epicId: "epic-1",
        artifactId: "canvas-1",
      }),
    ).toEqual({ epicId: "epic-1", artifactId: "canvas-1" });
    expect(
      canvasSubscribeOpenRequestSchemaV10.safeParse({
        epicId: "",
        artifactId: "canvas-1",
      }).success,
    ).toBe(false);
  });

  it("parses snapshot, presence, writeRefused, and pong server frames", () => {
    const snapshotFrame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      artifactId: "canvas-1",
      snapshot: {
        v: 1,
        title: "Board",
        pages: [{ id: "p1", name: "Main", pos: "V" }],
        boards: {
          "screen.html": { x: 10, y: 20, w: 300, h: 400, pos: "V" },
        },
        notes: {
          n1: { type: "sticky", x: 1, y: 2, text: "Hello", page: "p1" },
        },
        order: ["screen.html"],
        extra: { theme: "warm" },
      },
      canUndo: true,
      canRedo: false,
      revision: 3,
      byteLength: 512,
      tooLarge: false,
      readOnly: false,
    } as const;
    expect(canvasSubscribeServerFrameSchemaV10.parse(snapshotFrame)).toEqual(
      snapshotFrame,
    );

    const presenceFrame = {
      kind: "presence",
      hasBinaryPayload: false,
      artifactId: "canvas-1",
      cursors: [
        {
          hostId: "host-a",
          local: false,
          sessionId: "sess-1",
          page: "p1",
          x: 42,
          y: 84,
          user: { name: "Ada", color: "#3b82f6" },
          updatedAtMs: 1_700_000_000_000,
        },
      ],
      drags: [
        {
          hostId: "host-a",
          local: false,
          sessionId: "sess-1",
          page: "p1",
          user: { name: "Ada", color: "#3b82f6" },
          items: [{ kind: "board", id: "screen.html", x: 120, y: 240 }],
          updatedAtMs: 1_700_000_000_100,
        },
      ],
    } as const;
    expect(canvasSubscribeServerFrameSchemaV10.parse(presenceFrame)).toEqual(
      presenceFrame,
    );

    const refusalFrame = {
      kind: "writeRefused",
      hasBinaryPayload: false,
      artifactId: "canvas-1",
      reason: "tooLarge",
      commandKind: "addNote",
      auto: false,
      message: "Canvas layout exceeds 4 MiB",
    } as const;
    expect(canvasSubscribeServerFrameSchemaV10.parse(refusalFrame)).toEqual(
      refusalFrame,
    );

    expect(
      canvasSubscribeServerFrameSchemaV10.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "pong", hasBinaryPayload: false });
  });

  it("parses mutation, undo/redo, and passing presence client frames", () => {
    const samples = [
      { kind: "ping", hasBinaryPayload: false },
      {
        kind: "moveItems",
        hasBinaryPayload: false,
        boards: [{ boardPath: "screen.html", x: 50, y: 60 }],
        notes: [{ noteId: "n1", x: 10, y: 20, x2: 40, y2: 50 }],
      },
      {
        kind: "resizeBoard",
        hasBinaryPayload: false,
        boardPath: "screen.html",
        x: 0,
        y: 0,
        w: 400,
        h: 320,
        auto: true,
      },
      {
        kind: "addNote",
        hasBinaryPayload: false,
        noteId: "n2",
        note: { type: "sticky", x: 5, y: 10, text: "Draft", page: "p1" },
      },
      {
        kind: "removeNotes",
        hasBinaryPayload: false,
        noteIds: ["n1", "n2"],
      },
      { kind: "undo", hasBinaryPayload: false },
      { kind: "redo", hasBinaryPayload: false },
      {
        kind: "presence.drag",
        hasBinaryPayload: false,
        page: "p1",
        sessionId: "sess-1",
        seq: 4,
        user: { name: "Ada", color: "#3b82f6" },
        items: [{ kind: "board", id: "screen.html", x: 80, y: 90 }],
      },
      {
        kind: "presence.drag.end",
        hasBinaryPayload: false,
        page: "p1",
        sessionId: "sess-1",
        seq: 5,
      },
    ];
    for (const sample of samples) {
      expect(canvasSubscribeClientFrameSchemaV10.parse(sample)).toEqual(sample);
    }
    expect(
      canvasSubscribeClientFrameSchemaV10.safeParse({
        kind: "removeNotes",
        hasBinaryPayload: false,
        noteIds: [],
      }).success,
    ).toBe(false);
  });
});

describe("canvas.subscribe@1.1 contract", () => {
  const edit = { editSeq: 1, editedAt: 5, basePosition: 0 };

  it("is the latest minor", () => {
    const line = hostStreamRpcRegistry[CANVAS_SUBSCRIBE_METHOD][1];
    expect(line.versions[line.latestMinor].contract).toBe(canvasSubscribeV11);
  });

  it("numbers every frame that changes the canvas, and no other", () => {
    const unnumbered = canvasSubscribeClientFrameSchemaV11.options
      .filter((option) => !("editSeq" in option.shape))
      .map((option) => option.shape.kind.value);
    expect(unnumbered).toEqual([
      "ping",
      "undo",
      "redo",
      "presence.cursor",
      "presence.cursor.clear",
      "presence.drag",
      "presence.drag.end",
    ]);
    expect(canvasSubscribeClientFrameSchemaV11.options).toHaveLength(
      canvasSubscribeClientFrameSchemaV10.options.length,
    );
  });

  it("takes a record id for a restore, and fields to clear", () => {
    const head = { hasBinaryPayload: false, ...edit };
    const recordId = "0b9f3a52-6f0e-4a57-9a35-6a1f9f0a7c11";
    const patch = { x: 1, y: 2, w: 3, h: 4 };
    for (const frame of [
      { kind: "addPage", pageId: "p", name: "Page", pos: null, recordId },
      { kind: "addNote", noteId: "n", note: { text: "x" }, recordId },
      {
        kind: "setBoardMetadata",
        boardPath: "a.html",
        patch,
        clear: ["title", "radius"],
      },
      {
        kind: "updateNote",
        noteId: "n",
        patch: {},
        clear: ["color", "h", "x2"],
        auto: false,
      },
    ]) {
      const wire = { ...head, ...frame };
      expect(canvasSubscribeClientFrameSchemaV11.parse(wire)).toEqual(wire);
      if (frame.clear === undefined) continue;
      expect(
        canvasSubscribeClientFrameSchemaV11.safeParse({
          ...wire,
          clear: ["no-such-field"],
        }).success,
      ).toBe(false);
    }
  });

  it("requires the new fields", () => {
    const title = { kind: "setTitle", hasBinaryPayload: false, title: "Plan" };
    expect(
      canvasSubscribeClientFrameSchemaV11.parse({ ...title, ...edit }),
    ).toEqual({ ...title, ...edit });
    for (const bad of [
      {},
      { ...edit, editSeq: 0 },
      { ...edit, editedAt: 1.5 },
    ]) {
      expect(
        canvasSubscribeClientFrameSchemaV11.safeParse({ ...title, ...bad })
          .success,
      ).toBe(false);
    }
    const ids = { epicId: "epic-1", artifactId: "canvas-1" };
    expect(canvasSubscribeOpenRequestSchemaV11.safeParse(ids).success).toBe(
      false,
    );
    expect(
      canvasSubscribeOpenRequestSchemaV11.safeParse({ ...ids, seenPosition: 0 })
        .success,
    ).toBe(false);
    for (const seen of [
      { seenPosition: 0, restoreEpoch: null },
      { seenPosition: 4, restoreEpoch: "epoch-1" },
    ]) {
      expect(
        canvasSubscribeOpenRequestSchemaV11.parse({ ...ids, ...seen }),
      ).toEqual({ ...ids, ...seen });
    }
    const refused = {
      kind: "writeRefused",
      hasBinaryPayload: false,
      artifactId: "canvas-1",
      reason: "tooLarge",
      commandKind: "addNote",
      auto: false,
      message: "Too large",
    };
    expect(canvasSubscribeServerFrameSchemaV11.safeParse(refused).success).toBe(
      false,
    );
    expect(
      canvasSubscribeServerFrameSchemaV11.parse({ ...refused, editSeq: 2 }),
    ).toEqual({ ...refused, editSeq: 2 });
  });
});

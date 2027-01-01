import { describe, expect, it } from "vitest";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import { offeredStreamVersion } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  epicStateSubscribeV111,
  epicStateSubscribeV22,
  type EpicStateSubscribeServerFrameV21,
} from "@traycer/protocol/host/epic/state-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { StreamFrameEnvelope } from "../i-stream-session";
import { CLIENT_SERVED_STREAM_MAJORS } from "../served-stream-majors";
import {
  EpicStateStreamClient,
  type EpicStateDeltaFrame,
  type EpicStateSnapshotFrame,
} from "../epic-state-stream-client";

const SHA = "b".repeat(64);

/** A `@1.1` snapshot, the base the frames in this file build on. */
const SNAPSHOT_V11 = {
  kind: "snapshot",
  authorityEpoch: "epoch-1",
  position: 0,
  basis: "cold",
  reconciledWithCloud: false,
  epicMeta: { revision: 0, meta: { title: "An epic", updatedAt: 1 } },
  artifactRecords: [],
  deletedArtifacts: [],
  commentThreads: [],
  hasBinaryPayload: false,
};

const FILES = {
  revision: 2,
  files: [
    {
      path: "files/pages/report-1.html",
      entry: {
        v: 1,
        kind: "page",
        sha256: SHA,
        byteLength: 12,
        mediaType: "text/html",
        status: "published",
        createdAt: 1,
        derivedFrom: null,
        title: null,
        deletedAt: null,
      },
      localState: { kind: "present" },
    },
  ],
};

const DELTA_V11 = {
  kind: "delta",
  authorityEpoch: "epoch-1",
  seq: 1,
  artifactUpserts: [],
  artifactTombstones: [],
  commentThreadUpserts: [],
  commentThreadRemovals: [],
  epicMeta: { revision: 1, meta: { title: "Updated" } },
  hasBinaryPayload: false,
};

/** A comment thread on a drawn item, and the spot an older minor keeps. */
const SPOT_DATA = {
  createdByUserId: "user-1",
  anchorKind: "canvas-point",
  page: "page-1",
  x: 10,
  y: -4,
  label: "rectangle",
};
const THREAD_ON_ITEM = {
  threadId: "thread-1",
  resolved: false,
  createdAt: 1,
  comments: [],
  data: { ...SPOT_DATA, noteId: "note-7" },
  artifactId: "canvas-1",
  revision: 1,
};
const BOARD_SPOT_DATA = {
  ...SPOT_DATA,
  board: "boards/home.html",
  boardX: 12,
  boardY: 30,
};
const THREAD_ON_BOARD = { ...THREAD_ON_ITEM, data: BOARD_SPOT_DATA };
const PAGE_DATA = {
  createdByUserId: "user-1",
  anchorKind: "artifact",
  artboard: "pricing.html",
};
const THREAD_ON_QUOTE = {
  ...THREAD_ON_ITEM,
  data: { ...PAGE_DATA, before: "Plans start at ", after: " a month" },
};

function open(): {
  readonly emit: (frame: StreamFrameEnvelope) => void;
  readonly snapshots: EpicStateSnapshotFrame[];
  readonly deltas: EpicStateDeltaFrame[];
  readonly v2Frames: EpicStateSubscribeServerFrameV21[];
  readonly setVersion: (version: SchemaVersion | null) => void;
} {
  const transport = new FakeStreamClient(true);
  const snapshots: EpicStateSnapshotFrame[] = [];
  const deltas: EpicStateDeltaFrame[] = [];
  const v2Frames: EpicStateSubscribeServerFrameV21[] = [];
  new EpicStateStreamClient({
    wsStreamClient: transport,
    epicId: "epic-1",
    resumeProvider: () => null,
    callbacks: {
      onSnapshot: (frame) => snapshots.push(frame),
      onResumed: () => {},
      onDelta: (frame) => deltas.push(frame),
      onTrustChanged: () => {},
      onV2Frame: (frame) => v2Frames.push(frame),
      onConnectionStatus: () => {},
    },
  });
  const session = transport.sessions[0];
  if (session === undefined) throw new Error("nothing subscribed");
  session.negotiatedSchemaVersion = { major: 1, minor: 7 };
  return {
    emit: (frame) => session.emit(frame, null),
    snapshots,
    deltas,
    v2Frames,
    setVersion: (version) => {
      session.negotiatedSchemaVersion = version;
    },
  };
}

describe("the epic state stream client across host minors", () => {
  it("keeps restored IDs on the new minor and reads the old notice shape", () => {
    const client = open();
    const earlier = {
      kind: "artifactsChanged",
      authorityEpoch: "epoch-1",
      hasBinaryPayload: false,
      revision: { published: 2, edits: 0 },
      deletedIds: [],
      deletionsOverflowed: false,
    };
    const restored = { ...earlier, restoredIds: ["child", "parent"] };
    client.setVersion({ major: 2, minor: 1 });
    client.emit(earlier);
    client.setVersion({ major: 2, minor: 2 });
    client.emit(restored);
    expect(client.v2Frames).toEqual([earlier, restored]);
  });

  it("uses only the negotiated major to decode a frame, and waits when the version is unknown", () => {
    const client = open();
    const v2Snapshot = {
      kind: "snapshot",
      authorityEpoch: "epoch-2",
      position: 17,
      basis: "cold",
      reconciledWithCloud: false,
      epicMeta: SNAPSHOT_V11.epicMeta,
      commentThreads: [],
      hasBinaryPayload: false,
    };
    client.setVersion(null);
    client.emit(SNAPSHOT_V11);
    expect(client.snapshots).toEqual([]);
    expect(client.v2Frames).toEqual([]);

    client.setVersion({ major: 2, minor: 0 });
    client.emit(v2Snapshot);
    expect(client.snapshots).toEqual([]);
    expect(client.v2Frames).toEqual([v2Snapshot]);

    client.setVersion({ major: 1, minor: 7 });
    client.emit(v2Snapshot);
    expect(client.snapshots).toEqual([]);
    client.emit(SNAPSHOT_V11);
    expect(client.snapshots).toHaveLength(1);
    expect(client.v2Frames).toEqual([v2Snapshot]);
  });

  it("decodes artifact notices only on state 2.1", () => {
    const client = open();
    const notice = {
      kind: "artifactsChanged",
      authorityEpoch: "epoch-1",
      revision: { published: 1, edits: 0 },
      deletedIds: ["removed-id"],
      deletionsOverflowed: false,
      hasBinaryPayload: false,
    };
    client.setVersion({ major: 2, minor: 0 });
    client.emit(notice);
    expect(client.v2Frames).toEqual([]);

    client.setVersion({ major: 2, minor: 1 });
    client.emit(notice);
    expect(client.v2Frames).toEqual([notice]);
  });

  it("decodes a @1.1 host's snapshot and delta", () => {
    const client = open();

    client.emit(SNAPSHOT_V11);
    client.emit(DELTA_V11);

    expect(client.snapshots).toHaveLength(1);
    expect(client.deltas).toHaveLength(1);
    expect(client.deltas[0]?.seq).toBe(1);
  });

  it("delivers a snapshot that still carries a files arm, without surfacing the arm", () => {
    // The files arm was removed before any release shipped it, so no minor
    // carries one. A frame that has it anyway is read without it.
    const client = open();

    client.emit({ ...SNAPSHOT_V11, files: FILES });

    expect(client.snapshots).toHaveLength(1);
    expect(client.snapshots[0]).not.toHaveProperty("files");
  });

  it("discards a delta whose only change was the files arm, and keeps one that changes something else", () => {
    const client = open();

    client.emit({ ...DELTA_V11, epicMeta: null, files: FILES });
    expect(client.deltas).toEqual([]);

    client.emit({ ...DELTA_V11, files: FILES });
    expect(client.deltas).toHaveLength(1);
    expect(client.deltas[0]?.epicMeta).toEqual(DELTA_V11.epicMeta);
    expect(client.deltas[0]).not.toHaveProperty("files");
  });

  it("delivers a @1.3 frame whose rows are the new html and file kinds, rather than dropping it", () => {
    const client = open();
    const specRow = {
      kind: "spec",
      id: "spec-1",
      folderName: "spec-1",
      title: "A spec",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder",
      revision: 1,
    };
    const htmlRow = {
      kind: "html",
      id: "html-1",
      folderName: "html-1",
      title: "A page",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder",
      head: {
        files: {
          "index.html": {
            sha256: SHA,
            byteLength: 12,
            mediaType: "text/html",
            status: "published",
          },
        },
        capturedAt: 1,
      },
      revision: 2,
    };
    const fileTombstone = {
      kind: "file",
      id: "file-1",
      title: "A file",
      artifactRoomId: null,
      deletedAt: "2026-10-18T00:00:00.000Z",
      revision: 3,
    };

    client.emit({
      ...SNAPSHOT_V11,
      artifactRecords: [specRow, htmlRow],
      deletedArtifacts: [fileTombstone],
    });
    client.emit({
      ...DELTA_V11,
      artifactUpserts: [specRow, htmlRow],
      artifactTombstones: [fileTombstone],
    });

    // A schema that did not know the new discriminants would drop the whole
    // frame, so a missing frame here is the failure this guards against.
    expect(client.snapshots).toHaveLength(1);
    expect(client.deltas).toHaveLength(1);
    const snapshot = client.snapshots[0];
    const delta = client.deltas[0];
    expect(snapshot?.artifactRecords.map((row) => row.kind)).toEqual([
      "spec",
      "html",
    ]);
    expect(snapshot?.deletedArtifacts.map((row) => row.kind)).toEqual(["file"]);
    expect(delta?.artifactUpserts.map((row) => row.kind)).toEqual([
      "spec",
      "html",
    ]);
    expect(delta?.artifactTombstones.map((row) => row.kind)).toEqual(["file"]);
    const html = delta?.artifactUpserts.find((row) => row.kind === "html");
    expect(html?.kind === "html" ? html.head : null).toEqual(htmlRow.head);
  });

  it("keeps the anchor fields a @1.4 host sends on a comment thread, rather than letting an older schema strip them", () => {
    const client = open();
    const anchoredThread = {
      threadId: "thread-1",
      resolved: false,
      createdAt: 1,
      comments: [],
      data: {
        createdByUserId: "user-1",
        anchorKind: "text",
        artboard: "board-1",
        elementId: "tid-1",
        startOffset: 2,
        endOffset: 9,
        label: "Hero heading",
      },
      artifactId: "html-1",
      revision: 1,
    };

    client.emit({ ...SNAPSHOT_V11, commentThreads: [anchoredThread] });
    client.emit({
      ...DELTA_V11,
      commentThreadUpserts: [anchoredThread],
    });

    expect(client.snapshots[0]?.commentThreads[0]?.data).toEqual(
      anchoredThread.data,
    );
    expect(client.deltas[0]?.commentThreadUpserts[0]?.data).toEqual(
      anchoredThread.data,
    );
  });

  it("keeps the drawn item a @1.8 host sends on a comment thread", () => {
    const client = open();
    client.setVersion({ major: 1, minor: 8 });

    client.emit({ ...SNAPSHOT_V11, commentThreads: [THREAD_ON_ITEM] });
    client.emit({ ...DELTA_V11, commentThreadUpserts: [THREAD_ON_ITEM] });

    expect(client.snapshots[0]?.commentThreads[0]?.data).toEqual(
      THREAD_ON_ITEM.data,
    );
    expect(client.deltas[0]?.commentThreadUpserts[0]?.data).toEqual(
      THREAD_ON_ITEM.data,
    );
  });

  // A task-bound stream picks its parser by the minor, so each needs its own.
  it("keeps the drawn item on a task-bound @1.8 stream, and the spot alone at @1.7", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStateSnapshotFrame[] = [];
    const deltas: EpicStateDeltaFrame[] = [];
    new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      resumeProvider: () => null,
      taskSelection: { pair: "state1", authorityEpoch: "epoch-1" },
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onResumed: () => {},
        onDelta: (frame) => deltas.push(frame),
        onTrustChanged: () => {},
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");

    for (const minor of [8, 7]) {
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emit({ ...SNAPSHOT_V11, commentThreads: [THREAD_ON_ITEM] }, null);
      session.emit(
        { ...DELTA_V11, commentThreadUpserts: [THREAD_ON_ITEM] },
        null,
      );
    }

    const onItemThenSpot = [THREAD_ON_ITEM.data, SPOT_DATA];
    expect(snapshots.map((frame) => frame.commentThreads[0]?.data)).toEqual(
      onItemThenSpot,
    );
    expect(deltas.map((frame) => frame.commentThreadUpserts[0]?.data)).toEqual(
      onItemThenSpot,
    );
  });

  it("preserves @1.6 markdown metadata in snapshots and deltas", () => {
    const client = open();
    const objectHead = {
      files: {
        "revision.json": {
          sha256: SHA,
          byteLength: 12,
          mediaType: "application/json",
          status: "published",
          seq: 1,
          scalars: { kind: "spec", title: "A spec" },
        },
      },
      capturedAt: 1,
    };
    const specRow = {
      kind: "spec",
      id: "spec-object-1",
      folderName: "spec-object-1",
      title: "A spec",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder",
      head: objectHead,
      markdownBody: "object",
      revision: 1,
    };

    client.emit({ ...SNAPSHOT_V11, artifactRecords: [specRow] });
    client.emit({
      ...DELTA_V11,
      artifactUpserts: [specRow],
    });

    expect(client.snapshots).toHaveLength(1);
    expect(client.deltas).toHaveLength(1);
    const snapshotRow = client.snapshots[0]?.artifactRecords[0];
    const deltaRow = client.deltas[0]?.artifactUpserts[0];
    expect(
      snapshotRow !== undefined && "head" in snapshotRow
        ? snapshotRow.head
        : null,
    ).toEqual(objectHead);
    expect(
      snapshotRow !== undefined && "markdownBody" in snapshotRow
        ? snapshotRow.markdownBody
        : null,
    ).toBe("object");
    expect(
      deltaRow !== undefined && "head" in deltaRow ? deltaRow.head : null,
    ).toEqual(objectHead);
    expect(
      deltaRow !== undefined && "markdownBody" in deltaRow
        ? deltaRow.markdownBody
        : null,
    ).toBe("object");
  });

  it("delivers a @1.7 snapshot and delta carrying a cancelled ticket", () => {
    const client = open();
    const ticketRow = {
      kind: "ticket",
      id: "ticket-1",
      folderName: "ticket-1",
      title: "A ticket",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      status: 3,
      revision: 1,
    };
    const ticketTombstone = {
      kind: "ticket",
      id: "ticket-2",
      title: "A deleted ticket",
      artifactRoomId: null,
      deletedAt: "2026-10-18T00:00:00.000Z",
      status: 3,
      revision: 2,
    };

    client.emit({
      ...SNAPSHOT_V11,
      artifactRecords: [ticketRow],
      deletedArtifacts: [ticketTombstone],
    });
    client.emit({
      ...DELTA_V11,
      artifactUpserts: [ticketRow],
      artifactTombstones: [ticketTombstone],
    });

    const cancelled = [{ status: 3 }];
    expect(client.snapshots).toMatchObject([
      { artifactRecords: cancelled, deletedArtifacts: cancelled },
    ]);
    expect(client.deltas).toMatchObject([
      { artifactUpserts: cancelled, artifactTombstones: cancelled },
    ]);
  });

  it("refuses a later-only frame on a task-bound @1.3 stream until it declares at a minor that supports it", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStateSnapshotFrame[] = [];
    new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      resumeProvider: () => null,
      taskSelection: { pair: "state1", authorityEpoch: "epoch-1" },
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onResumed: () => {},
        onDelta: () => {},
        onTrustChanged: () => {},
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");
    const olderCancelledTicket = {
      kind: "ticket",
      id: "ticket-1",
      folderName: "ticket-1",
      title: "A ticket",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      assignee: "",
      status: 3,
      revision: 1,
    };
    const cancelled = {
      ...SNAPSHOT_V11,
      artifactRecords: [olderCancelledTicket],
    };

    session.negotiatedSchemaVersion = { major: 1, minor: 3 };
    session.emit(cancelled, null);
    expect(snapshots).toEqual([]);
    session.emit(SNAPSHOT_V11, null);
    expect(snapshots).toHaveLength(1);

    session.negotiatedSchemaVersion = { major: 1, minor: 7 };
    session.emit(cancelled, null);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toMatchObject({ artifactRecords: [{ status: 3 }] });
  });

  it("keeps removedBy and takenOverByArtifactId on a task-bound @1.9 stream and drops them at @1.8", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStateSnapshotFrame[] = [];
    const deltas: EpicStateDeltaFrame[] = [];
    new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      resumeProvider: () => null,
      taskSelection: { pair: "state1", authorityEpoch: "epoch-1" },
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onResumed: () => {},
        onDelta: (frame) => deltas.push(frame),
        onTrustChanged: () => {},
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");

    const tombstone = {
      kind: "file",
      id: "file-1",
      title: "look.css",
      deletedAt: "2026-12-24T12:00:00.000Z",
      revision: 3,
      removedBy: { kind: "person", userId: "user-alice" },
      takenOverByArtifactId: "page-1",
    };

    for (const minor of [9, 8]) {
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emit({ ...SNAPSHOT_V11, deletedArtifacts: [tombstone] }, null);
      session.emit({ ...DELTA_V11, artifactTombstones: [tombstone] }, null);
    }

    expect(snapshots).toHaveLength(2);
    expect(deltas).toHaveLength(2);
    expect(snapshots[0]?.deletedArtifacts[0]).toMatchObject({
      removedBy: { kind: "person", userId: "user-alice" },
      takenOverByArtifactId: "page-1",
    });
    expect(deltas[0]?.artifactTombstones[0]).toMatchObject({
      removedBy: { kind: "person", userId: "user-alice" },
      takenOverByArtifactId: "page-1",
    });
    expect("removedBy" in (snapshots[1]?.deletedArtifacts[0] ?? {})).toBe(
      false,
    );
    expect(
      "takenOverByArtifactId" in (snapshots[1]?.deletedArtifacts[0] ?? {}),
    ).toBe(false);
    expect("removedBy" in (deltas[1]?.artifactTombstones[0] ?? {})).toBe(false);
    expect(
      "takenOverByArtifactId" in (deltas[1]?.artifactTombstones[0] ?? {}),
    ).toBe(false);
  });

  it("keeps the words beside a quote on a task-bound @1.10 stream, and the page alone at @1.9", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStateSnapshotFrame[] = [];
    const deltas: EpicStateDeltaFrame[] = [];
    new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      resumeProvider: () => null,
      taskSelection: { pair: "state1", authorityEpoch: "epoch-1" },
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onResumed: () => {},
        onDelta: (frame) => deltas.push(frame),
        onTrustChanged: () => {},
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");

    for (const minor of [10, 9]) {
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emit(
        { ...SNAPSHOT_V11, commentThreads: [THREAD_ON_QUOTE] },
        null,
      );
      session.emit(
        { ...DELTA_V11, commentThreadUpserts: [THREAD_ON_QUOTE] },
        null,
      );
    }

    const quotedThenPage = [THREAD_ON_QUOTE.data, PAGE_DATA];
    expect(snapshots.map((frame) => frame.commentThreads[0]?.data)).toEqual(
      quotedThenPage,
    );
    expect(deltas.map((frame) => frame.commentThreadUpserts[0]?.data)).toEqual(
      quotedThenPage,
    );
  });

  it("advertises the latest supported minor of each state major", () => {
    const offer = buildStreamManifest(
      hostStreamRpcRegistry,
      CLIENT_SERVED_STREAM_MAJORS,
    )["epic.state.subscribe"];

    expect([
      offeredStreamVersion(offer, 1),
      offeredStreamVersion(offer, 2),
    ]).toEqual([
      epicStateSubscribeV111.schemaVersion,
      epicStateSubscribeV22.schemaVersion,
    ]);
  });

  it("keeps the words beside a quote a @1.10 host sends on a stream with no task", () => {
    const client = open();
    client.setVersion({ major: 1, minor: 10 });
    client.emit({ ...SNAPSHOT_V11, commentThreads: [THREAD_ON_QUOTE] });
    client.emit({ ...DELTA_V11, commentThreadUpserts: [THREAD_ON_QUOTE] });

    expect(client.snapshots[0]?.commentThreads[0]?.data).toEqual(
      THREAD_ON_QUOTE.data,
    );
    expect(client.deltas[0]?.commentThreadUpserts[0]?.data).toEqual(
      THREAD_ON_QUOTE.data,
    );
  });

  it.each([
    { minor: 1, reads: "keeps", data: [THREAD_ON_QUOTE.data, BOARD_SPOT_DATA] },
    { minor: 0, reads: "leaves out", data: [PAGE_DATA, SPOT_DATA] },
  ])(
    "$reads the words beside a quote and the board of a spot on state 2.$minor",
    ({ minor, data }) => {
      const client = open();
      const snapshot = {
        kind: "snapshot",
        authorityEpoch: "epoch-1",
        position: 0,
        basis: "cold",
        reconciledWithCloud: false,
        epicMeta: SNAPSHOT_V11.epicMeta,
        commentThreads: [THREAD_ON_QUOTE, THREAD_ON_BOARD],
        hasBinaryPayload: false,
      };
      const delta = {
        kind: "delta",
        authorityEpoch: "epoch-1",
        seq: 1,
        commentThreadUpserts: [THREAD_ON_QUOTE, THREAD_ON_BOARD],
        commentThreadRemovals: [],
        epicMeta: null,
        hasBinaryPayload: false,
      };
      client.setVersion({ major: 2, minor });
      client.emit(snapshot);
      client.emit(delta);

      const threads = [
        { ...THREAD_ON_QUOTE, data: data[0] },
        { ...THREAD_ON_BOARD, data: data[1] },
      ];
      expect(client.v2Frames).toEqual([
        { ...snapshot, commentThreads: threads },
        { ...delta, commentThreadUpserts: threads },
      ]);
    },
  );

  it("keeps the board of a spot on a task-bound @1.11 stream, and the spot alone at @1.10", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStateSnapshotFrame[] = [];
    const deltas: EpicStateDeltaFrame[] = [];
    new EpicStateStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      resumeProvider: () => null,
      taskSelection: { pair: "state1", authorityEpoch: "epoch-1" },
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onResumed: () => {},
        onDelta: (frame) => deltas.push(frame),
        onTrustChanged: () => {},
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");

    for (const minor of [11, 10]) {
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emit(
        { ...SNAPSHOT_V11, commentThreads: [THREAD_ON_BOARD] },
        null,
      );
      session.emit(
        { ...DELTA_V11, commentThreadUpserts: [THREAD_ON_BOARD] },
        null,
      );
    }

    const onBoardThenSpot = [BOARD_SPOT_DATA, SPOT_DATA];
    expect(snapshots.map((frame) => frame.commentThreads[0]?.data)).toEqual(
      onBoardThenSpot,
    );
    expect(deltas.map((frame) => frame.commentThreadUpserts[0]?.data)).toEqual(
      onBoardThenSpot,
    );
  });

  it("keeps the board of a spot a @1.11 host sends on a stream with no task", () => {
    const client = open();
    client.setVersion({ major: 1, minor: 11 });

    client.emit({ ...SNAPSHOT_V11, commentThreads: [THREAD_ON_BOARD] });
    client.emit({ ...DELTA_V11, commentThreadUpserts: [THREAD_ON_BOARD] });

    expect(client.snapshots[0]?.commentThreads[0]?.data).toEqual(
      BOARD_SPOT_DATA,
    );
    expect(client.deltas[0]?.commentThreadUpserts[0]?.data).toEqual(
      BOARD_SPOT_DATA,
    );
  });
});

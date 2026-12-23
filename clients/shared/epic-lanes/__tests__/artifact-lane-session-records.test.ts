import { describe, expect, it } from "vitest";
import {
  artifactSubscribeServerFrameSchemaV17,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { DocReplicaEvent } from "@traycer-clients/shared/replica-runtime";
import {
  createArtifactLaneAdapter,
  type ArtifactLaneAdapter,
  type SessionRecordsAnswer,
} from "../artifact-lane-adapter";

const ARTIFACT_ID = "artifact-1";
const EPOCH = "epoch-1";
const RECORD = {
  result: "record",
  docGuid: "typed",
  snapshotBase64: "AAA=",
} as const;

interface Lane {
  readonly adapter: ArtifactLaneAdapter;
  readonly callbacks: ArtifactStreamCallbacks;
  readonly questions: readonly {
    readonly requestId: string;
    readonly sessions: readonly string[];
  }[];
  readonly timers: ReadonlySet<() => void>;
  readonly placed: readonly (ArtifactPlacing | null)[];
  readonly events: readonly DocReplicaEvent[];
  readonly serve: (docGuid: string) => void;
  readonly answer: (docGuid: string, requestId: string) => void;
}

/** A lane on a host that takes the question or, being older, does not. */
function openLane(takesQuestion: boolean): Lane {
  const lane: { callbacks: ArtifactStreamCallbacks | null } = {
    callbacks: null,
  };
  const questions: { requestId: string; sessions: readonly string[] }[] = [];
  const timers = new Set<() => void>();
  const stated: (ArtifactPlacing | null)[] = [];
  const events: DocReplicaEvent[] = [];
  const adapter = createArtifactLaneAdapter({
    epicId: "epic-1",
    artifactId: ARTIFACT_ID,
    authorityEpoch: EPOCH,
    streamClientFactory: ({ callbacks }) => {
      lane.callbacks = callbacks;
      return {
        applyUpdate: (_docGuid, _update, placed) => {
          stated.push(placed);
        },
        awareness: () => undefined,
        needSessionRecords: (_docGuid, requestId, sessions) => {
          if (takesQuestion) questions.push({ requestId, sessions });
          return takesQuestion;
        },
        close: () => undefined,
      };
    },
    readDocSeed: () => null,
    isDisposed: () => false,
  });
  adapter.attach({
    environment: {
      clock: { now: () => 0 },
      scheduler: {
        schedule: (_ms, run) => {
          timers.add(run);
          return { cancel: () => timers.delete(run) };
        },
        scheduleMicrotask: () => {},
      },
      logger: { debug: () => {}, warn: () => {}, error: () => {} },
    },
    emit: (event) => {
      events.push(event);
    },
    reportResume: () => undefined,
    reportStatus: () => undefined,
    requestReplacement: () => undefined,
  });
  const { callbacks } = lane;
  if (callbacks === null) throw new Error("the lane opened no stream");
  const serve = (docGuid: string): void => {
    const frame = artifactSubscribeServerFrameSchemaV17.parse({
      kind: "doc",
      authorityEpoch: EPOCH,
      artifactId: ARTIFACT_ID,
      docGuid,
      stateVectorBase64: "",
      hasBinaryPayload: true,
    });
    if (frame.kind !== "doc") throw new Error("expected a doc frame");
    callbacks.onDoc(frame, new Uint8Array([0, 0]));
  };
  const answer = (docGuid: string, requestId: string): void => {
    const frame = artifactSubscribeServerFrameSchemaV17.parse({
      kind: "sessionRecords",
      authorityEpoch: EPOCH,
      artifactId: ARTIFACT_ID,
      docGuid,
      requestId,
      records: [RECORD],
      hasBinaryPayload: false,
    });
    if (frame.kind !== "sessionRecords") throw new Error("expected an answer");
    callbacks.onSessionRecords(frame);
  };
  callbacks.onConnectionStatus("open", null, null, null);
  serve("served");
  return {
    adapter,
    callbacks,
    questions,
    timers,
    placed: stated,
    events,
    serve,
    answer,
  };
}

const ask = (
  { adapter }: Lane,
  docGuid: string,
): Promise<SessionRecordsAnswer> =>
  adapter.readSessionRecords({ docGuid, sessions: ["typed"], waitMs: 5_000 });

describe("createArtifactLaneAdapter - session records", () => {
  it("returns the answer to its question", async () => {
    const lane = openLane(true);
    const records = ask(lane, "served");
    expect(lane.questions[0].sessions).toEqual(["typed"]);
    lane.answer("served", lane.questions[0].requestId);
    expect(await records).toEqual([RECORD]);
    expect(lane.timers.size).toBe(0);
  });

  it("returns nothing at once from a host that cannot be asked", async () => {
    const lane = openLane(false);
    expect(await ask(lane, "served")).toEqual([]);
    expect(lane.timers.size).toBe(0);
  });

  const ends: readonly (readonly [string, (lane: Lane) => void])[] = [
    [
      "the host does not answer in time",
      ({ timers }) => {
        for (const run of [...timers]) run();
      },
    ],
    [
      "the host serves the document again",
      ({ serve }) => {
        serve("served");
      },
    ],
    [
      "the host serves another document",
      ({ serve }) => {
        serve("served next");
      },
    ],
    [
      "the connection is lost",
      ({ callbacks }) => {
        callbacks.onConnectionStatus("reconnecting", null, null, null);
      },
    ],
    [
      "the host cannot serve the document for now",
      ({ callbacks }) => {
        callbacks.onUnavailable({
          kind: "unavailable",
          authorityEpoch: EPOCH,
          artifactId: ARTIFACT_ID,
          code: "artifactNotFound",
          reason: "not here yet",
          terminal: false,
          hasBinaryPayload: false,
        });
      },
    ],
    [
      "the lane closes",
      ({ adapter }) => {
        adapter.closeTransport();
      },
    ],
  ];
  it.each(ends)(
    "returns nothing where %s, whatever comes later",
    async (_name, end) => {
      const lane = openLane(true);
      const records = ask(lane, "served");
      end(lane);
      lane.answer("served", lane.questions[0].requestId);
      expect(await records).toEqual([]);
      expect(lane.timers.size).toBe(0);
    },
  );

  it("takes no answer to another question or about another document", async () => {
    const lane = openLane(true);
    const records = ask(lane, "served");
    const [{ requestId }] = lane.questions;
    lane.answer("served", "another question");
    lane.answer("another document", requestId);
    for (const run of [...lane.timers]) run();
    expect(await records).toEqual([]);
  });
});

describe("createArtifactLaneAdapter - placed edits", () => {
  const PLACED: ArtifactPlacing = {
    placedId: "placing-1",
    onPublishedSeq: 4,
    sessions: [{ docGuid: "typed", snapshotBase64: "AAA=" }],
  };

  it("sends what an edit places again along with it", () => {
    const { adapter, placed } = openLane(true);
    for (const statement of [PLACED, null])
      adapter.send({
        kind: "apply-update",
        docGuid: "served",
        update: new Uint8Array([0, 0]),
        placed: statement,
      });
    expect(placed).toEqual([PLACED, null]);
  });

  it("reports a refused placing and waits for no more records", async () => {
    const lane = openLane(true);
    const records = ask(lane, "served");
    lane.callbacks.onPlacedRefused({
      kind: "placedRefused",
      authorityEpoch: EPOCH,
      artifactId: ARTIFACT_ID,
      docGuid: "served",
      placedId: PLACED.placedId,
      hasBinaryPayload: false,
    });
    expect(await records).toEqual([]);
    expect(lane.events.at(-1)).toEqual({
      kind: "doc-placed-refused",
      authorityEpoch: EPOCH,
      docId: ARTIFACT_ID,
      docGuid: "served",
      placedId: PLACED.placedId,
    });
  });
});

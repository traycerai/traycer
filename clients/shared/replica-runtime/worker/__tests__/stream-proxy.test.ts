/**
 * The stream proxy, driven through BOTH real halves.
 *
 * `createWorkerStreamClient` and `createStreamProxyHost` are the production
 * objects; what is faked is the socket (`createRecordingStreamClient`) and the
 * pipe. So a test here exercises the real correlation, the real params
 * narrowing and the real close semantics against a real serialization boundary.
 */
import type { ArtifactWriteSession } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import { stubMainCallHandlers } from "../test-support/stub-main-call-handlers";
import { describe, expect, it } from "vitest";
import {
  EPIC_WORKER_STREAM_METHOD_LIST,
  OPEN_PARAMS_SCHEMA_SOURCES,
  parseStreamProxyFrame,
  STREAM_PROXY_UNKNOWN_METHOD_CODE,
} from "../stream-proxy-protocol";
import { createFakeBridgePair } from "../test-support/fake-bridge-pair";
import { stubRuntimeWorkerCallHandlers } from "../test-support/stub-runtime-worker-call-handlers";
import {
  createMainBridgeEndpoint,
  createWorkerBridgeEndpoint,
} from "../bridge-endpoint";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { CLIENT_SERVED_STREAM_MAJORS } from "@traycer-clients/shared/host-transport/served-stream-majors";
import { connect } from "../test-support/stream-proxy-rig";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  CALL_RESPONSE_PARSERS,
  MAIN_CALL_RESPONSE_PARSERS,
  isWorkerToMainFrame,
  MAIN_CALL_KINDS,
  RUNTIME_WORKER_CALL_KINDS,
  MAIN_TO_WORKER_EVENT_KINDS,
  RUNTIME_BRIDGE_PROTOCOL_VERSION,
  WORKER_TO_MAIN_EVENT_KINDS,
} from "../bridge-protocol";

describe("the closed method union", () => {
  it("names exactly the three methods the epic's wrappers subscribe", () => {
    expect([...EPIC_WORKER_STREAM_METHOD_LIST].sort()).toEqual([
      "artifact.subscribe",
      "epic.state.subscribe",
      "epic.status.subscribe",
    ]);
  });

  it("parses each method's params with the open schema of the version the client advertises", () => {
    // Guards a CHANGED open schema. `OPEN_PARAMS_SCHEMA_SOURCES` names each
    // contract by hand, so when the advertised version moves to a contract with
    // another open schema, the worker emits params that main still parses with
    // the old one: a strict schema rejects the open, a loose one strips the new
    // field, and neither is a compile error because `ParamsOf`'s union still
    // contains the old output.
    //
    // Identity (`toBe`), not shape: two schemas can have identical shapes,
    // which is exactly when the drift is most invisible.
    const manifest = buildStreamManifest(
      hostStreamRpcRegistry,
      CLIENT_SERVED_STREAM_MAJORS,
    );
    for (const method of EPIC_WORKER_STREAM_METHOD_LIST) {
      if (method === "epic.state.subscribe") continue;
      const advertised = manifest[method];
      const methodRegistry: unknown = hostStreamRpcRegistry[method];
      expect(isRecord(methodRegistry)).toBe(true);
      if (!isRecord(methodRegistry)) continue;

      const line: unknown = methodRegistry[String(advertised.major)];
      expect(isRecord(line)).toBe(true);
      if (!isRecord(line)) continue;

      const versions: unknown = line.versions;
      expect(isRecord(versions)).toBe(true);
      if (!isRecord(versions)) continue;

      const entry: unknown = versions[String(advertised.minor)];
      expect(isRecord(entry)).toBe(true);
      if (!isRecord(entry)) continue;

      const contract: unknown = entry.contract;
      expect(isRecord(contract)).toBe(true);
      if (!isRecord(contract)) continue;

      expect(OPEN_PARAMS_SCHEMA_SOURCES[method].openRequestSchema).toBe(
        contract.openRequestSchema,
      );
    }
  });
});

describe("the bridge vocabulary and its version", () => {
  it("names every event kind in both directions, beside the version", () => {
    // This pin exists because the version constant FAILED to move when 2c
    // replaced the vocabulary, and no pin could see it: the skew test compares
    // `VERSION - 1` against `VERSION`, so it stays green at any value. A
    // relative pin proves the refusal MECHANISM, never the NUMBER.
    //
    // Nothing can prove a number should have changed. What this does is couple
    // the two: editing either union reddens this test, and the comment the
    // reader lands on is the one telling them to bump. That is a prompt, not a
    // proof, and it is named as such rather than dressed up as coverage.
    // 14 since incremental replica-data settlements and provisional root
    // updates. The worker now reports retained task-row bytes separately, so
    // an older worker would leave that managed data invisible to main.
    // 16 since replacement write custody and GUID-scoped body traffic.
    // 17 sends a pinned body cut and settles carried edits on the target.
    // 18 carries artifact-scoped seed requirements and body completeness.
    // 19 publishes exact renderer cut coverage on the body return leg.
    // 20 reads an outgoing session's pending chat creations and carries them
    // to its successor.
    // 21 carries the rows an outgoing session showed into its successor until
    // the successor's first list answer.
    // 22 says when a body batch is unanswered.
    // 23 pauses the sending of body batches.
    // 24 since every chat record row carries `pendingMove` and the worker takes
    // no terminal-agent record commands. A v23 worker would project a row the
    // host is still converting as an openable chat.
    // 25 states and clears a candidate body's published-position demand.
    // 26 allows the renderer to repeat an unanswered held-body prepare.
    // 27 returns only captured bodies and their completeness in a carry
    // manifest. 28 sends the chat migration's Try again.
    // 29 removes the root-state transfer and direct root mutations.
    // 30 separates remote archive confirmation from confirmed removal.
    // 31 removes the attachment calls.
    // 32 asks what the server holds of the documents held edits were made in.
    // 33 reports a refused placing and carries what a placing states.
    // 34 carries separate state open candidates for the two wire majors.
    // 35 carries main's pin answers for lane writes to the worker's queue (`observe-lane-pins`).
    // 36 names, in the activation of a carried prefix, the lane writes whose proof was complete.
    // 37 carries the required state line for a task-authorized declaration.
    // 38 carries whether the page supports task state selection.
    // 42 carries the rows the stream named after a list was asked.
    expect(RUNTIME_BRIDGE_PROTOCOL_VERSION).toBe(42);
    expect(MAIN_TO_WORKER_EVENT_KINDS).toEqual([
      "bootstrap",
      "current-user",
      "stream/frame",
      "stream/session-version",
      "stream/status",
      "stream/state-declaration",
      "stream/manifest",
      "accounting/demote",
      "runtime/command",
      "body/awareness-out",
      "shutdown",
    ]);
    expect(WORKER_TO_MAIN_EVENT_KINDS).toEqual([
      "ready",
      "log",
      "projection",
      "stream/open",
      "stream/params",
      "stream/send",
      "stream/reconnect",
      "stream/close",
      "fatal",
      "accounting/books",
      "accounting/settle",
      "body/doc-in",
      "body/cuts-covered",
      "body/offered",
      "body/placed-refused",
      "body/awareness-in",
    ]);
    // CALLS too, which this pin did not cover until `mutation/apply` was added
    // without the version moving. Events were coupled to the version and calls
    // were not, so the one direction that can silently do nothing was the one
    // direction nothing watched.
    expect(RUNTIME_WORKER_CALL_KINDS).toEqual([
      "body/materialize",
      // `body/release` reached the vocabulary in `38b903ca` ("body/release
      // forward-only lifecycle both sides") and this pin was not moved with it.
      // It stayed red from that commit until the gate ran the shared suites
      // again - the pin worked exactly as designed and nobody was reading it,
      // which is the same failure mode as the `mutation/apply` gap the comment
      // above records. The rule the pin exists to enforce is that BOTH pins
      // move on every vocabulary change; the rule that was actually missing is
      // that the shared suite gets run.
      "body/release",
      "body/demote",
      "body/accept-carry",
      "body/takeover-seed",
      "body/session-records",
      "body/read-carry",
      "body/pause-sending",
      "body/update",
      "mutation/apply",
      "artifact-membership/refresh",
      "command/enqueue",
      "command/adopt-replacement",
      "chat-creations/read",
    ]);
  });
});

describe("session records bridge response", () => {
  it("keeps what a server states of a document, and that nothing arrived", () => {
    const parse = CALL_RESPONSE_PARSERS["body/session-records"];
    const record = { docGuid: "doc-a", snapshotBase64: "AAA=" };
    const nothing = { result: "nothing", docGuid: "doc-b" };
    const answer = { records: [record, nothing] };
    expect(parse(structuredClone(answer))).toEqual(answer);
  });

  it.each([
    { result: "missing", docGuid: "doc-b" },
    { result: "nothing" },
    { result: "none", docGuid: "doc-b" },
  ])("takes no statement from %o", (entry) => {
    const parse = CALL_RESPONSE_PARSERS["body/session-records"];
    expect(parse({ records: [entry] })).toEqual({ records: [] });
  });
});

describe("body carry admission bridge response", () => {
  it("round-trips admitted cut identity and rejects malformed admissions", () => {
    const parse = CALL_RESPONSE_PARSERS["body/read-carry"];
    const response = {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: "artifact-a",
          source: {
            sourceDocGuid: "doc-a",
            workerUpdate: Uint8Array.of(3),
            baseUpdate: Uint8Array.of(1),
            localUpdate: Uint8Array.of(2),
            includedLocalSequence: 4,
          },
        },
      ],
      admittedCuts: [
        { artifactId: "artifact-a", binding: "binding-a", sequences: [1, 3] },
      ],
    };
    expect(parse(response)).toEqual(response);
    const [body] = response.bodies;
    expect(
      parse({
        ...response,
        bodies: [{ ...body, source: { ...body.source, workerUpdate: [3] } }],
      }),
    ).toBeNull();
    expect(
      parse({
        ...response,
        admittedCuts: [
          { artifactId: "artifact-a", binding: "binding-a", sequences: [1, 1] },
        ],
      }),
    ).toBeNull();
    expect(
      parse({
        ...response,
        admittedCuts: [
          { artifactId: "artifact-a", binding: "", sequences: [1] },
        ],
      }),
    ).toBeNull();
  });
});

describe("the worker->main calls", () => {
  it("names exactly its two members", () => {
    // BY NAME, not counted. This map went 0 -> 2 -> 0 -> 1 -> 2 across five
    // rulings; the count alone would have read the same at three of those
    // points while naming entirely different calls - and the first `2` was
    // `main/auth-revalidate` + `main/mint-credential`, which share not one
    // member with today's.
    expect([...MAIN_CALL_KINDS]).toEqual([
      "main/write-command",
      "main/lane-unary",
    ]);
  });

  it("round-trips a classified failure without an Error crossing", async () => {
    const pair = createFakeBridgePair("queued");
    // Main CLASSIFIES; the wire carries the verdict. An `Error` does not
    // survive structured clone, so a handler that threw would reach the worker
    // as a `BridgeCallError` with the classification lost.
    createMainBridgeEndpoint(
      pair.main,
      stubMainCallHandlers({
        "main/write-command": () =>
          Promise.resolve({
            ok: false,
            failure: {
              kind: "unknown-outcome",
              reason: "keyed attempt went ambiguous",
            },
          }),
      }),
    );
    const worker = createWorkerBridgeEndpoint(
      pair.worker,
      stubRuntimeWorkerCallHandlers({}),
    );

    const answered = worker.call("main/write-command", {
      commandId: "cmd-1",
      intent: { kind: "noop" },
      attempt: 1,
      fieldValues: null,
    });
    await pair.flush();

    // `unknown-outcome` specifically: a response typed `queued | dropped` would
    // have flattened it, and it is the arm that exists so an ambiguous keyed
    // attempt is NOT retried blindly.
    await expect(answered).resolves.toEqual({
      ok: false,
      failure: {
        kind: "unknown-outcome",
        reason: "keyed attempt went ambiguous",
      },
    });
    worker.dispose();
  });

  it("carries what a write's field may show to main", async () => {
    const pair = createFakeBridgePair("queued");
    const asked: unknown[] = [];
    createMainBridgeEndpoint(
      pair.main,
      stubMainCallHandlers({
        "main/write-command": (request) => {
          asked.push(request);
          return Promise.resolve({ ok: true, hostId: "host-1", lane: null });
        },
      }),
    );
    const worker = createWorkerBridgeEndpoint(
      pair.worker,
      stubRuntimeWorkerCallHandlers({}),
    );
    const request = {
      commandId: "cmd-1",
      intent: { kind: "noop" },
      attempt: 1,
      fieldValues: ["One", null, 3],
    };

    const answered = worker.call("main/write-command", request);
    await pair.flush();

    await answered;
    expect(asked).toEqual([request]);
    worker.dispose();
  });

  it("carries main's refusal at its last check as an abandoned resolution", async () => {
    const pair = createFakeBridgePair("queued");
    createMainBridgeEndpoint(
      pair.main,
      stubMainCallHandlers({
        "main/write-command": () =>
          Promise.resolve({
            ok: false,
            failure: { kind: "rejected", resolution: { kind: "abandoned" } },
          }),
      }),
    );
    const worker = createWorkerBridgeEndpoint(
      pair.worker,
      stubRuntimeWorkerCallHandlers({}),
    );

    const answered = worker.call("main/write-command", {
      commandId: "cmd-1",
      intent: { kind: "noop" },
      attempt: 2,
      fieldValues: null,
    });
    await pair.flush();

    await expect(answered).resolves.toEqual({
      ok: false,
      failure: { kind: "rejected", resolution: { kind: "abandoned" } },
    });
    worker.dispose();
  });

  it.each([true, false])(
    "carries whether a failed write may have run (%s), and whether its attempt did not, to the worker",
    async (mayHaveRun) => {
      const pair = createFakeBridgePair("queued");
      const reply = {
        ok: false as const,
        failure: {
          kind: "queued" as const,
          reason: "no connection",
          boundedRetry: true,
          retryAfterMs: null,
        },
        mayHaveRun,
        attemptDidNotRun: !mayHaveRun,
      };
      createMainBridgeEndpoint(
        pair.main,
        stubMainCallHandlers({
          "main/write-command": () => Promise.resolve(reply),
        }),
      );
      const worker = createWorkerBridgeEndpoint(
        pair.worker,
        stubRuntimeWorkerCallHandlers({}),
      );

      const answered = worker.call("main/write-command", {
        commandId: "cmd-1",
        intent: { kind: "noop" },
        attempt: 1,
        fieldValues: null,
      });
      await pair.flush();

      await expect(answered).resolves.toEqual(reply);
      worker.dispose();
    },
  );

  it("refuses a queued verdict that lost its retry policy", async () => {
    const pair = createFakeBridgePair("queued");
    const listeners = new Set<(message: unknown) => void>();
    const responder = {
      post(message: unknown): void {
        if (!isWorkerToMainFrame(message) || message.frame !== "main-call") {
          return;
        }
        for (const listener of [...listeners]) {
          listener({
            frame: "main-result",
            callId: message.callId,
            // `boundedRetry` missing. It decides whether a queued command may
            // wait offline without a deadline, so a defaulted one is a command
            // with no retry policy at all.
            result: {
              outcome: "ok",
              value: { ok: false, failure: { kind: "queued", reason: "x" } },
            },
          });
        }
      },
      subscribe(listener: (message: unknown) => void): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const worker = createWorkerBridgeEndpoint(
      responder,
      stubRuntimeWorkerCallHandlers({}),
    );

    const pending = worker.call("main/write-command", {
      commandId: "cmd-1",
      intent: null,
      attempt: 1,
      fieldValues: null,
    });

    await expect(pending).rejects.toThrow("The main thread answered");
    worker.dispose();
    void pair;
  });

  describe("the ok reply to a write command", () => {
    const parse = MAIN_CALL_RESPONSE_PARSERS["main/write-command"];
    const sighting = {
      attempt: 2,
      heardUnder: { authorityEpoch: "epoch-1", cycle: 3 },
      answer: {
        state: "live",
        identity: { kind: "spec", createdAt: 7 },
        title: "Title",
        status: null,
        parentId: "p",
      },
    };

    it("takes a null sighting and a well-formed one, as it was sent", () => {
      expect(parse({ ok: true, hostId: "host-1", lane: null })).toEqual({
        ok: true,
        hostId: "host-1",
        lane: null,
      });
      expect(parse({ ok: true, hostId: "host-1", lane: sighting })).toEqual({
        ok: true,
        hostId: "host-1",
        lane: sighting,
      });
      expect(
        parse({
          ok: true,
          hostId: "host-1",
          lane: { ...sighting, heardUnder: null, answer: { state: "deleted" } },
        }),
      ).toEqual({
        ok: true,
        hostId: "host-1",
        lane: { ...sighting, heardUnder: null, answer: { state: "deleted" } },
      });
    });

    it.each([
      ["no lane", { ok: true, hostId: "host-1" }],
      [
        "a lane that is not a sighting",
        { ok: true, hostId: "host-1", lane: 1 },
      ],
      [
        "a sighting with no attempt",
        {
          ok: true,
          hostId: "host-1",
          lane: { ...sighting, attempt: undefined },
        },
      ],
      [
        "an answer in a state the lane does not have",
        {
          ok: true,
          hostId: "host-1",
          lane: { ...sighting, answer: { state: "pending" } },
        },
      ],
      [
        "a record mode whose cycle is not a number",
        {
          ok: true,
          hostId: "host-1",
          lane: {
            ...sighting,
            heardUnder: { authorityEpoch: "epoch-1", cycle: "3" },
          },
        },
      ],
      [
        "a live answer with no identity",
        {
          ok: true,
          hostId: "host-1",
          lane: {
            ...sighting,
            answer: { ...sighting.answer, identity: undefined },
          },
        },
      ],
    ])("refuses a reply with %s", (_label, reply) => {
      expect(parse(reply)).toBeNull();
    });
  });

  it("takes a chat migration Try again answer in the contract's shape, and refuses one outside it", async () => {
    function answering(value: unknown) {
      const listeners = new Set<(message: unknown) => void>();
      return {
        post(message: unknown): void {
          if (!isWorkerToMainFrame(message) || message.frame !== "main-call") {
            return;
          }
          for (const listener of [...listeners]) {
            listener({
              frame: "main-result",
              callId: message.callId,
              result: { outcome: "ok", value },
            });
          }
        },
        subscribe(listener: (message: unknown) => void): () => void {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    }
    const refused = {
      ok: true,
      kind: "retry-chat-migration",
      response: { refused: "no-access" },
    };
    const taken = createWorkerBridgeEndpoint(
      answering(refused),
      stubRuntimeWorkerCallHandlers({}),
    );
    await expect(
      taken.call("main/lane-unary", { kind: "retry-chat-migration" }),
    ).resolves.toEqual(refused);
    taken.dispose();

    const foreign = createWorkerBridgeEndpoint(
      answering({ ...refused, response: { refused: "busy" } }),
      stubRuntimeWorkerCallHandlers({}),
    );
    await expect(
      foreign.call("main/lane-unary", { kind: "retry-chat-migration" }),
    ).rejects.toThrow("The main thread answered");
    foreign.dispose();
  });
});

describe("stream proxy — opening", () => {
  it("opens a real session per subscribe and narrows its params", () => {
    const { recording, worker } = connect();

    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-1" });

    expect(recording.opened()).toHaveLength(1);
    expect(recording.opened()[0]?.method).toBe("epic.status.subscribe");
    // Narrowed by the contract's own schema on the way through, not passed
    // along as whatever arrived.
    expect(recording.opened()[0]?.initialParams).toEqual({ epicId: "epic-1" });
  });

  it("returns a session SYNCHRONOUSLY, before any reply could arrive", () => {
    const { worker } = connect();
    // The whole reason the worker assigns the `streamId`: `IStreamClient`
    // promises a session now, and there is no `await` at that call site.
    const session = worker.client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    expect(typeof session.sendClientFrame).toBe("function");
    expect(session.getNegotiatedSchemaVersion()).toBeNull();
  });

  it("re-reads a params provider on every wire subscribe", () => {
    const { recording, worker } = connect();
    // `resume` is a lane cursor or null, per the contract - the parser rejected
    // a string here, which is the narrowing doing its job on a real schema.
    let resume: null | {
      readonly authorityEpoch: string;
      readonly position: number;
    } = null;

    worker.client.subscribeWithParamsProvider("epic.state.subscribe", () => ({
      epicId: "epic-1",
      resume,
    }));
    const opened = recording.opened()[0];
    expect(opened?.paramsProvider).not.toBeNull();

    // A reconnect re-declare reads the provider again. Main answers from the
    // last value the worker pushed - the provider itself cannot cross, because
    // `WsStreamClient` invokes it synchronously.
    resume = { authorityEpoch: "epoch-1", position: 7 };
    opened?.emitStatus("reconnecting", null);
    expect(opened?.readParams()).toEqual({
      epicId: "epic-1",
      resume: { authorityEpoch: "epoch-1", position: 7 },
    });
  });

  it("passes a v1 state cursor to main intact under the pin the client serves", () => {
    const { recording, worker } = connect();
    const resume = { authorityEpoch: "epoch-1", position: 7 };

    worker.client.subscribe("epic.state.subscribe", {
      epicId: "epic-1",
      resume,
    });

    expect(recording.opened()).toHaveLength(1);
    expect(recording.opened()[0]?.initialParams).toEqual({
      epicId: "epic-1",
      resume,
    });
  });

  it("refuses a v2-only state cursor at main under that pin, opening no session", () => {
    const { recording, worker } = connect();

    // The sync fake bridge carries main's parse failure back to this call, so
    // it is caught here to let the test go on; in production the bridge is
    // async and the call never throws. What holds in both is that main opens
    // no session.
    expect(() =>
      worker.client.subscribe("epic.state.subscribe", {
        epicId: "epic-1",
        resume: {
          major: 2,
          authorityEpoch: "epoch-1",
          projectedPosition: 7,
        },
      }),
    ).toThrow();

    expect(recording.opened()).toHaveLength(0);
  });

  it("refuses a method outside the union with its OWN fatal code", () => {
    const { recording, worker, toWorker } = connect();
    worker.client.subscribe("chat.subscribe", { chatId: "chat-1" });

    // No throw: this runs in a message listener, where a throw is an unhandled
    // error with no route back. And no real session was opened.
    expect(recording.opened()).toHaveLength(0);
    const refusal = toWorker.find((event) => event.kind === "stream/status");
    expect(refusal).toBeDefined();
    if (refusal?.kind === "stream/status") {
      expect(refusal.status.status).toBe("closed");
      expect(
        refusal.status.reason?.kind === "fatalError"
          ? refusal.status.reason.details.code
          : null,
      ).toBe(STREAM_PROXY_UNKNOWN_METHOD_CODE);
      // NOT `INCOMPATIBLE`: that is read by `isMethodIncompatibleClose` as a
      // verdict about the HOST's capability, and would pin a permanent "too
      // old" on a host that serves the method perfectly well.
      expect(
        refusal.status.reason?.kind === "fatalError"
          ? refusal.status.reason.details.code
          : null,
      ).not.toBe("INCOMPATIBLE");
    }
  });

  it("carries a reconnect's retry cause to the worker session intact", () => {
    const { recording, worker } = connect();
    const session = worker.client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    const heard: Array<{
      readonly status: string;
      readonly reason: unknown;
      readonly retryCause: FatalErrorDetails | null;
    }> = [];
    session.onStatusChange((status, reason, retryCause) => {
      heard.push({ status, reason, retryCause });
    });
    const retryCause: FatalErrorDetails = {
      code: "EPIC_INIT_FAILED",
      reason: "cloud unreachable while opening",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    };

    recording.opened()[0]?.emitRetryableReconnect(retryCause);

    // Across the real serialization boundary: the worker's listener gets the
    // host's details, and still no close reason on a reconnect.
    expect(heard).toEqual([
      { status: "reconnecting", reason: null, retryCause },
    ]);
  });

  it("carries a held and a continued transition to the worker session, and a null reconnect after them", () => {
    const { recording, worker } = connect();
    const session = worker.client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    const heard: Array<{
      readonly status: string;
      readonly continuity: unknown;
    }> = [];
    session.onStatusChange((status, _reason, _retryCause, continuity) => {
      heard.push({ status, continuity });
    });

    recording.opened()[0]?.emitContinuity("reconnecting", "held");
    recording.opened()[0]?.emitContinuity("open", "continued");
    recording.opened()[0]?.emitContinuity("reconnecting", null);

    expect(heard).toEqual([
      { status: "reconnecting", continuity: "held" },
      { status: "open", continuity: "continued" },
      { status: "reconnecting", continuity: null },
    ]);
  });
});

describe("stream proxy — versions", () => {
  it.each(["current", "reconnected", "edited", "expired"])(
    "checks a placed deletion at socket dispatch (%s)",
    async (state) => {
      const { recording, worker, pair } = connect();
      const session: ArtifactWriteSession = worker.client.subscribe(
        "artifact.subscribe",
        {
          epicId: "e",
          artifactId: "a",
          authorityEpoch: "epoch-1",
          identityGuard: null,
        },
      );
      const opened = recording.opened()[0];
      if (!opened || !session.sendPlacedFrame)
        throw new Error("expected a bridged artifact session");
      opened.setNegotiatedVersion({ major: 1, minor: 8 });
      opened.emitStatus("open", null);
      const answer = {
        kind: "sessionRecords",
        docGuid: "d",
        hasBinaryPayload: false,
      };
      opened.emitFrame(answer, null);
      pair.setDelivery("queued");
      const envelope = {
        kind: "applyUpdate",
        docGuid: "d",
        hasBinaryPayload: true,
        placed: {
          placedId: "one",
          onPublishedSeq: 70,
          sessions: [{ docGuid: "old", snapshotBase64: "AAA=" }],
        },
      };
      session.sendPlacedFrame(
        envelope,
        new Uint8Array([5]),
        state === "expired" ? 0 : Date.now() + 60000,
      );
      if (state === "reconnected") {
        opened.emitStatus("reconnecting", null);
        opened.emitStatus("open", null);
      }
      if (state === "edited")
        opened.emitFrame(
          { kind: "docUpdate", docGuid: "d", hasBinaryPayload: true },
          new Uint8Array([9]),
        );
      await pair.flush();
      expect(opened.sent).toEqual(
        state === "current"
          ? [{ envelope, binaryPayload: new Uint8Array([5]) }]
          : [],
      );
      expect(opened.reconnectCount()).toBe(state === "current" ? 0 : 1);
    },
  );

  it("reclaims a placed edit when the socket loses support while the edit crosses the bridge", async () => {
    const { recording, worker, pair } = connect();
    const session = worker.client.subscribe("artifact.subscribe", {
      epicId: "e",
      artifactId: "a",
      authorityEpoch: "epoch-1",
      identityGuard: null,
    });
    const opened = recording.opened()[0];
    if (!opened) throw new Error("Expected an artifact subscription");
    opened.setNegotiatedVersion({ major: 1, minor: 8 });
    opened.emitStatus("open", null);
    const question = {
      kind: "needSessionRecords",
      artifactId: "a",
      docGuid: "d",
      requestId: "ask",
      sessions: ["old"],
      hasBinaryPayload: false,
    };
    const update = {
      kind: "applyUpdate",
      artifactId: "a",
      docGuid: "d",
      hasBinaryPayload: true,
    };
    const placed = {
      placedId: "place",
      onPublishedSeq: 70,
      sessions: [{ docGuid: "old", snapshotBase64: "AAA=" }],
    };

    pair.setDelivery("queued");
    session.sendClientFrame({ ...question, heldSince: 70 }, null);
    session.sendClientFrame({ ...update, placed }, new Uint8Array([1]));
    opened.setNegotiatedVersion({ major: 1, minor: 7 });
    await pair.flush();
    expect(opened.sent).toEqual([{ envelope: question, binaryPayload: null }]);
    expect(opened.reconnectCount()).toBe(1);

    // Ordinary writes still work on the older peer. A new capable opening
    // receives the whole statement and question.
    opened.emitStatus("reconnecting", null);
    opened.emitStatus("open", null);
    await pair.flush();
    session.sendClientFrame(update, new Uint8Array([2]));
    await pair.flush();
    opened.setNegotiatedVersion({ major: 1, minor: 8 });
    opened.emitStatus("open", null);
    await pair.flush();
    session.sendClientFrame({ ...question, heldSince: 70 }, null);
    session.sendClientFrame({ ...update, placed }, new Uint8Array([3]));
    await pair.flush();
    expect(opened.sent.slice(1)).toEqual([
      { envelope: update, binaryPayload: new Uint8Array([2]) },
      { envelope: { ...question, heldSince: 70 }, binaryPayload: null },
      { envelope: { ...update, placed }, binaryPayload: new Uint8Array([3]) },
    ]);
  });

  it("pushes the negotiated version BEFORE the status it belongs to", () => {
    const { recording, worker, toWorker } = connect();
    const session = worker.client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    const opened = recording.opened()[0];

    let versionAtOpen: string | null = null;
    session.onStatusChange((status) => {
      if (status === "open") {
        const version = session.getNegotiatedSchemaVersion();
        versionAtOpen =
          version === null ? null : `${version.major}.${version.minor}`;
      }
    });

    opened?.setNegotiatedVersion({ major: 1, minor: 2 });
    opened?.emitStatus("open", null);

    // The ordering is the point: a worker reacting to `open` must already read
    // the version negotiated FOR that open, not the previous one or null.
    expect(versionAtOpen).toBe("1.2");
    const kinds = toWorker.map((event) => event.kind);
    expect(kinds.indexOf("stream/session-version")).toBeLessThan(
      kinds.indexOf("stream/status"),
    );
  });

  it("re-pushes the client-wide manifest and answers the new version", () => {
    const { worker } = connect();
    const heard: number[] = [];
    worker.subscribeManifest(() => heard.push(1));

    worker.deliverManifest({
      methodVersions: [
        { method: "epic.status.subscribe", version: { major: 1, minor: 1 } },
      ],
      methodSupport: [
        { method: "epic.status.subscribe", support: "supported" },
      ],
    });
    expect(
      worker.client.getMethodSchemaVersion("epic.status.subscribe"),
    ).toEqual({
      major: 1,
      minor: 1,
    });

    // A host restart heals through `reconcileMethodSchemaVersion`, so the
    // manifest is re-pushed. A worker holding the previous incarnation's
    // version would gate an additive minor-line feature on the wrong answer.
    worker.deliverManifest({
      methodVersions: [
        { method: "epic.status.subscribe", version: { major: 1, minor: 3 } },
      ],
      methodSupport: [
        { method: "epic.status.subscribe", support: "supported" },
      ],
    });
    expect(
      worker.client.getMethodSchemaVersion("epic.status.subscribe"),
    ).toEqual({
      major: 1,
      minor: 3,
    });
    expect(heard).toHaveLength(2);
  });
});

describe("stream proxy — messages for something that is gone", () => {
  it("drops a frame and a status for a stream the worker has closed", () => {
    const { recording, worker } = connect();
    const session = worker.client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    const frames: unknown[] = [];
    session.onServerFrame((envelope) => frames.push(envelope));
    const opened = recording.opened()[0];

    session.close();

    // A frame can be in flight when a session closes. Silence, not a throw:
    // this runs in a `message` listener.
    expect(() => {
      opened?.emitFrame({ kind: "update", hasBinaryPayload: false }, null);
      opened?.emitStatus("closed", { kind: "caller" });
    }).not.toThrow();
    expect(frames).toHaveLength(0);
  });

  it("drops a send and a close for a stream main no longer holds", () => {
    const { recording, host } = connect();

    // Never opened on this host - an older worker generation still draining.
    //
    // Asserted on what is OBSERVABLE, now that `handle` answers nothing. The
    // retired `toBe(false)` looked like the stronger pin and was the weaker
    // one: its failure mode was "returned true", which no caller read. What
    // production actually requires is that an unknown id neither throws - a
    // throw here is an unhandled error inside a `message` listener, with no
    // route back to anyone - nor mints a session.
    expect(() => {
      host.handle({
        kind: "stream/send",
        frame: {
          streamId: 99,
          envelope: { kind: "update", hasBinaryPayload: false },
          binaryPayload: null,
        },
      });
      host.handle({ kind: "stream/close", stream: { streamId: 99 } });
    }).not.toThrow();
    expect(recording.opened()).toHaveLength(0);
  });
});

describe("stream proxy — payload validation on receive", () => {
  it("accepts bytes that crossed a realm, and an explicit null", () => {
    // `instanceof Uint8Array` would REJECT the first of these under jsdom, where
    // the clone arrives from Node's realm while the module's binding is jsdom's.
    // The check reads an internal slot and the type's own tag instead.
    for (const payload of [Uint8Array.from([1, 2, 3]), null]) {
      const parsed = parseStreamProxyFrame({
        streamId: 1,
        envelope: { kind: "update", hasBinaryPayload: payload !== null },
        binaryPayload: payload,
      });
      expect(parsed.ok).toBe(true);
    }
  });

  it.each([
    ["DataView", new DataView(new ArrayBuffer(4))],
    ["Int16Array", Int16Array.from([1, 2])],
  ])("rejects a %s with a named reason", (_label, payload) => {
    // Both pass `ArrayBuffer.isView`; only the tag separates them. Handed to a
    // consumer expecting Yjs bytes, either produces a decode failure far from
    // this boundary.
    const parsed = parseStreamProxyFrame({
      streamId: 1,
      envelope: { kind: "update", hasBinaryPayload: true },
      binaryPayload: payload,
    });
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.reason).toContain("binaryPayload");
  });

  it("drops a bad payload on BOTH receive paths, naming the reason", () => {
    const { pair, rejected } = connect();
    // Entered through the pair's UNTYPED inlet - `post(message: unknown, …)` -
    // which is the same `unknown` a real `message` listener sees.
    //
    // Handing this to `host.handle(...)` or `worker.deliverFrame(...)` does not
    // compile, and that is the contract working rather than an obstacle: those
    // parameters are `StreamProxyFrame`, so a frame with a `DataView` payload
    // cannot be constructed as one. A negative test has to be BORN `unknown`;
    // casting it into shape would assert the very thing under test.
    const bad = {
      streamId: 1,
      envelope: { kind: "update", hasBinaryPayload: true },
      binaryPayload: new DataView(new ArrayBuffer(4)),
    };

    // main receive path: the worker sends
    pair.worker.post(
      { frame: "event", event: { kind: "stream/send", frame: bad } },
      [],
    );
    // worker receive path: main delivers
    pair.main.post(
      { frame: "event", event: { kind: "stream/frame", frame: bad } },
      [],
    );

    expect(rejected).toHaveLength(2);
    expect(rejected[0]).toContain("stream/send rejected");
    expect(rejected[1]).toContain("stream/frame rejected");
  });
});

describe("stream proxy — disposal", () => {
  it("closes every real session, once each, and ignores later traffic", () => {
    const { recording, worker, host, toWorker } = connect();
    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-1" });
    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-2" });
    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-3" });
    expect(host.openCount()).toBe(3);

    host.dispose();
    host.dispose();

    // N opened, N closed, ONCE each: a total alone cannot tell three sessions
    // closed once from one session closed three times.
    expect(recording.closedCount()).toBe(3);
    for (const session of recording.opened()) {
      expect(session.closeCount()).toBe(1);
    }
    expect(host.openCount()).toBe(0);
    // Each session was TOLD, not merely closed. On the detach-keep-replica
    // path the worker survives its transport, and a stream that just goes
    // quiet is indistinguishable from a slow host.
    const closes = toWorker.filter(
      (event) =>
        event.kind === "stream/status" && event.status.status === "closed",
    );
    expect(closes).toHaveLength(3);
    // A frame arriving after disposal hits the same drop rule. With `handle`
    // answering nothing, the observable claim is stronger than the retired
    // `toBe(false)`: a post-disposal frame must reach neither a session nor
    // the worker, so NOTHING new may appear on the outbound queue.
    const settled = toWorker.length;
    expect(() =>
      host.handle({
        kind: "stream/send",
        frame: {
          streamId: 1,
          envelope: { kind: "update", hasBinaryPayload: false },
          binaryPayload: null,
        },
      }),
    ).not.toThrow();
    expect(toWorker).toHaveLength(settled);
  });

  it("closes the worker's own sessions and tells main about each", () => {
    const { recording, worker } = connect();
    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-1" });
    worker.client.subscribe("epic.status.subscribe", { epicId: "epic-2" });

    worker.disposeAll();

    expect(recording.closedCount()).toBe(2);
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

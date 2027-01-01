/**
 * The index export reader: one frozen plan from the serving computer, current
 * bodies by planned id, and an answer only when the plan ran to its end
 * under the authority it opened with. Run against a fake stream client that
 * sends the plan under the contract's credit window and checks every frame
 * against the protocol's schemas.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { EpicIndexExportSelectionOpenRequestV10 } from "@traycer/protocol/host/epic/index-export";
import {
  createFakeIndexExportStreamClient,
  endFrame,
  entryFrame,
  EXPORT_METHOD,
  PLAN_EPOCH,
  skippedFrame,
  unavailablePlanFrame,
  type FakeBodyRead,
  type FakeIndexExportStreamClient,
  type FakePlan,
  type PlanFrame,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import { readArtifactExportWithRetry } from "@/lib/artifacts/fresh-artifact-export";
import {
  readArtifactExportBodies,
  readIndexedArtifactExport,
} from "@/lib/artifacts/index-artifact-export";

const EPIC_ID = "epic-export-reader";
const INTERRUPTED = "The export was interrupted.";

const SELECTION: EpicIndexExportSelectionOpenRequestV10 = {
  epicId: EPIC_ID,
  selection: {
    kind: "selection",
    selection: { positions: [], include: ["a-1", "a-2"], exclude: [] },
    includeNested: false,
  },
};
const TASK: EpicIndexExportSelectionOpenRequestV10 = {
  epicId: EPIC_ID,
  selection: { kind: "task" },
};

let client: FakeIndexExportStreamClient;
let abort: AbortController;

afterEach(() => {
  abort.abort();
  vi.useRealTimers();
});

function entry(id: string, parentId: string | null): PlanFrame {
  return entryFrame({
    id,
    parentId,
    title: `Title ${id}`,
    authorityEpoch: PLAN_EPOCH,
  });
}

function end(entries: number, skipped: number): PlanFrame {
  return endFrame({ entries, skipped, authorityEpoch: PLAN_EPOCH });
}

function read(request: EpicIndexExportSelectionOpenRequestV10) {
  return readIndexedArtifactExport({
    client: client.stream,
    request,
    authorityEpoch: PLAN_EPOCH,
    signal: abort.signal,
  });
}

function bodyOf(id: string): string {
  return `Body of ${id}`;
}

function bodyRequest(artifactId: string) {
  return {
    epicId: EPIC_ID,
    artifactId,
    authorityEpoch: PLAN_EPOCH,
    identityGuard: null,
  };
}

function start(frames: ReadonlyArray<PlanFrame>): void {
  client = createFakeIndexExportStreamClient();
  abort = new AbortController();
  client.servePlan(frames);
  client.serveBodies((body) => body.emitDoc(bodyOf(body.artifactId)));
}

describe("readIndexedArtifactExport", () => {
  describe.each([
    { minor: 0, windowSize: 2 },
    { minor: 1, windowSize: 2 },
    { minor: 2, windowSize: 256 },
  ])("credit window on @1.$minor", ({ minor, windowSize }) => {
    function emitEntries(plan: FakePlan, count: number): void {
      for (let index = 0; index < count; index += 1) {
        plan.emit(
          entryFrame({
            id: `entry-${index}`,
            title: `Entry ${index}`,
            parentId: null,
            authorityEpoch: PLAN_EPOCH,
            hasSavedText: false,
          }),
        );
      }
    }

    it("accepts the full window before returning credit", async () => {
      start([]);
      client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor });
      const reading = read(TASK);
      const plan = await client.firstPlan;
      emitEntries(plan, windowSize);
      expect(plan.grants).toEqual([]);
      plan.emit(end(windowSize, 0));
      expect(await reading).toMatchObject({ planned: windowSize });
    });

    it("refuses one entry beyond the window before returning credit", async () => {
      start([]);
      client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor });
      const refused = expect(read(TASK)).rejects.toThrow(INTERRUPTED);
      const plan = await client.firstPlan;
      emitEntries(plan, windowSize + 1);
      await refused;
      expect(plan.closed).toBe(true);
      expect(plan.grants).toEqual([]);
      expect(client.bodies).toHaveLength(0);
    });
  });

  it("completes a 1.2 plan from a computer still using two credits", async () => {
    start([]);
    client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor: 2 });
    client.useLegacyPlanCredits();

    const reading = read(TASK);
    const plan = await client.firstPlan;
    const entries = ["a-1", "a-2", "a-3", "a-4", "a-5"].map((id) =>
      entry(id, null),
    );
    plan.play([...entries, end(entries.length, 0)]);
    expect(plan.emitted).toEqual(entries.slice(0, 2));
    expect(plan.grants).toEqual([]);

    expect(await reading).toMatchObject({ planned: 5, read: 5, skipped: 0 });
    expect(plan.grants).toEqual([1, 1, 1]);
    expect(plan.emitted).toEqual([...entries, end(entries.length, 0)]);
  });

  it("reads every entry with the planned id and task epoch and counts what it wrote", async () => {
    start([
      entry("a-1", null),
      entry("a-2", "a-1"),
      entry("a-3", null),
      end(3, 0),
    ]);
    client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor: 1 });

    const result = await read(SELECTION);

    expect([result.planned, result.read, result.skipped]).toEqual([3, 3, 0]);
    expect(
      result.artifacts.map((artifact) => [
        artifact.id,
        artifact.title,
        artifact.parentId,
        artifact.markdown,
      ]),
    ).toEqual([
      ["a-1", "Title a-1", null, bodyOf("a-1")],
      ["a-2", "Title a-2", "a-1", bodyOf("a-2")],
      ["a-3", "Title a-3", null, bodyOf("a-3")],
    ]);
    expect(client.plans).toHaveLength(1);
    expect(client.plans[0].request).toEqual(SELECTION);
    expect(client.bodies.map((body) => body.request)).toEqual([
      bodyRequest("a-1"),
      bodyRequest("a-2"),
      bodyRequest("a-3"),
    ]);
    expect(client.bodies.map((body) => body.version.minor)).toEqual([
      ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
      ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
      ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
    ]);
    // With @1.1, accepting the first row releases the third row and end.
    // End closes the plan before the reader starts opening bodies.
    expect(client.plans[0].grants).toEqual([1]);
    expect(client.plans[0].closed).toBe(true);
  });

  it("still reads document bodies from a peer on @1.0", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor: 0 });

    const result = await read(SELECTION);

    expect(result).toMatchObject({
      planned: 1,
      read: 1,
      skipped: 0,
      artifacts: [{ markdown: bodyOf("a-1") }],
    });
    expect(client.bodies.map(({ artifactId }) => artifactId)).toEqual(["a-1"]);
  });

  it("reads past a keepalive pong that arrives before the body", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) => {
      body.emitPong();
      body.emitDoc(bodyOf(body.artifactId));
    });

    const result = await read(SELECTION);

    expect(result.artifacts.map((artifact) => artifact.markdown)).toEqual([
      bodyOf("a-1"),
    ]);
    expect([result.planned, result.read, result.skipped]).toEqual([1, 1, 0]);
  });

  it("reads a whole task through the same plan, with no other stream", async () => {
    start([entry("a-1", null), entry("a-2", null), end(2, 0)]);

    const result = await read(TASK);

    expect(result.artifacts.map((artifact) => artifact.id)).toEqual([
      "a-1",
      "a-2",
    ]);
    expect(client.plans[0].request).toEqual(TASK);
    expect(client.opened).toEqual([
      "epic.index.exportSelection",
      "artifact.subscribe",
      "artifact.subscribe",
    ]);
  });

  it("reopens a moved body as a new stream with the same ordinary request", async () => {
    start([entry("a-1", null), entry("a-2", null), end(2, 0)]);
    client.serveBodies((body) => {
      if (body.artifactId === "a-1" && body.attempt === 0) {
        body.emitUnavailable("bodyMoved", true);
        return;
      }
      body.emitDoc(bodyOf(body.artifactId));
    });

    const result = await read(SELECTION);

    expect(result.artifacts.map((artifact) => artifact.markdown)).toEqual([
      bodyOf("a-1"),
      bodyOf("a-2"),
    ]);
    expect(client.bodies.map((body) => [body.request, body.closed])).toEqual([
      [bodyRequest("a-1"), true],
      [bodyRequest("a-2"), true],
      [bodyRequest("a-1"), true],
    ]);
    expect(client.plans).toHaveLength(1);
    expect(result.skipped).toBe(0);
  });

  it("skips a moved body if a reopen could only read the old room", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) => {
      client.setSchemaVersion("artifact.subscribe", { major: 1, minor: 1 });
      body.emitUnavailable("bodyMoved", true);
    });

    const result = await read(SELECTION);

    expect(client.bodies).toHaveLength(1);
    expect(result.artifacts.map((artifact) => artifact.markdown)).toEqual([
      null,
    ]);
    expect([result.planned, result.read, result.skipped]).toEqual([1, 0, 1]);
  });

  it("gives a body that moves twice up as skipped rather than opening a third stream", async () => {
    start([entry("a-1", null), entry("a-2", null), end(2, 0)]);
    client.serveBodies((body) => {
      if (body.artifactId === "a-1") {
        body.emitUnavailable("bodyMoved", true);
        return;
      }
      body.emitDoc(bodyOf(body.artifactId));
    });

    const result = await read(SELECTION);

    expect(
      client.bodies.filter((body) => body.artifactId === "a-1"),
    ).toHaveLength(2);
    expect(
      result.artifacts.map((artifact) => [artifact.id, artifact.markdown]),
    ).toEqual([
      ["a-1", null],
      ["a-2", bodyOf("a-2")],
    ]);
    expect([result.planned, result.read, result.skipped]).toEqual([2, 1, 1]);
  });

  it("counts a plan skip and a missing body as skipped, and keeps the missing body as an unread row", async () => {
    start([
      entry("a-1", null),
      skippedFrame({
        id: "a-9",
        reason: "notMarkdown",
        title: "A canvas",
        authorityEpoch: PLAN_EPOCH,
      }),
      entry("a-2", null),
      end(2, 1),
    ]);
    client.setSchemaVersion(EXPORT_METHOD, { major: 1, minor: 1 });
    client.serveBodies((body) => {
      if (body.artifactId === "a-2") {
        body.emitUnavailable("artifactNotFound", true);
        return;
      }
      body.emitDoc(bodyOf(body.artifactId));
    });

    const result = await read(SELECTION);

    expect(
      result.artifacts.map((artifact) => [artifact.id, artifact.markdown]),
    ).toEqual([
      ["a-1", bodyOf("a-1")],
      ["a-2", null],
    ]);
    expect([result.planned, result.read, result.skipped]).toEqual([2, 1, 2]);
    // One credit, for the first entry, releases the last entry and the end;
    // the plan is closed by then, so the skipped frame's credit is never sent.
    expect(client.plans[0].grants).toEqual([1]);
  });

  it("treats a body closed by its caller as skipped", async () => {
    start([entry("a-1", null), entry("a-2", null), end(2, 0)]);
    client.serveBodies((body) => {
      if (body.artifactId === "a-1") {
        body.closeWith({ kind: "caller" });
        return;
      }
      body.emitDoc(bodyOf(body.artifactId));
    });

    const result = await read(SELECTION);

    expect(
      result.artifacts.map((artifact) => [artifact.id, artifact.markdown]),
    ).toEqual([
      ["a-1", null],
      ["a-2", bodyOf("a-2")],
    ]);
    expect([result.read, result.skipped]).toEqual([1, 1]);
  });

  it("refuses a plan the computer cannot make, and reads no body", async () => {
    start([unavailablePlanFrame()]);

    await expect(read(SELECTION)).rejects.toThrow(
      "The export was interrupted.",
    );

    expect(client.bodies).toHaveLength(0);
    expect(client.plans[0].closed).toBe(true);
  });

  it("is interrupted when a refusal follows entries", async () => {
    start([entry("a-1", null), unavailablePlanFrame()]);

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);

    expect(client.plans[0].closed).toBe(true);
  });

  it("is interrupted when the plan names another authority epoch", async () => {
    start([
      entry("a-1", null),
      entryFrame({
        id: "a-2",
        parentId: null,
        title: "Title a-2",
        authorityEpoch: "epoch-2",
      }),
      end(2, 0),
    ]);

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);

    expect(client.plans[0].closed).toBe(true);
  });

  it("skips a body addressed to a different artifact", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) =>
      body.emitDocFor("a-2", PLAN_EPOCH, "Body of a-2"),
    );

    const result = await read(SELECTION);

    expect(result.artifacts.map((artifact) => artifact.markdown)).toEqual([
      null,
    ]);
    expect([result.planned, result.read, result.skipped]).toEqual([1, 0, 1]);
  });

  it("is interrupted when a body frame names a different authority epoch", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) =>
      body.emitDocFor("a-1", "epoch-2", bodyOf("a-1")),
    );

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);
  });

  it("is interrupted when an ordinary body open is refused for stale authority", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) =>
      body.emitUnavailable("staleAuthorityEpoch", true),
    );

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);

    expect(client.plans[0].closed).toBe(true);
    expect(client.bodies.every((body) => body.closed)).toBe(true);
  });

  it("is interrupted when access to a body ends, and does not call it a skip", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies((body) =>
      body.closeWith({
        kind: "fatalError",
        details: {
          code: "FORBIDDEN",
          reason: "The task was unshared.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        signInVerdict: null,
      }),
    );

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);
  });

  it("is interrupted when the plan stream drops after it was sent, and does not declare the plan again", async () => {
    start([entry("a-1", null)]);
    client.serveBodies(() => undefined);
    const pending = read(SELECTION);
    const plan = client.plans[0];
    expect(plan.closed).toBe(false);

    plan.setStatus("reconnecting");

    await expect(pending).rejects.toThrow(INTERRUPTED);
    expect(client.plans).toHaveLength(1);
    expect(plan.closed).toBe(true);
    expect(client.bodies).toHaveLength(0);
  });

  it("is interrupted when the caller aborts while a body is being read", async () => {
    start([entry("a-1", null), end(1, 0)]);
    client.serveBodies(() => undefined);
    const pending = read(SELECTION);
    await expect.poll(() => client.bodies.length).toBe(1);

    abort.abort();

    await expect(pending).rejects.toThrow(INTERRUPTED);
    expect(client.plans[0].closed).toBe(true);
    expect(client.bodies[0].closed).toBe(true);
  });

  it("is interrupted when the end disagrees with the entries it followed", async () => {
    start([entry("a-1", null), end(2, 0)]);

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);
  });

  it("is interrupted when an entry names a parent the plan has not sent", async () => {
    start([entry("a-2", "a-1"), end(1, 0)]);

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);
    expect(client.bodies).toHaveLength(0);
  });

  it("is interrupted when the plan names one artifact twice", async () => {
    start([entry("a-1", null), entry("a-1", null), end(2, 0)]);

    await expect(read(SELECTION)).rejects.toThrow(INTERRUPTED);
  });
});

describe("export plan readiness", () => {
  function readWithRetry() {
    return readArtifactExportWithRetry(
      abort.signal,
      (signal, rememberProgress, notePlanProgress) =>
        readIndexedArtifactExport({
          client: client.stream,
          request: TASK,
          authorityEpoch: PLAN_EPOCH,
          signal,
          rememberProgress,
          notePlanProgress,
        }),
    );
  }

  it("opens the first plan immediately and backs off before opening a fresh one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([unavailablePlanFrame()]);
    const reading = readWithRetry().then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(client.plans).toHaveLength(1);

    const pauses = [200, 400, 800, 1_600, 2_000, 2_000];
    for (const [attempt, pause] of pauses.entries()) {
      await vi.advanceTimersByTimeAsync(pause - 1);
      expect(client.plans).toHaveLength(attempt + 1);
      if (attempt === pauses.length - 1) {
        client.servePlan([entry("a-1", null), end(1, 0)]);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(client.plans).toHaveLength(attempt + 2);
    }
    expect(await reading).toMatchObject({
      result: { planned: 1, read: 1, skipped: 0 },
    });
  });

  it("restarts plan backoff after a connection interruption", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([unavailablePlanFrame()]);
    const reading = readWithRetry();
    await vi.advanceTimersByTimeAsync(200);
    expect(client.plans).toHaveLength(2);

    client.servePlan([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(client.plans).toHaveLength(3);
    client.plans[2].setStatus("reconnecting");
    client.servePlan([unavailablePlanFrame()]);
    await vi.advanceTimersByTimeAsync(200);
    expect(client.plans).toHaveLength(4);

    client.servePlan([entry("a-1", null), end(1, 0)]);
    await vi.advanceTimersByTimeAsync(199);
    expect(client.plans).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(await reading).toMatchObject({ planned: 1, read: 1, skipped: 0 });
  });

  it("stops retrying unavailable plans at the original idle deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([unavailablePlanFrame()]);
    const timedOut = expect(readWithRetry()).rejects.toMatchObject({
      name: "TimeoutError",
    });

    await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS - 1);
    expect(client.plans).toHaveLength(18);
    await vi.advanceTimersByTimeAsync(1);
    await timedOut;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(client.plans).toHaveLength(18);
    expect(client.plans.every(({ closed }) => closed)).toBe(true);
  });

  it("times out one idle interval after the last plan row", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([]);
    const timedOut = expect(readWithRetry()).rejects.toMatchObject({
      name: "TimeoutError",
    });
    const timeout = UNARY_RESPONSE_TIMEOUT_MS;

    await vi.advanceTimersByTimeAsync(timeout / 2);
    const [plan] = client.plans;
    plan.play([entry("a-1", null)]);
    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(plan.closed).toBe(false);
    expect(client.bodies).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(plan.closed).toBe(true);
  });

  it("does not renew the deadline when a fresh plan reaches the same count", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([]);
    const timedOut = expect(readWithRetry()).rejects.toMatchObject({
      name: "TimeoutError",
    });
    const timeout = UNARY_RESPONSE_TIMEOUT_MS;
    const pause = 200;

    await vi.advanceTimersByTimeAsync(timeout / 2);
    client.plans[0].play([entry("a-1", null)]);
    await vi.advanceTimersByTimeAsync(timeout / 2);
    client.plans[0].setStatus("reconnecting");
    await vi.advanceTimersByTimeAsync(pause);
    expect(client.plans).toHaveLength(2);
    const second = client.plans[1];
    second.play([entry("a-1", null)]);
    await vi.advanceTimersByTimeAsync(timeout / 2 - pause - 1);
    expect(second.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(second.closed).toBe(true);
    expect(client.bodies).toHaveLength(0);
  });
});

describe("archive idle timeout", () => {
  it.each([
    {
      title: "finishes a long export while documents keep completing",
      stalled: false,
    },
    { title: "returns a partial archive after progress stops", stalled: true },
  ])("$title", async ({ stalled }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    start([
      entry("a-1", null),
      entry("a-2", null),
      entry("a-3", null),
      end(3, 0),
    ]);
    client.serveBodies(() => undefined);

    const reading = readArtifactExportWithRetry(
      abort.signal,
      (signal, rememberProgress, notePlanProgress) =>
        readIndexedArtifactExport({
          client: client.stream,
          request: SELECTION,
          authorityEpoch: PLAN_EPOCH,
          signal,
          rememberProgress,
          notePlanProgress,
        }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(client.bodies).toHaveLength(2);
    const [first, second] = client.bodies;
    const interval = UNARY_RESPONSE_TIMEOUT_MS - 1;

    await vi.advanceTimersByTimeAsync(interval);
    first.emitDoc(bodyOf(first.artifactId));
    await vi.advanceTimersByTimeAsync(0);
    expect(first.closed).toBe(true);
    expect(client.bodies).toHaveLength(3);
    const third = client.bodies[2];
    await vi.advanceTimersByTimeAsync(interval);
    expect(second.closed).toBe(false);
    second.emitDoc(bodyOf(second.artifactId));
    await vi.advanceTimersByTimeAsync(interval);
    expect(second.closed).toBe(true);
    expect(third.closed).toBe(false);

    if (stalled) await vi.advanceTimersByTimeAsync(1);
    else third.emitDoc(bodyOf(third.artifactId));

    const result = await reading;
    expect([result.planned, result.read, result.skipped]).toEqual(
      stalled ? [3, 2, 1] : [3, 3, 0],
    );
    expect(result.artifacts.map(({ markdown }) => markdown)).toEqual([
      bodyOf(first.artifactId),
      bodyOf(second.artifactId),
      stalled ? null : bodyOf(third.artifactId),
    ]);
    expect(third.closed).toBe(true);
  });
});

describe("readArtifactExportBodies", () => {
  it.each([
    {
      title: "80 bodies wait for the connection for 3 s",
      waiting: "unavailable",
      bodies: 80,
      readyAfterMs: 3_000,
      readMs: 500,
      stuck: 0,
      maxOpenings: 240,
    },
    {
      title: "40 slow bodies wait for the connection for 3 s",
      waiting: "unavailable",
      bodies: 40,
      readyAfterMs: 3_000,
      readMs: 1_000,
      stuck: 0,
      maxOpenings: 120,
    },
    {
      title: "three of five bodies become ready while two stay unavailable",
      waiting: "unavailable",
      bodies: 5,
      readyAfterMs: 500,
      readMs: 0,
      stuck: 2,
      maxOpenings: 8,
    },
    {
      title: "all five initially unavailable bodies recover",
      waiting: "unavailable",
      bodies: 5,
      readyAfterMs: 500,
      readMs: 0,
      stuck: 0,
      maxOpenings: 8,
    },
    {
      title: "20 bodies recover one at a time",
      waiting: "unavailable",
      bodies: 20,
      readyAfterMs: null,
      readMs: 0,
      stuck: 0,
      maxOpenings: 62,
    },
    {
      title: "three of five bodies become ready while two seeds stay syncing",
      waiting: "syncing",
      bodies: 5,
      readyAfterMs: 500,
      readMs: 0,
      stuck: 2,
      maxOpenings: 8,
    },
    {
      title: "all five initially syncing bodies recover",
      waiting: "syncing",
      bodies: 5,
      readyAfterMs: 500,
      readMs: 0,
      stuck: 0,
      maxOpenings: 8,
    },
    {
      title: "four of six bodies can export while two have undelivered edits",
      waiting: "edits",
      bodies: 6,
      readyAfterMs: 500,
      readMs: 0,
      stuck: 2,
      maxOpenings: 4,
    },
  ])("$title", async (scenario) => {
    const { waiting, bodies, readyAfterMs, readMs, stuck, maxOpenings } =
      scenario;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    client = createFakeIndexExportStreamClient();
    abort = new AbortController();
    const sources = Array.from({ length: bodies }, (_, index) => ({
      id: `a-${index}`,
      title: `Title ${index}`,
      parentId: null,
    }));
    const unreadable = new Set(sources.slice(0, stuck).map(({ id }) => id));
    const answer = (body: FakeBodyRead, alreadySeeded: boolean) => {
      const send = () => {
        if (body.closed) return;
        if (alreadySeeded) body.emitSync("synced");
        else body.emitDoc(bodyOf(body.artifactId));
      };
      if (readMs === 0) send();
      else setTimeout(send, readMs);
    };

    let available = waiting === "edits";
    const delivery = Promise.withResolvers<void>();
    client.serveBodies((body) => {
      if (available && !unreadable.has(body.artifactId)) {
        answer(body, false);
      } else if (waiting === "syncing") {
        body.emitDoc(
          unreadable.has(body.artifactId)
            ? "Unsynced seed"
            : bodyOf(body.artifactId),
        );
        body.emitSync("syncing");
      } else {
        body.emitUnavailable("bodyUnavailable", false);
      }
    });
    if (readyAfterMs !== null) {
      setTimeout(() => {
        available = true;
        for (const body of client.bodies) {
          if (!body.closed && !unreadable.has(body.artifactId)) {
            answer(body, waiting === "syncing");
          }
        }
      }, readyAfterMs);
    }

    const reading = readArtifactExportWithRetry(
      abort.signal,
      (signal, rememberProgress) =>
        readArtifactExportBodies({
          client: client.stream,
          epicId: EPIC_ID,
          authorityEpoch: PLAN_EPOCH,
          sources,
          planSkips: 0,
          beforeBody:
            waiting === "edits"
              ? (id, signal) =>
                  unreadable.has(id)
                    ? untilAborted(delivery.promise, signal)
                    : undefined
              : undefined,
          rememberProgress,
          signal,
        }),
    );
    await vi.advanceTimersByTimeAsync(0);
    if (readyAfterMs === null) {
      for (let recovered = 0; recovered < bodies; recovered++) {
        const waiting = client.bodies.find((body) => !body.closed);
        if (waiting === undefined) throw new Error("Expected a parked body");
        answer(waiting, false);
        await vi.advanceTimersByTimeAsync(0);
      }
    }

    // Overflow reads can finish on the backoff after the first parked reads
    // recover. Let the idle deadline elapse after those completions too.
    await vi.advanceTimersByTimeAsync(2 * UNARY_RESPONSE_TIMEOUT_MS);
    const result = await reading;
    expect([result.planned, result.read, result.skipped]).toEqual([
      bodies,
      bodies - stuck,
      stuck,
    ]);
    expect(result.artifacts.map(({ markdown }) => markdown)).toEqual(
      sources.map(({ id }) => (unreadable.has(id) ? null : bodyOf(id))),
    );
    expect(client.bodies.length).toBeLessThanOrEqual(maxOpenings);
    expect(client.bodies.every((body) => body.closed)).toBe(true);
  });
});

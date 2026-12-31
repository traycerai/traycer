import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  StatusChangeHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import {
  createEnvironmentArmLanes,
  type EnvironmentArmLaneSpec,
} from "../environment-arm-lanes";
import type { EnvironmentArmFrame } from "../environment-arm-stream";

type State = readonly string[];
type Frame = { readonly value: string };

/** A fake session that records reconnect requests and can close with any reason. */
class ArmSession extends FakeStreamSession {
  reconnects = 0;
  private closeHandler: StatusChangeHandler | null = null;

  override requestReconnect(): void {
    this.reconnects += 1;
  }

  override onStatusChange(handler: StatusChangeHandler): void {
    this.closeHandler = handler;
    super.onStatusChange(handler);
  }

  closeWith(reason: StreamCloseReason): void {
    this.closeHandler?.("closed", reason, null, null);
  }

  /** Closes as a real logical stream does: the caller's close is reported at once. */
  override close(): void {
    if (this.closed) return;
    super.close();
    this.closeHandler?.("closed", { kind: "caller" }, null, null);
  }
}

const fatal = (code: string): StreamCloseReason => ({
  kind: "fatalError",
  signInVerdict: null,
  details: {
    code,
    reason: code,
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
});

/** A session whose fatal close is already terminal when the listener attaches. */
class ClosedOnAttachSession extends ArmSession {
  override onStatusChange(handler: StatusChangeHandler): void {
    super.onStatusChange(handler);
    this.closeWith(fatal("FORBIDDEN"));
  }
}

const frameEnvelope = (
  generation: number,
  value: string,
): StreamFrameEnvelope => ({
  kind: "frame",
  hasBinaryPayload: false,
  generation,
  value,
});

describe("createEnvironmentArmLanes", () => {
  const sessions: ArmSession[] = [];
  const readStates: State[] = [];
  let lanes = createEnvironmentArmLanes<State, Frame>();

  function spec(key: string): EnvironmentArmLaneSpec<State, Frame> {
    const ended: State = ["ended"];
    return {
      key,
      poolHostId: "pool-host",
      client: new FakeStreamClient(true),
      initial: [],
      ended,
      reopenedFromEnd: ended,
      open: (_client, readState) => {
        readStates.push(readState());
        const session = new ArmSession();
        sessions.push(session);
        session.emitStatus("open");
        return session;
      },
      parse: (envelope): EnvironmentArmFrame<Frame> | null => {
        if (envelope.kind === "pong") return { kind: "pong" };
        if (
          envelope.kind === "frame" &&
          typeof envelope.generation === "number" &&
          typeof envelope.value === "string"
        ) {
          return {
            kind: "frame",
            generation: envelope.generation,
            frame: { value: envelope.value },
          };
        }
        return null;
      },
      reduce: (state, frame) => [...state, frame.value],
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    lanes = createEnvironmentArmLanes<State, Frame>();
  });

  afterEach(() => {
    vi.useRealTimers();
    sessions.length = 0;
    readStates.length = 0;
    resetHostConnectionRegistryForTest();
  });

  it("opens one session for two holders of a key and closes it on the last release", () => {
    const releaseA = lanes.acquire(spec("k"));
    const releaseB = lanes.acquire(spec("k"));
    expect(sessions).toHaveLength(1);

    releaseA();
    expect(sessions[0]?.closed).toBe(false);
    releaseB();
    expect(sessions[0]?.closed).toBe(true);
    expect(lanes.read("k", [])).toEqual([]);
  });

  it("interrupts only the unanswered first read and continues receiving snapshots", () => {
    const release = lanes.acquire({
      ...spec("k"),
      interrupted: ["interrupted"],
      reduce: (_state, frame) => [frame.value],
    });
    const session = sessions[0];
    session.emitStatus("reconnecting");
    expect(lanes.read("k", [])).toEqual(["interrupted"]);
    session.emitStatus("open");
    session.emit(frameEnvelope(0, "received"), null);
    session.emitStatus("reconnecting");
    expect(lanes.read("k", [])).toEqual(["received"]);
    release();
  });
  it("applies frames in order and discards one built under an older generation", () => {
    lanes.acquire(spec("k"));
    const session = sessions[0];

    session.emit(frameEnvelope(2, "a"), null);
    session.emit(frameEnvelope(1, "stale"), null);
    session.emit(frameEnvelope(2, "b"), null);
    session.emit({ kind: "pong", hasBinaryPayload: false }, null);

    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("applies generation 0 again after the same session redials", () => {
    lanes.acquire(spec("k"));
    const session = sessions[0];
    session.emit(frameEnvelope(2, "a"), null);

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(frameEnvelope(0, "b"), null);

    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("keeps discarding an older generation after a held drop and a continued open", () => {
    lanes.acquire(spec("k"));
    const session = sessions[0];
    session.emit(frameEnvelope(2, "a"), null);

    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("open", "continued");
    session.emit(frameEnvelope(0, "stale"), null);
    session.emit(frameEnvelope(2, "b"), null);

    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("applies generation 0 again once the hold ends and the stream reopens", () => {
    lanes.acquire(spec("k"));
    const session = sessions[0];
    session.emit(frameEnvelope(2, "a"), null);

    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("reconnecting", null);
    session.emitContinuityStatus("open", null);
    session.emit(frameEnvelope(0, "b"), null);

    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("says when a stream is gone: on a redial, a close and a replacement, not while it is held", async () => {
    lanes.acquire({
      ...spec("k"),
      dropped: (state) => [...state, "dropped"],
    });
    sessions[0].emit(frameEnvelope(0, "a"), null);

    sessions[0].emitContinuityStatus("reconnecting", "held");
    sessions[0].emitContinuityStatus("open", "continued");
    expect(lanes.read("k", [])).toEqual(["a"]);

    sessions[0].emitStatus("reconnecting");
    sessions[0].emitStatus("open");
    expect(lanes.read("k", [])).toEqual(["a", "dropped"]);

    sessions[0].closeWith(fatal("UNAUTHORIZED"));
    expect(lanes.read("k", [])).toEqual(["a", "dropped", "dropped"]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sessions).toHaveLength(2);

    sessions[1].emit(frameEnvelope(0, "b"), null);
    const answered = lanes.read("k", []);
    lanes.reopen("k");
    expect(lanes.read("k", [])).toEqual([...answered, "dropped"]);
  });

  it("applies generation 0 again on a reopened session", async () => {
    lanes.acquire(spec("k"));
    sessions[0]?.emit(frameEnvelope(2, "a"), null);

    sessions[0]?.closeWith(fatal("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(600_000);
    sessions[1]?.emit(frameEnvelope(0, "b"), null);

    expect(sessions).toHaveLength(2);
    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("asks the session to reconnect on an unparseable frame and on a binary payload", () => {
    lanes.acquire(spec("k"));
    const session = sessions[0];

    session.emit({ kind: "unknown", hasBinaryPayload: false }, null);
    expect(session.reconnects).toBe(1);

    session.emit(
      { ...frameEnvelope(1, "x"), hasBinaryPayload: true },
      new Uint8Array([1]),
    );
    expect(session.reconnects).toBe(2);
    expect(lanes.read("k", [])).toEqual([]);
  });

  it.each(["FORBIDDEN", "TEAM_MEMBER_REMOVED"])(
    "ends the arm on a %s close and does not reopen",
    async (code) => {
      lanes.acquire(spec("k"));
      sessions[0]?.emit(frameEnvelope(1, "a"), null);

      sessions[0]?.closeWith(fatal(code));
      await vi.advanceTimersByTimeAsync(600_000);

      expect(lanes.read("k", [])).toEqual(["ended"]);
      expect(sessions).toHaveLength(1);
    },
  );

  it("reopens an arm the pool could not serve once the pool reports another version", async () => {
    const pool = installHostRow({ ...mockLocalHostEntry, version: "1.0.0" });
    lanes.acquire({ ...spec("k"), reopenedFromEnd: ["reopened"] });
    sessions[0]?.closeWith(fatal("INCOMPATIBLE"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(lanes.read("k", [])).toEqual(["ended"]);
    expect(sessions).toHaveLength(1);

    pool.report({ ...mockLocalHostEntry, version: "2.0.0" });

    expect(sessions).toHaveLength(2);
    expect(lanes.read("k", [])).toEqual(["reopened"]);
  });

  it("reopens an ended arm when asked", () => {
    lanes.acquire(spec("k"));
    sessions[0]?.closeWith(fatal("FORBIDDEN"));
    lanes.reopen("k");
    sessions[1]?.emit(frameEnvelope(0, "a"), null);

    expect(sessions).toHaveLength(2);
    expect(lanes.read("k", [])).toEqual(["ended", "a"]);
  });

  it("starts an ended arm over from what its spec says when asked to reopen it, before the fresh stream's first frame", () => {
    lanes.acquire({ ...spec("k"), reopenedFromEnd: ["reopened"] });
    sessions[0]?.closeWith(fatal("FORBIDDEN"));
    expect(lanes.read("k", [])).toEqual(["ended"]);

    lanes.reopen("k");

    expect(lanes.read("k", [])).toEqual(["reopened"]);
    expect(readStates).toEqual([[], ["reopened"]]);
    sessions[1]?.emit(frameEnvelope(0, "a"), null);
    expect(lanes.read("k", [])).toEqual(["reopened", "a"]);
  });

  it("keeps what a live arm holds when asked to reopen it, so a resumption continues from it", () => {
    lanes.acquire({ ...spec("k"), reopenedFromEnd: ["reopened"] });
    sessions[0]?.emit(frameEnvelope(1, "a"), null);

    lanes.reopen("k");

    expect(lanes.read("k", [])).toEqual(["a"]);
    expect(readStates).toEqual([[], ["a"]]);
    sessions[1]?.emit(frameEnvelope(0, "b"), null);
    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  it("keeps the replacement open when a reopen scheduled for the stream it replaced comes due", async () => {
    lanes.acquire(spec("k"));
    sessions[0]?.closeWith(fatal("UNAUTHORIZED"));
    lanes.reopen("k");
    await vi.advanceTimersByTimeAsync(600_000);

    expect(sessions).toHaveLength(2);
    expect(sessions[1]?.closed).toBe(false);
  });

  it("replaces a live arm's stream when asked, so a refusal the old stream still carried does not end it", () => {
    lanes.acquire(spec("k"));
    lanes.reopen("k");
    sessions[0]?.closeWith(fatal("FORBIDDEN"));
    sessions[1]?.emit(frameEnvelope(0, "a"), null);

    expect(sessions).toHaveLength(2);
    expect(lanes.read("k", [])).toEqual(["a"]);
  });

  it("reopens after a retryable fatal close, resuming from the applied state", async () => {
    lanes.acquire(spec("k"));
    sessions[0]?.emit(frameEnvelope(1, "a"), null);

    sessions[0]?.closeWith(fatal("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(600_000);

    expect(sessions).toHaveLength(2);
    expect(sessions[0]?.closed).toBe(true);
    expect(readStates).toEqual([[], ["a"]]);
    sessions[1]?.emit(frameEnvelope(1, "b"), null);
    expect(lanes.read("k", [])).toEqual(["a", "b"]);
  });

  describe("a stream that is opened again, and is not wanted by the time it is there", () => {
    /** An ended lane whose listener calls `then` as it opens again. */
    function reopenWith(
      then: (release: () => void) => void,
      open: EnvironmentArmLaneSpec<State, Frame>["open"],
    ): Mock<() => void> {
      const heard = vi.fn(() => {
        if (heard.mock.calls.length === 2) then(release);
      });
      lanes.subscribe("k", heard);
      const release = lanes.acquire({
        ...spec("k"),
        reopenedFromEnd: ["reopened"],
        dropped: (state) => [...state, "dropped"],
        open: (...args) =>
          sessions.length === 0 ? spec("k").open(...args) : open(...args),
      });
      sessions[0]?.closeWith(fatal("FORBIDDEN"));
      lanes.reopen("k");
      return heard;
    }

    it("is closed once its last holder has gone", () => {
      reopenWith((release) => release(), spec("k").open);

      expect(sessions.map((session) => session.closed)).toEqual([true, true]);
    });

    it("is closed once another has replaced it", () => {
      reopenWith(() => lanes.reopen("k"), spec("k").open);

      // The one opened last came back first.
      expect(sessions.map((session) => session.closed)).toEqual([
        true,
        false,
        true,
      ]);
      sessions[1]?.emit(frameEnvelope(0, "a"), null);
      expect(lanes.read("k", []).at(-1)).toBe("a");
    });

    it("says nothing where it could not be opened", async () => {
      const heard = reopenWith(
        (release) => release(),
        () => {
          throw new Error("no stream");
        },
      );
      const said = heard.mock.calls.length;
      await vi.advanceTimersByTimeAsync(600_000);

      // Ended, open again, and gone with its last holder.
      expect(said).toBe(3);
      expect(heard).toHaveBeenCalledTimes(3);
    });
  });

  it("lets a reader subscribe before the lane exists and hear its first frame", () => {
    const heard = vi.fn();
    const unsubscribe = lanes.subscribe("k", heard);

    lanes.acquire(spec("k"));
    expect(heard).not.toHaveBeenCalled();
    sessions[0]?.emit(frameEnvelope(1, "a"), null);
    expect(heard).toHaveBeenCalledTimes(1);

    unsubscribe();
    sessions[0]?.emit(frameEnvelope(1, "b"), null);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("shows an arm that ended while it opened to read() at the last notification", () => {
    const seen: State[] = [];
    lanes.subscribe("k", () => {
      seen.push(lanes.read("k", []));
    });

    lanes.acquire({
      ...spec("k"),
      open: () => {
        const session = new ClosedOnAttachSession();
        sessions.push(session);
        return session;
      },
    });

    expect(seen.at(-1)).toEqual(["ended"]);
  });
});

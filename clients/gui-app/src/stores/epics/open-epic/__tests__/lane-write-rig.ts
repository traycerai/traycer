/**
 * A real record port on a real index session reading a fake lane, with the
 * session's tasks and a clock the test moves.
 */
import type { RuntimeScheduler } from "@traycer-clients/shared/replica-runtime";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import type { ArtifactRecordPort } from "@/stores/epics/open-epic/artifact-record";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

interface Timer {
  readonly at: number;
  readonly run: () => void;
  cancelled: boolean;
}

export interface LaneRecords {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  readonly port: ArtifactRecordPort;
  readonly scheduler: RuntimeScheduler;
  /** Runs what the session scheduled. */
  settle(): void;
  /** Runs what the session scheduled, but the first task: the first pin read. */
  settleAllButFirst(): void;
  /**
   * The lane's subscription drops, the lane takes `entries` while it is down,
   * and it reopens with every answer given but the pins': levels read again
   * while each held pin has no answer, until {@link LaneRecords.answerPins}.
   */
  reopenHoldingPins(entries: readonly FakeIndexEntry[]): void;
  /** Answers the pins `reopenHoldingPins` held back. */
  answerPins(): void;
  /** Moves the clock, firing the timers due. */
  advance(ms: number): void;
  /** Holds the artifact's pin, as a tile does, and waits for its answer. */
  pin(artifactId: string): void;
  authority(): string;
  dispose(): void;
}

export function openLaneRecords(
  entries: readonly FakeIndexEntry[],
): LaneRecords {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-lane-writes",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  const settle = (): void => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift())
      task();
  };
  const port = createArtifactRecordPort({
    readsThroughLane: () => true,
    session: () => session,
    subscribe: () => () => undefined,
  });
  let now = 0;
  const timers: Timer[] = [];
  const scheduler: RuntimeScheduler = {
    schedule: (delayMs, run) => {
      const timer: Timer = { at: now + delayMs, run, cancelled: false };
      timers.push(timer);
      return {
        cancel: () => {
          timer.cancelled = true;
        },
      };
    },
    scheduleMicrotask: (run) => run(),
  };
  settle();
  return {
    lane,
    session,
    port,
    scheduler,
    settle,
    settleAllButFirst: () => {
      const first = tasks.shift();
      settle();
      if (first !== undefined) tasks.unshift(first);
    },
    reopenHoldingPins: (entries) => {
      lane.session.drop();
      settle();
      lane.upsert(entries);
      lane.mode = "queued";
      lane.session.connect();
      settle();
      for (const frame of lane.session.queued.splice(0)) {
        if (frame.kind === "pin") lane.session.queued.push(frame);
        else lane.answer(lane.session, frame);
      }
      settle();
    },
    answerPins: () => {
      lane.flush();
      lane.mode = "sync";
      settle();
    },
    advance: (ms) => {
      const end = now + ms;
      for (;;) {
        const dueTimers = timers
          .filter((timer) => !timer.cancelled && timer.at <= end)
          .sort((a, b) => a.at - b.at);
        if (dueTimers.length === 0) break;
        const due = dueTimers[0];
        now = due.at;
        due.cancelled = true;
        due.run();
      }
      now = end;
    },
    pin: (artifactId) => {
      port.hold(artifactId);
      settle();
    },
    authority: () => {
      const epoch = session.store.getState().authorityEpoch;
      if (epoch === null) throw new Error("the lane stated no authority");
      return epoch;
    },
    dispose: () => session.dispose(),
  };
}

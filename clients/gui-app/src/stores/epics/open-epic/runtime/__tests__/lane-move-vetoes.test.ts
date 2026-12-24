import { describe, expect, it } from "vitest";
import type { RuntimeScheduler } from "@traycer-clients/shared/replica-runtime";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { LaneChainLink } from "../epic-write-command";
import { createMoveVetoes, type MoveVeto } from "../lane-move-vetoes";

const EPOCH = "epoch-1";
const IDENTITY: LaneArtifactIdentity = { kind: "ticket", createdAt: 100 };
const OTHER: LaneArtifactIdentity = { kind: "ticket", createdAt: 101 };
const BOUND_MS = 30_000;

interface Clock {
  readonly scheduler: RuntimeScheduler;
  advance(ms: number): void;
}

/** A scheduler the test moves; the module reads no other clock. */
function clockOf(): Clock {
  let now = 0;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  return {
    scheduler: {
      schedule: (delayMs, run) => {
        const timer = { at: now + delayMs, run, cancelled: false };
        timers.push(timer);
        return {
          cancel: () => {
            timer.cancelled = true;
          },
        };
      },
      scheduleMicrotask: (run) => run(),
    },
    advance: (ms) => {
      const end = now + ms;
      for (const timer of timers
        .filter((due) => !due.cancelled && due.at <= end)
        .sort((a, b) => a.at - b.at)) {
        if (timer.cancelled) continue;
        timer.cancelled = true;
        now = timer.at;
        timer.run();
      }
      now = end;
    },
  };
}

function moveTo(
  parentId: string | null,
  shown: boolean,
  identity: LaneArtifactIdentity | null,
): MoveVeto {
  return {
    artifactId: "x",
    authorityEpoch: EPOCH,
    identity,
    parentId,
    observedThrough: 0,
    ownAtReply: false,
    shown,
  };
}

function linkOf(
  parentId: string | null,
  identity: LaneArtifactIdentity,
): LaneChainLink {
  return { artifactId: "x", identity, parentId };
}

describe("a committed move's veto", () => {
  it("is decided by issue order, as the queue lists it, whichever commits first", () => {
    const early = createMoveVetoes(clockOf().scheduler, null);
    early.follow(["a", "b"]);
    early.take("a", moveTo("p", false, IDENTITY));
    early.take("b", moveTo("r", true, IDENTITY));

    const late = createMoveVetoes(clockOf().scheduler, null);
    late.follow(["a", "b"]);
    late.take("b", moveTo("r", true, IDENTITY));
    late.take("a", moveTo("p", false, IDENTITY));

    for (const vetoes of [early, late]) {
      expect(vetoes.conflicts(EPOCH, linkOf("r", IDENTITY))).toBe(false);
      expect(vetoes.standing()).toEqual([moveTo("r", true, IDENTITY)]);
    }
  });

  it("is retired by a later-issued move on the same artifact, and by none of another", () => {
    const vetoes = createMoveVetoes(clockOf().scheduler, null);
    vetoes.follow(["a", "b", "c"]);
    vetoes.take("a", moveTo("p", false, IDENTITY));
    vetoes.take("b", moveTo("q", false, OTHER));
    expect(vetoes.standing()).toHaveLength(2);

    vetoes.take("c", moveTo("r", false, IDENTITY));

    expect(vetoes.standing()).toEqual([
      moveTo("q", false, OTHER),
      moveTo("r", false, IDENTITY),
    ]);
  });

  it("does not revive when a later-issued move was taken first and has since ended", () => {
    const clock = clockOf();
    const vetoes = createMoveVetoes(clock.scheduler, null);
    vetoes.follow(["a", "b"]);
    vetoes.take("b", moveTo("r", true, IDENTITY));
    clock.advance(20_000);
    vetoes.take("a", moveTo("p", false, IDENTITY));
    expect(vetoes.standing()).toEqual([moveTo("r", true, IDENTITY)]);

    clock.advance(BOUND_MS - 20_000 + 1);

    expect(vetoes.standing()).toEqual([]);
    expect(vetoes.conflicts(EPOCH, linkOf("r", IDENTITY))).toBe(false);
  });

  it("ends 30 s after it was taken", () => {
    const clock = clockOf();
    const vetoes = createMoveVetoes(clock.scheduler, null);
    vetoes.follow(["a"]);
    vetoes.take("a", moveTo("p", false, IDENTITY));

    clock.advance(BOUND_MS - 1);
    expect(vetoes.conflicts(EPOCH, linkOf("q", IDENTITY))).toBe(true);
    clock.advance(1);
    expect(vetoes.conflicts(EPOCH, linkOf("q", IDENTITY))).toBe(false);
  });

  describe("telling the owner a veto ended", () => {
    it("does so once, as a veto ends at its bound, and not as a later move retires it or as one taken behind a later one is put aside", () => {
      const clock = clockOf();
      let ended = 0;
      const vetoes = createMoveVetoes(clock.scheduler, () => {
        ended += 1;
      });
      vetoes.follow(["a", "b", "c"]);
      vetoes.take("b", moveTo("r", false, IDENTITY));
      vetoes.take("a", moveTo("p", false, IDENTITY));
      vetoes.take("c", moveTo("q", false, IDENTITY));
      expect(vetoes.standing()).toEqual([moveTo("q", false, IDENTITY)]);
      expect(ended).toBe(0);

      clock.advance(BOUND_MS - 1);
      expect(ended).toBe(0);
      clock.advance(1);

      expect(ended).toBe(1);
      clock.advance(BOUND_MS);
      expect(ended).toBe(1);
    });

    it("does so for each veto that ends at its own bound", () => {
      const clock = clockOf();
      let ended = 0;
      const vetoes = createMoveVetoes(clock.scheduler, () => {
        ended += 1;
      });
      vetoes.follow(["a", "b"]);
      vetoes.take("a", moveTo("p", false, IDENTITY));
      clock.advance(10_000);
      vetoes.take("b", moveTo("q", false, OTHER));

      clock.advance(BOUND_MS - 10_000);
      expect(ended).toBe(1);
      clock.advance(10_000);
      expect(ended).toBe(2);
    });
  });

  describe("reclaiming", () => {
    it("forgets a dismissed move's entry in its own timer, with no list published", () => {
      const clock = clockOf();
      const vetoes = createMoveVetoes(clock.scheduler, null);
      vetoes.follow(["a"]);
      vetoes.take("a", moveTo("p", false, IDENTITY));
      vetoes.follow([]);
      expect(vetoes.has("a")).toBe(true);

      clock.advance(BOUND_MS);

      expect(vetoes.has("a")).toBe(false);
    });

    it("keeps an ended entry while its command is listed, so it is not taken again, and forgets it once it is not", () => {
      const clock = clockOf();
      const vetoes = createMoveVetoes(clock.scheduler, null);
      vetoes.follow(["a"]);
      vetoes.take("a", moveTo("p", false, IDENTITY));
      clock.advance(BOUND_MS);
      expect(vetoes.has("a")).toBe(true);

      vetoes.follow(["a", "b"]);
      vetoes.take("a", moveTo("p", false, IDENTITY));
      expect(vetoes.conflicts(EPOCH, linkOf("q", IDENTITY))).toBe(false);
      expect(vetoes.standing()).toEqual([]);

      vetoes.follow(["b"]);
      expect(vetoes.has("a")).toBe(false);
    });
  });
});

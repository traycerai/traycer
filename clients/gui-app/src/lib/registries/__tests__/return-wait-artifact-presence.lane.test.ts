/**
 * `lanePresence`: what a pin-only lane of the wait's own says, in the cases
 * the wait never reaches: an answer dropped with the subscription or the
 * authority that gave it, a pin the lane refused, and a presence that closes.
 */
import { describe, expect, it, vi } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { indexLaneOn } from "@/lib/registries/artifact-index-seam";
import { lanePresence } from "@/lib/registries/return-wait-stream-artifact-presence";

const EPIC_ID = "epic-lane-presence";

function presenceOn(lane: FakeEpicIndexLane) {
  const onChange = vi.fn<() => void>();
  const presence = lanePresence(
    EPIC_ID,
    indexLaneOn(lane),
    onChange,
    undefined,
  );
  return { presence, onChange };
}

function newLane(): FakeEpicIndexLane {
  return new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
}

function pinFramesFor(lane: FakeEpicIndexLane, artifactId: string): number {
  return lane.sessions
    .flatMap((session) => session.sentFrames)
    .filter(
      (frame) =>
        frame.kind === "pin" &&
        frame.pins.some((pin) => pin.artifactId === artifactId),
    ).length;
}

describe("lanePresence", () => {
  it("says nothing of an artifact it has not asked about, and opens no subscription for it", () => {
    const lane = newLane();
    lane.upsert([entryOf("doc", {})]);
    const { presence } = presenceOn(lane);

    expect(presence.peek("doc")).toBe("pending");
    expect(lane.sessions).toHaveLength(0);
  });

  it("drops what the subscription told it when the subscription ends, and takes the answer again when it is back", () => {
    const lane = newLane();
    lane.upsert([entryOf("doc", {})]);
    const { presence, onChange } = presenceOn(lane);
    expect(presence.ask("doc")).toBe("live");
    onChange.mockClear();

    lane.session.drop();

    expect(presence.peek("doc")).toBe("pending");
    expect(onChange).toHaveBeenCalled();

    lane.session.connect();

    expect(presence.peek("doc")).toBe("live");
  });

  it("drops what it was told when the serving authority changes, and holds what the new authority answers", () => {
    const lane = newLane();
    const { presence } = presenceOn(lane);
    expect(presence.ask("later")).toBe("unknown");

    // The new authority has not confirmed its index, so it answers no pin
    // about an artifact it does not hold.
    lane.setIndexConfirmed(false);
    lane.changeAuthorityEpoch("epoch-2");

    expect(presence.peek("later")).toBe("pending");

    lane.setIndexConfirmed(true);
    lane.upsert([entryOf("later", {})]);

    expect(presence.peek("later")).toBe("live");
  });

  it("asks again for a pin the lane refused, and not for one it holds", () => {
    const lane = newLane();
    lane.upsert([entryOf("doc", {}), entryOf("held", {})]);
    const { presence } = presenceOn(lane);
    expect(presence.ask("doc")).toBe("live");
    expect(presence.ask("held")).toBe("live");
    const pinned = lane.session.sentFrames.findLast(
      (frame) =>
        frame.kind === "pin" && frame.pins.some((p) => p.artifactId === "doc"),
    );
    if (pinned?.kind !== "pin") throw new Error("expected a pin sent");

    lane.session.deliver({
      kind: "refused",
      hasBinaryPayload: false,
      authorityEpoch: lane.authorityEpoch,
      refusal: {
        target: "coverage",
        frame: "pin",
        generation: pinned.generation,
      },
      reason: { reason: "budget", budget: "pins" },
    });

    expect(presence.peek("doc"), "the refusal dropped the answer").toBe(
      "pending",
    );
    expect(presence.ask("doc")).toBe("live");
    expect(presence.ask("held")).toBe("live");
    expect(pinFramesFor(lane, "doc")).toBe(2);
    expect(pinFramesFor(lane, "held")).toBe(1);
  });

  it("closes its subscription, says nothing more of anything, and asks no more", () => {
    const lane = newLane();
    lane.upsert([entryOf("doc", {})]);
    const { presence, onChange } = presenceOn(lane);
    expect(presence.ask("doc")).toBe("live");

    presence.close();
    onChange.mockClear();
    lane.upsert([entryOf("other", {})]);

    expect(lane.session.isOpen()).toBe(false);
    expect(presence.peek("doc")).toBe("pending");
    expect(presence.ask("other")).toBe("pending");
    expect(lane.sessions).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});

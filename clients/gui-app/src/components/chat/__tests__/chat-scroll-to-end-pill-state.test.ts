import { describe, expect, it } from "vitest";
import {
  resolveScrollToEndPillState,
  type ScrollToEndPillState,
} from "@/components/chat/chat-scroll-to-end-pill-state";

function resolve(input: {
  readonly visible: boolean;
  readonly turnRunning: boolean;
  readonly unseenUpdate: "completion" | "arrival" | null;
  readonly workingVerb: string;
}): ScrollToEndPillState {
  return resolveScrollToEndPillState(input);
}

describe("resolveScrollToEndPillState", () => {
  it("returns hidden when not visible, regardless of turn/completion flags", () => {
    expect(
      resolve({
        visible: false,
        turnRunning: true,
        unseenUpdate: "completion",
        workingVerb: "Cogitating",
      }),
    ).toEqual({ kind: "hidden" });

    expect(
      resolve({
        visible: false,
        turnRunning: false,
        unseenUpdate: null,
        workingVerb: "Cogitating",
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("returns streaming with the working verb when visible and the turn is running", () => {
    expect(
      resolve({
        visible: true,
        turnRunning: true,
        unseenUpdate: null,
        workingVerb: "Pondering",
      }),
    ).toEqual({ kind: "streaming", workingVerb: "Pondering" });
  });

  it("returns new-reply when visible, not running, and an unseen completion is pending", () => {
    expect(
      resolve({
        visible: true,
        turnRunning: false,
        unseenUpdate: "completion",
        workingVerb: "Pondering",
      }),
    ).toEqual({ kind: "new-reply" });
  });

  it("returns plain when visible with neither a running turn nor an unseen completion", () => {
    expect(
      resolve({
        visible: true,
        turnRunning: false,
        unseenUpdate: null,
        workingVerb: "Pondering",
      }),
    ).toEqual({ kind: "plain" });
  });

  it("prioritizes turnRunning over an unseen completion (streaming wins)", () => {
    // Source order: hidden -> arrival -> turnRunning -> completion -> plain.
    // A turn still streaming after a prior unseen completion must not
    // collapse to "New reply" - the live stream is the more urgent signal.
    expect(
      resolve({
        visible: true,
        turnRunning: true,
        unseenUpdate: "completion",
        workingVerb: "Brewing",
      }),
    ).toEqual({ kind: "streaming", workingVerb: "Brewing" });
  });
});

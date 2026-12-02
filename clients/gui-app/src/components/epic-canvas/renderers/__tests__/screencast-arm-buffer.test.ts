import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createScreencastArmBuffer,
  SCREENCAST_ARM_BUFFER_MAX_MOVES,
  type ScreencastArmBuffer,
  type ScreencastArmGestureDown,
  type ScreencastArmGestureUp,
} from "@/components/epic-canvas/renderers/screencast-arm-buffer";
import { deriveSpecDeadlineMs } from "@traycer/protocol/host-transport/rtt-deadlines";
import { VIEWER_CONTROL_PLANE_DEADLINES } from "@/lib/browser-view/sessions/control-plane-deadlines";

/** What the buffer holds a press for with no measured RTT: the floor. */
const SCREENCAST_ARM_BUFFER_TIMEOUT_MS =
  VIEWER_CONTROL_PLANE_DEADLINES.armBuffer.floorMs;

function downAt(
  payload: string,
  surface: number,
): ScreencastArmGestureDown<string, number> {
  return { payload, surface, isPrimary: true };
}

/** The caller's judgement: aimed while the surface is the one now on screen. */
function onScreen(current: number | null): (surface: number) => boolean {
  return (surface) => surface === current;
}

function upAt(
  payload: string,
  isPrimary: boolean,
): ScreencastArmGestureUp<string> {
  return { payload, isPrimary };
}

function createBuffer(): ScreencastArmBuffer<string, number> {
  return createScreencastArmBuffer(
    () => {},
    () => SCREENCAST_ARM_BUFFER_TIMEOUT_MS,
  );
}

describe("createScreencastArmBuffer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores a down and matching primary up and delivers both when current", () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    expect(setTimeoutSpy).toHaveBeenCalledWith(
      expect.any(Function),
      SCREENCAST_ARM_BUFFER_TIMEOUT_MS,
    );
    expect(buffer.hasPending()).toBe(true);

    buffer.storeMatchingUp(upAt("up", true));
    expect(buffer.takeIfCurrent(onScreen(7))).toEqual({
      down: "down",
      moves: [],
      up: "up",
    });
    expect(buffer.hasPending()).toBe(false);
    expect(buffer.takeIfCurrent(onScreen(7))).toBeNull();
  });

  it("drops when the current token does not match the buffered one", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    buffer.storeMatchingUp(upAt("up", true));
    expect(buffer.takeIfCurrent(onScreen(8))).toBeNull();
    expect(buffer.hasPending()).toBe(false);
  });

  it("drops when no surface is current", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    buffer.storeMatchingUp(upAt("up", true));
    expect(buffer.takeIfCurrent(onScreen(null))).toBeNull();
    expect(buffer.hasPending()).toBe(false);
  });

  it("delivers a press still held, with no up, for the caller to send live", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    buffer.noteMove("move-1");
    expect(buffer.takeIfCurrent(onScreen(7))).toEqual({
      down: "down",
      moves: ["move-1"],
      up: null,
    });
    expect(buffer.hasPending()).toBe(false);
  });

  it("ignores a non-primary storeDown", () => {
    const buffer = createBuffer();

    buffer.storeDown({ ...downAt("down", 7), isPrimary: false });
    expect(buffer.hasPending()).toBe(false);
    expect(buffer.takeIfCurrent(onScreen(7))).toBeNull();
  });

  it("holds a drag that ended before the grant whole: its press, moves and release", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    buffer.noteMove("move-1");
    buffer.noteMove("move-2");
    buffer.storeMatchingUp(upAt("up", true));
    // Nothing after the release belongs to the gesture.
    buffer.noteMove("after-up");

    expect(buffer.takeIfCurrent(onScreen(7))).toEqual({
      down: "down",
      moves: ["move-1", "move-2"],
      up: "up",
    });
  });

  it("bounds the held moves, keeping the latest in the last slot", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    for (
      let index = 0;
      index < SCREENCAST_ARM_BUFFER_MAX_MOVES + 10;
      index += 1
    ) {
      buffer.noteMove(`move-${index}`);
    }
    buffer.storeMatchingUp(upAt("up", true));

    const gesture = buffer.takeIfCurrent(onScreen(7));
    expect(gesture?.moves).toHaveLength(SCREENCAST_ARM_BUFFER_MAX_MOVES);
    expect(gesture?.moves.at(-2)).toBe(
      `move-${SCREENCAST_ARM_BUFFER_MAX_MOVES - 2}`,
    );
    expect(gesture?.moves.at(-1)).toBe(
      `move-${SCREENCAST_ARM_BUFFER_MAX_MOVES + 9}`,
    );
  });

  it("drops a non-primary up as arm-only instead of delivering a partial gesture", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    buffer.storeMatchingUp(upAt("right-up", false));
    expect(buffer.hasPending()).toBe(false);
    expect(buffer.takeIfCurrent(onScreen(7))).toBeNull();
  });

  it("ignores a second storeDown so there is no queue", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("first", 7));
    buffer.storeDown(downAt("second", 8));
    buffer.storeMatchingUp(upAt("up", true));
    expect(buffer.takeIfCurrent(onScreen(7))).toEqual({
      down: "first",
      moves: [],
      up: "up",
    });
  });

  it("times out at SCREENCAST_ARM_BUFFER_TIMEOUT_MS", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("down", 7));
    vi.advanceTimersByTime(SCREENCAST_ARM_BUFFER_TIMEOUT_MS - 1);
    expect(buffer.hasPending()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1);
    expect(buffer.hasPending()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(buffer.takeIfCurrent(onScreen(7))).toBeNull();
  });

  it("drop clears the timeout and the pending gesture", () => {
    const buffer = createBuffer();

    buffer.storeDown(downAt("first", 7));
    buffer.drop();
    expect(buffer.hasPending()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(buffer.takeIfCurrent(onScreen(7))).toBeNull();

    buffer.storeDown(downAt("second", 9));
    vi.advanceTimersByTime(SCREENCAST_ARM_BUFFER_TIMEOUT_MS - 1);
    buffer.storeMatchingUp(upAt("up", true));
    expect(buffer.takeIfCurrent(onScreen(9))).toEqual({
      down: "second",
      moves: [],
      up: "up",
    });
  });

  it("derives the timeout from the reader at storeDown time (ticket 18)", () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const measuredRttMs = 800;
    const buffer = createScreencastArmBuffer<string, number>(
      () => {},
      () =>
        deriveSpecDeadlineMs(
          VIEWER_CONTROL_PLANE_DEADLINES.armBuffer,
          measuredRttMs,
        ),
    );

    buffer.storeDown(downAt("down", 7));

    // roundTrips 2.5 * 800ms rtt = 2000ms, above the 1000ms floor.
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 2_000);
  });

  it("picks up a reader value that changed between two presses", () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    let measuredRttMs = 800;
    const buffer = createScreencastArmBuffer<string, number>(
      () => {},
      () =>
        deriveSpecDeadlineMs(
          VIEWER_CONTROL_PLANE_DEADLINES.armBuffer,
          measuredRttMs,
        ),
    );

    buffer.storeDown(downAt("first", 7));
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 2_000);
    buffer.storeMatchingUp(upAt("up", true));
    buffer.takeIfCurrent(onScreen(7));

    // A fresh probe landed between the two presses - the SECOND press must
    // read the new estimate, not the one captured when the buffer was built.
    measuredRttMs = 400;
    buffer.storeDown(downAt("second", 9));
    // roundTrips 2.5 * 400ms rtt = 1000ms, exactly the floor.
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 1_000);
  });
});

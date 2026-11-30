import { describe, expect, it, vi } from "vitest";
import {
  createNativeCaptureDrawSignal,
  type NativeCapturePowerPort,
} from "../native-capture-draw-signal";

type PowerEvent = "lock-screen" | "unlock-screen" | "suspend" | "resume";

function setup() {
  const listeners = new Map<string, Array<() => void>>();
  const monitor: NativeCapturePowerPort = {
    on: (event, listener) => {
      const registered = listeners.get(event) ?? [];
      registered.push(listener);
      listeners.set(event, registered);
    },
  };
  const power = vi.fn(() => monitor);
  const signal = createNativeCaptureDrawSignal(power);
  const emit = (event: PowerEvent): void => {
    for (const listener of listeners.get(event) ?? []) listener();
  };
  return { listeners, power, signal, emit };
}

describe("createNativeCaptureDrawSignal", () => {
  it("does not touch the power monitor at creation", () => {
    const h = setup();

    expect(h.power).not.toHaveBeenCalled();
    expect(h.listeners).toEqual(new Map());
  });

  it("attaches suspend and resume once, on its first use", () => {
    const h = setup();

    expect(h.signal.current()).toBe("drawing");
    h.signal.current();
    h.signal.subscribe(() => undefined);

    expect(h.power).toHaveBeenCalledTimes(1);
    expect([...h.listeners.keys()].sort()).toEqual(["resume", "suspend"]);
    expect(
      [...h.listeners.values()].map((registered) => registered.length),
    ).toEqual([1, 1]);
  });

  it("reads blocked from suspend to resume, telling each listener once per edge", () => {
    const h = setup();
    const listener = vi.fn();
    h.signal.subscribe(listener);

    h.emit("suspend");
    h.emit("suspend");
    expect(h.signal.current()).toBe("blocked");
    expect(listener).toHaveBeenCalledTimes(1);

    h.emit("resume");
    expect(h.signal.current()).toBe("drawing");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps drawing through a screen lock: the capture holds its window drawing", () => {
    const h = setup();
    const listener = vi.fn();
    h.signal.subscribe(listener);

    h.emit("lock-screen");

    expect(h.signal.current()).toBe("drawing");
    expect(listener).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  createNativeCaptureDrawSignal,
  type NativeCapturePowerPort,
} from "../native-capture-draw-signal";

function setup(idleState: string | undefined) {
  const listeners = new Map<string, Array<() => void>>();
  const monitor: NativeCapturePowerPort = {
    on: (event, listener) => {
      const registered = listeners.get(event) ?? [];
      registered.push(listener);
      listeners.set(event, registered);
    },
    getSystemIdleState: vi.fn(() => idleState ?? "active"),
  };
  const power = vi.fn(() => monitor);
  const signal = createNativeCaptureDrawSignal(power);
  return { listeners, monitor, power, signal };
}

describe("createNativeCaptureDrawSignal", () => {
  it("does not read or subscribe to the power monitor at creation", () => {
    const h = setup(undefined);

    expect(h.power).not.toHaveBeenCalled();
    expect(h.monitor.getSystemIdleState).not.toHaveBeenCalled();
    expect(h.listeners).toEqual(new Map());
  });

  it("reads idle state and attaches each power event on its first current read", () => {
    const h = setup("locked");

    expect(h.signal.current()).toBe("blocked");
    expect(h.power).toHaveBeenCalledTimes(1);
    expect(h.monitor.getSystemIdleState).toHaveBeenCalledWith(60);
    expect([...h.listeners.keys()].sort()).toEqual(
      ["lock-screen", "resume", "suspend", "unlock-screen"].sort(),
    );
    expect(
      [...h.listeners.values()].map((registered) => registered.length),
    ).toEqual([1, 1, 1, 1]);

    h.signal.current();
    h.signal.subscribe(() => undefined);
    expect(h.power).toHaveBeenCalledTimes(1);
    expect(h.monitor.getSystemIdleState).toHaveBeenCalledTimes(1);
  });

  it("reads idle state and attaches the power events when subscribe is first used", () => {
    const h = setup(undefined);
    const listener = vi.fn();

    h.signal.subscribe(listener);
    expect(h.power).toHaveBeenCalledTimes(1);
    expect(h.monitor.getSystemIdleState).toHaveBeenCalledTimes(1);
    expect(h.listeners.size).toBe(4);

    h.listeners.get("lock-screen")?.[0]?.();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

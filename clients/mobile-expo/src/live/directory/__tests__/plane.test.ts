import { describe, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../client";
import { createPlane, perHome } from "../plane";
import { fakeComputer } from "./support";

function counted() {
  const stop = vi.fn();
  const start = vi.fn(() => stop);
  return { plane: createPlane(0, start), start, stop };
}

describe("createPlane", () => {
  it("starts once however many read and stops after the last", () => {
    const { plane, start, stop } = counted();
    const listener = () => undefined;
    const first = plane.subscribe(listener);
    const second = plane.subscribe(listener);
    expect(start).toHaveBeenCalledTimes(1);

    first();
    first();
    expect(stop).not.toHaveBeenCalled();
    second();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("keeps the last value between readers and starts again", () => {
    const { plane, start } = counted();
    const end = plane.subscribe(() => undefined);
    plane.set(3);
    end();
    expect(plane.get()).toBe(3);
    plane.subscribe(() => undefined);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("tells readers only of another value", () => {
    const { plane } = counted();
    const listener = vi.fn();
    plane.subscribe(listener);
    plane.set(0);
    expect(listener).not.toHaveBeenCalled();
    plane.set(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("perHome", () => {
  it("gives a chat's own computer the app's entry", () => {
    const app = fakeComputer().computer;
    const chats: ComputerClient = { ...fakeComputer().computer, home: app };
    const of = perHome((remote) => ({ hostId: remote.hostId }));
    expect(of(chats)).toBe(of(app));
    expect(of(chats).hostId).toBe(app.name);
    expect(of(fakeComputer().computer)).not.toBe(of(app));
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { beforeNextInput } from "@/lib/before-next-input";

const cleanups: Array<() => void> = [];

/** A box that notes in `order` each time it hears `input`. */
function boxNoting(input: string, order: string[]): HTMLElement {
  const box = document.body.appendChild(document.createElement("textarea"));
  box.addEventListener(input, () => order.push("input"));
  cleanups.push(() => box.remove());
  return box;
}

/** Settles once the task after the ones already asked for has run. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => beforeNextInput(resolve));
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("beforeNextInput", () => {
  it("runs once every step this task started is done", async () => {
    const order: string[] = [];
    const steps = async (): Promise<void> => {
      for (const step of ["token", "session", "socket"]) {
        await Promise.resolve();
        order.push(step);
      }
    };

    beforeNextInput(() => order.push("work"));
    void steps();
    expect(order).toEqual([]);
    await nextTask();

    expect(order).toEqual(["token", "session", "socket", "work"]);
  });

  it.each(["keydown", "click"])(
    "runs when the %s that asked for it reaches the window with those steps done",
    async (press) => {
      const order: string[] = [];
      const steps = async (): Promise<void> => {
        await Promise.resolve();
        order.push("step");
      };

      void steps();
      beforeNextInput(() => order.push("work"));
      // A script's event reaches the window before any step has run.
      window.dispatchEvent(new Event("click"));
      expect(order).toEqual([]);
      await steps();
      window.dispatchEvent(new Event(press));
      expect(order).toEqual(["step", "step", "work"]);
      await nextTask();

      expect(order).toEqual(["step", "step", "work"]);
    },
  );

  it.each(["keydown", "beforeinput", "paste", "drop", "pointerdown"])(
    "runs before the box hears a %s that comes first, and only once",
    async (input) => {
      const order: string[] = [];
      const box = boxNoting(input, order);

      beforeNextInput(() => order.push("work"));
      box.dispatchEvent(new Event(input, { bubbles: true }));
      box.dispatchEvent(new Event(input, { bubbles: true }));
      await nextTask();

      expect(order).toEqual(["work", "input", "input"]);
    },
  );
});

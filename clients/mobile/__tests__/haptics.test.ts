/**
 * The phone's long-press feedback: the native `TouchFeedback` plugin is
 * faked at the slice the adapter takes, its answer held until the test
 * gives it.
 */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MobileHaptics, type TouchFeedbackPluginSlice } from "../src/haptics";

/** Counts presses and answers each with a promise the test settles. */
class FakeTouchFeedback implements TouchFeedbackPluginSlice {
  presses = 0;
  readonly answer = Promise.withResolvers<void>();

  longPress(): Promise<void> {
    this.presses += 1;
    return this.answer.promise;
  }
}

describe("MobileHaptics.longPress", () => {
  it("asks the plugin for one long-press feedback", () => {
    const plugin = new FakeTouchFeedback();

    new MobileHaptics(plugin).longPress();
    plugin.answer.resolve();

    expect(plugin.presses).toBe(1);
  });

  it("warns once when the plugin refuses, without throwing", async () => {
    const plugin = new FakeTouchFeedback();
    const warned = Promise.withResolvers<void>();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      warned.resolve();
    });
    onTestFinished(() => {
      warn.mockRestore();
    });
    const refusal = new Error("haptics unavailable");

    expect(() => {
      new MobileHaptics(plugin).longPress();
    }).not.toThrow();
    plugin.answer.reject(refusal);
    await warned.promise;

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[haptics] long-press feedback failed",
      refusal,
    );
    expect(plugin.presses).toBe(1);
  });
});

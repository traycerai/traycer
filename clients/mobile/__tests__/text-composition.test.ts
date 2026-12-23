/**
 * The iOS shell hands gui-app a way to end the keyboard's composition that
 * unmarks the text natively; the Android shell and the browser entry hand it
 * none, so gui-app's ask stays a no-op there.
 *
 * gui-app's setter is recorded at the package boundary (the package index
 * would load the whole app); its ask is gui-app's own test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setNativeCompositionEnd } = vi.hoisted(() => ({
  setNativeCompositionEnd: vi.fn<(end: () => void) => void>(),
}));
vi.mock("@traycer-clients/gui-app", () => ({ setNativeCompositionEnd }));

import { installNativeCompositionEnd } from "../src/text-composition";

class FakeTextComposition {
  unmarkCalls = 0;

  unmarkText(): Promise<void> {
    this.unmarkCalls += 1;
    return Promise.resolve();
  }
}

describe("installNativeCompositionEnd", () => {
  beforeEach(() => {
    setNativeCompositionEnd.mockReset();
  });

  it("ends the composition by unmarking the text once per ask on iOS", () => {
    const plugin = new FakeTextComposition();

    installNativeCompositionEnd("ios", plugin);
    expect(setNativeCompositionEnd).toHaveBeenCalledOnce();
    expect(plugin.unmarkCalls).toBe(0);

    const end = setNativeCompositionEnd.mock.calls[0]?.[0];
    end?.();
    expect(plugin.unmarkCalls).toBe(1);
  });

  it.each(["android", "web"])("installs nothing on %s", (platform) => {
    const plugin = new FakeTextComposition();

    installNativeCompositionEnd(platform, plugin);

    expect(setNativeCompositionEnd).not.toHaveBeenCalled();
    expect(plugin.unmarkCalls).toBe(0);
  });
});

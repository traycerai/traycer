/**
 * An app that carries the clipboard plugin (Android's) hands gui-app a native
 * clipboard read, because its WebView refuses every page clipboard read;
 * everywhere else gui-app reads through `navigator.clipboard`.
 *
 * gui-app's setter is recorded at the package boundary (the package index
 * would load the whole app); what Paste does with the read is gui-app's own
 * test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setNativeClipboardTextRead } = vi.hoisted(() => ({
  setNativeClipboardTextRead: vi.fn<(read: () => Promise<string>) => void>(),
}));
vi.mock("@traycer-clients/gui-app", () => ({ setNativeClipboardTextRead }));

import { installNativeClipboardTextRead } from "../src/clipboard-text";

class FakeClipboardText {
  reads = 0;

  read(): Promise<{ readonly text: string }> {
    this.reads += 1;
    return Promise.resolve({ text: "from the clipboard" });
  }
}

describe("installNativeClipboardTextRead", () => {
  beforeEach(() => {
    setNativeClipboardTextRead.mockReset();
  });

  it("installs a read that resolves the plugin's text, once, when the app has the plugin", async () => {
    const plugin = new FakeClipboardText();

    installNativeClipboardTextRead(plugin);
    expect(setNativeClipboardTextRead).toHaveBeenCalledOnce();
    expect(plugin.reads).toBe(0);

    const read = setNativeClipboardTextRead.mock.calls[0]?.[0];
    expect(await read?.()).toBe("from the clipboard");
    expect(plugin.reads).toBe(1);
  });

  it("installs nothing when the app has no plugin", () => {
    installNativeClipboardTextRead(null);

    expect(setNativeClipboardTextRead).not.toHaveBeenCalled();
  });
});

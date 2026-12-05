import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";

// The OS hand-off is the boundary; `safelyOpenExternal` in front of it is real.
const openExternal = vi.hoisted(() =>
  vi.fn<(url: string) => Promise<void>>(async () => undefined),
);
vi.mock("electron", () => ({
  app: { getPath: (name: string): string => `/tmp/traycer-test-${name}` },
  shell: { openExternal },
  systemPreferences: {},
  session: {},
}));

import { registerSupportIpc } from "../support-ipc";

type InvokeHandler = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => unknown | Promise<unknown>;

const handlers = new Map<string, InvokeHandler>();
registerSupportIpc({
  handleInvoke: (channel: string, handler: InvokeHandler) => {
    handlers.set(channel, handler);
  },
  handleOn: () => undefined,
} as never);

const IPC_EVENT = {} as IpcMainInvokeEvent;

function openLink(url: unknown): Promise<unknown> {
  const handler = handlers.get(RunnerHostInvoke.openExternalLink);
  if (handler === undefined) {
    throw new Error("openExternalLink handler not registered");
  }
  return Promise.resolve(handler(IPC_EVENT, url));
}

beforeEach(() => {
  openExternal.mockReset();
  openExternal.mockResolvedValue(undefined);
});

describe("openExternalLink", () => {
  it("resolves once the browser has the link", async () => {
    await expect(
      openLink("https://platform.traycer.ai/_/sessions"),
    ).resolves.toBeUndefined();

    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://platform.traycer.ai/_/sessions",
    );
  });

  it("rejects when the OS could not open it, so the renderer can say so", async () => {
    openExternal.mockRejectedValue(new Error("no handler"));

    await expect(
      openLink("https://platform.traycer.ai/_/sessions"),
    ).rejects.toThrow("The link didn't open in your browser.");
  });

  it("rejects a link the scheme gate refuses, without reaching the OS", async () => {
    await expect(openLink("file:///etc/passwd")).rejects.toThrow(
      "The link didn't open in your browser.",
    );

    expect(openExternal).not.toHaveBeenCalled();
  });
});

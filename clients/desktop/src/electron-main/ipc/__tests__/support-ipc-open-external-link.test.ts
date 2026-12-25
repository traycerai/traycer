import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";

// The OS hand-off is the boundary; `safelyOpenExternal` in front of it is real.
const openWithSystemHandler = vi.hoisted(() =>
  vi.fn<(url: string) => Promise<void>>(async () => undefined),
);
vi.mock("electron", () => ({
  app: { getPath: (name: string): string => `/tmp/traycer-test-${name}` },
  shell: {},
  systemPreferences: {},
  session: {},
}));
vi.mock("../../app/open-external", () => ({ openWithSystemHandler }));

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
  openWithSystemHandler.mockReset();
  openWithSystemHandler.mockResolvedValue(undefined);
});

describe("openExternalLink", () => {
  it("resolves once the browser has the link", async () => {
    await expect(
      openLink("https://platform.traycer.ai/_/sessions"),
    ).resolves.toBeUndefined();

    expect(openWithSystemHandler).toHaveBeenCalledExactlyOnceWith(
      "https://platform.traycer.ai/_/sessions",
    );
  });

  it("rejects when the OS could not open it, so the renderer can say so", async () => {
    openWithSystemHandler.mockRejectedValue(new Error("no handler"));

    await expect(
      openLink("https://platform.traycer.ai/_/sessions"),
    ).rejects.toThrow("The link didn't open in your browser.");
  });

  it("rejects a link the scheme gate refuses, without reaching the OS", async () => {
    await expect(openLink("file:///etc/passwd")).rejects.toThrow(
      "The link didn't open in your browser.",
    );

    expect(openWithSystemHandler).not.toHaveBeenCalled();
  });
});

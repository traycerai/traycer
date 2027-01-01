import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const app = Object.assign(new EventEmitter(), {
  setName: () => {},
  requestSingleInstanceLock: () => true,
});
const register = vi.fn();
const load = vi.fn(() => ({ register }));
const warn = vi.fn();

vi.mock("electron", () => ({ app }));
vi.mock("node:module", () => ({ createRequire: () => load }));
vi.mock(
  "@traycer-clients/shared/platform/install-socket-tos-guard",
  () => ({}),
);
vi.mock("@traycer/protocol/config/data-root", () => ({
  currentDataRootResolution: () => {},
}));
vi.mock("../../config", () => ({ config: {}, DESKTOP_APP_NAME: "Test" }));
vi.mock("../app/logger", () => ({ log: { warn } }));
vi.mock("../dev-desktop-runtime", () => ({
  resolveDesktopRuntimeIdentity: () => ({
    appName: "Test",
    userDataDirName: null,
  }),
}));
vi.mock("../startup/desktop-startup", () => ({
  runDesktopStartup: async () => {},
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform");
afterEach(() => {
  if (platform) Object.defineProperty(process, "platform", platform);
  app.removeAllListeners();
  vi.clearAllMocks();
  vi.resetModules();
});

async function start(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value });
  await import("../main-process");
}

it("waits for final quit and registers only once", async () => {
  await start("darwin");
  app.emit("before-quit");
  app.emit("will-quit");
  expect(load).not.toHaveBeenCalled();
  app.emit("quit");
  app.emit("quit");
  expect(load).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledTimes(1);
});

it.each([
  { failure: "the addon fails to load", fail: load },
  { failure: "register fails", fail: register },
])("lets quit finish when $failure", async ({ fail }) => {
  await start("darwin");
  fail.mockImplementationOnce(() => {
    throw new Error("unavailable");
  });
  const finish = vi.fn();
  app.once("quit", finish);
  app.emit("quit");
  expect(finish).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledOnce();
});

it("never tries to load the addon off macOS", async () => {
  await start("linux");
  app.emit("quit");
  expect(load).not.toHaveBeenCalled();
});

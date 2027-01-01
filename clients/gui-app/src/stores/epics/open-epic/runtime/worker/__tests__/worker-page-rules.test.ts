import { config } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";

const load = async (): Promise<unknown> => {
  vi.resetModules();
  let atLoad: unknown = null;
  vi.doMock(
    "@traycer-clients/shared/replica-runtime/worker/bridge-transports",
    () => {
      atLoad = config().jitless;
      return { resolveWorkerScopeTransport: vi.fn() };
    },
  );
  await vi.importActual("../epic-runtime-worker-entry");
  return atLoad;
};

vi.mock("../epic-runtime-worker-host", () => ({
  startEpicRuntimeWorkerHost: vi.fn(),
}));
vi.mock("../install-epic-runtime-core", () => ({
  installEpicRuntimeCore: vi.fn(),
  buildProxiedRuntimeFactories: vi.fn(),
}));
vi.mock("../worker-error-reports", () => ({
  listenForErrorReportOptIn: vi.fn(),
}));

afterEach(() => {
  delete config().jitless;
  vi.unstubAllGlobals();
});

describe("the runtime worker's zod setting", () => {
  it("stops zod probing for eval in the website's build", async () => {
    vi.stubGlobal("__TRAYCER_JITLESS_ZOD__", true);
    expect(await load()).toBe(true);
  });

  it("leaves zod's compiled parsers on in every other build", async () => {
    expect(await load()).toBeUndefined();
  });
});

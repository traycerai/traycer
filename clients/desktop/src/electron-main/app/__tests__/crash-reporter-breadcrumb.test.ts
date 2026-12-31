import { describe, expect, it, vi } from "vitest";
import type { ElectronMainOptions } from "@sentry/electron/main";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { initCrashReporter } from "../crash-reporter";

const harness = vi.hoisted(() => ({
  initOptions: [] as ElectronMainOptions[],
}));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "0.0.0",
    getPath: (): string => "/unused",
  },
  BrowserWindow: {},
  crashReporter: { start: (): void => undefined },
}));

vi.mock("../logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../config", () => ({
  config: {
    environment: "dev",
    sentryDsn: "https://public@sentry.invalid/1",
  },
  isDevBuild: false,
}));

vi.mock("@sentry/electron/main", () => ({
  init: (options: ElectronMainOptions): void => {
    harness.initOptions.push(options);
  },
  makeElectronOfflineTransport: (): undefined => undefined,
  getGlobalScope: () => ({ addEventProcessor: (): void => undefined }),
  getClient: (): undefined => undefined,
}));

describe("the main process's breadcrumb hook", () => {
  it("cuts a host error's text out of a console line as it is recorded", () => {
    initCrashReporter();
    const beforeBreadcrumb = harness.initOptions[0]?.beforeBreadcrumb;
    if (beforeBreadcrumb === undefined) {
      throw new Error("expected the breadcrumb hook");
    }
    const failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "could not open the secret plan for the launch",
      requestId: "req-77",
      method: "epic.get",
      fatalDetails: null,
    });

    const recorded = beforeBreadcrumb(
      {
        category: "console",
        message: `call failed ${String(failure)}`,
        data: { arguments: ["call failed", failure] },
      },
      {},
    );

    expect(recorded?.message).toBe(
      `call failed HostRpcError code=RPC_ERROR method=epic.get requestId=req-77 <${failure.message.length} chars>`,
    );
    expect(JSON.stringify(recorded)).not.toContain("secret plan");
  });
});

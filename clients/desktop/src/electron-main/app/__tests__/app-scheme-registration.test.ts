import { describe, expect, it, vi } from "vitest";
import type { CustomScheme } from "electron";
import { registerAppScheme } from "../app-protocol";

const state = vi.hoisted(() => ({
  config: { environment: "dev" },
  registerSchemesAsPrivileged: vi.fn(),
}));

vi.mock("electron", () => ({
  protocol: { registerSchemesAsPrivileged: state.registerSchemesAsPrivileged },
  net: { fetch: vi.fn() },
}));

vi.mock("../../../config", () => ({
  config: state.config,
  get isDevBuild() {
    return state.config.environment === "dev";
  },
}));
vi.mock("../logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const appPrivileges = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  bypassCSP: false,
};

const sandboxScheme: CustomScheme = {
  scheme: "traycer-sandbox",
  privileges: {
    standard: true,
    secure: true,
    stream: true,
    supportFetchAPI: true,
    corsEnabled: true,
  },
};

describe("registerAppScheme", () => {
  it.each([
    ["staging", { ...appPrivileges, codeCache: true }],
    ["production", { ...appPrivileges, codeCache: true }],
    ["dev", appPrivileges],
  ] as const)(
    "registers the expected schemes for %s",
    (environment, privileges) => {
      state.config.environment = environment;
      state.registerSchemesAsPrivileged.mockClear();

      registerAppScheme();

      expect(state.registerSchemesAsPrivileged.mock.calls).toStrictEqual([
        [[{ scheme: "app", privileges }, sandboxScheme]],
      ]);
    },
  );
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronFake = vi.hoisted(() => ({
  userDataPath: "",
  presentSwitches: new Set<string>(),
  switchValues: new Map<string, string>(),
  activePortReadCount: 0,
  appendedSwitches: [] as Array<[string, string]>,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (
      path: Parameters<typeof actual.readFile>[0],
      options: Parameters<typeof actual.readFile>[1],
    ) => {
      electronFake.activePortReadCount += 1;
      return actual.readFile(path, options);
    },
  };
});

vi.mock("electron", () => ({
  app: {
    getPath: () => electronFake.userDataPath,
    commandLine: {
      hasSwitch: (name: string) => electronFake.presentSwitches.has(name),
      getSwitchValue: (name: string) =>
        electronFake.switchValues.get(name) ?? "",
      appendSwitch: (name: string, value: string) => {
        electronFake.appendedSwitches.push([name, value]);
      },
    },
  },
}));

vi.mock("../logger", () => ({ log: { info: vi.fn() } }));

import {
  applyRemoteDebuggingPortPreference,
  readDevToolsActivePort,
} from "../remote-debugging-port";

function writePreferenceFile(contents: string): void {
  writeFileSync(
    join(electronFake.userDataPath, "remote-debugging-port.json"),
    contents,
  );
}

function writeActivePortFile(contents: string): void {
  writeFileSync(
    join(electronFake.userDataPath, "DevToolsActivePort"),
    contents,
  );
}

beforeEach(() => {
  electronFake.userDataPath = mkdtempSync(join(tmpdir(), "debugging-port-"));
  electronFake.presentSwitches.clear();
  electronFake.switchValues.clear();
  electronFake.activePortReadCount = 0;
  electronFake.appendedSwitches.length = 0;
});

afterEach(() => {
  rmSync(electronFake.userDataPath, { recursive: true, force: true });
});

const ENABLED_PREFERENCE = '{ "remoteDebuggingPortEnabled": true }';

describe("applyRemoteDebuggingPortPreference", () => {
  it("opens a system-picked port in staging when the preference file enables it", () => {
    writePreferenceFile(ENABLED_PREFERENCE);

    applyRemoteDebuggingPortPreference("staging");

    expect(electronFake.appendedSwitches).toEqual([
      ["remote-debugging-port", "0"],
    ]);
  });

  it("opens nothing in staging when there is no preference file", () => {
    applyRemoteDebuggingPortPreference("staging");

    expect(electronFake.appendedSwitches).toEqual([]);
  });

  it.each([
    ["disabled", '{ "remoteDebuggingPortEnabled": false }'],
    ["silent", "{}"],
    ["unparseable", "{remoteDebuggingPortEnabled: true}"],
  ])(
    "opens nothing in staging when the preference file is %s",
    (_, contents) => {
      writePreferenceFile(contents);

      applyRemoteDebuggingPortPreference("staging");

      expect(electronFake.appendedSwitches).toEqual([]);
    },
  );

  it.each(["production", "preview", "dev"])(
    "opens nothing in %s even when the preference file enables it",
    (environment) => {
      writePreferenceFile(ENABLED_PREFERENCE);

      applyRemoteDebuggingPortPreference(environment);

      expect(electronFake.appendedSwitches).toEqual([]);
    },
  );

  it.each(["remote-debugging-port", "remote-debugging-pipe"])(
    "leaves an existing %s switch alone even when the preference file enables the port",
    (existingSwitch) => {
      writePreferenceFile(ENABLED_PREFERENCE);
      electronFake.presentSwitches.add(existingSwitch);

      applyRemoteDebuggingPortPreference("staging");

      expect(electronFake.appendedSwitches).toEqual([]);
    },
  );
});

describe("readDevToolsActivePort", () => {
  it("does not read a stale file without the port switch", async () => {
    writeActivePortFile("45555\n/devtools/browser/old-run");
    await expect(readDevToolsActivePort()).resolves.toBeNull();

    expect(electronFake.activePortReadCount).toBe(0);
  });

  it("uses a nonzero switch value without reading the active-port file", async () => {
    electronFake.presentSwitches.add("remote-debugging-port");
    electronFake.switchValues.set("remote-debugging-port", "9333");
    await expect(readDevToolsActivePort()).resolves.toBe(9333);

    expect(electronFake.activePortReadCount).toBe(0);
  });

  it("reads the first active-port line only for switch value zero", async () => {
    electronFake.presentSwitches.add("remote-debugging-port");
    electronFake.switchValues.set("remote-debugging-port", "0");
    writeActivePortFile("43123\n/devtools/browser/current-run");

    await expect(readDevToolsActivePort()).resolves.toBe(43123);
    expect(electronFake.activePortReadCount).toBe(1);
  });

  it.each([
    ["missing", null],
    ["non-numeric", "not-a-port\n/devtools/browser/id"],
    ["zero", "0\n/devtools/browser/id"],
    ["out of range", "70000\n/devtools/browser/id"],
  ])("returns null for a %s active-port result", async (_label, contents) => {
    electronFake.presentSwitches.add("remote-debugging-port");
    electronFake.switchValues.set("remote-debugging-port", "0");
    if (contents !== null) writeActivePortFile(contents);

    await expect(readDevToolsActivePort()).resolves.toBeNull();
  });
});

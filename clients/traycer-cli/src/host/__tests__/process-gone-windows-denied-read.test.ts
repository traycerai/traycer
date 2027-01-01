import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatWindowsProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import { hostHolderProcessGone, type HostHolderRecord } from "../holder-record";
import {
  publishedHostProcessGone,
  type HostPidMetadata,
} from "../pid-metadata";

// The CLI has its own Vitest module graph. Both checks are synchronous,
// so mock execFileSync here. A Windows session-0 service can reuse a dead
// holder's or host's pid while denying the exact Get-Process StartTime read.
// WMI creation time can still distinguish the new process.

let deniedDmtf: string | null = null;

function scriptTextFromArgs(args: readonly string[]): string {
  const index = args.indexOf("-Command");
  const script = index >= 0 ? args[index + 1] : undefined;
  return script === undefined ? "" : script;
}

function isFallbackScript(script: string): boolean {
  return script.includes("get_StartTime()") || script.includes("Get-WmiObject");
}

function dispatchWin32Command(
  command: string,
  args: readonly string[],
): string {
  if (deniedDmtf === null) {
    throw new Error("win32 scenario not configured for this test");
  }
  if (command.endsWith("\\System32\\tasklist.exe")) {
    return `"tasklist.exe","${String(TEST_PID)}","Services","0","10,000 K"\r\n`;
  }
  if (!command.endsWith("\\WindowsPowerShell\\v1.0\\powershell.exe")) {
    throw new Error(`unexpected command in win32 scenario: ${command}`);
  }
  const script = scriptTextFromArgs(args);
  if (isFallbackScript(script)) {
    return `denied ${deniedDmtf}\r\n`;
  }
  // The exact-read script: always denied in this scenario, which is the
  // whole point of a session-0 service holding the pid.
  throw new Error("You cannot call a method on a null-valued expression.");
}

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: (command: string, args: readonly string[]): string =>
      dispatchWin32Command(command, args),
  };
});

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "platform",
);
if (originalPlatformDescriptor === undefined) {
  throw new Error("process.platform has no own property descriptor");
}

beforeEach(() => {
  Object.defineProperty(process, "platform", {
    value: "win32",
    configurable: true,
  });
  deniedDmtf = null;
});

afterEach(() => {
  Object.defineProperty(process, "platform", originalPlatformDescriptor);
  deniedDmtf = null;
});

// Offset from this real test-runner's own pid - `isProcessAlive`'s liveness
// probe has no own-pid special case, but keeping every fixture pid clear of
// the real runner pid avoids the mock ever seeing a call this scenario
// didn't script.
const TEST_PID = process.pid + 776_655;

const RECORDED_ISO = "2026-05-06T07:08:09.1234567Z";
const RECORDED_TOKEN = formatWindowsProcessStartIdentity(RECORDED_ISO);
if (RECORDED_TOKEN === null) {
  throw new Error("fixture Windows token failed to format");
}

const holder: HostHolderRecord = {
  pid: TEST_PID,
  processStartIdentity: RECORDED_TOKEN,
};

function pidMetadata(processStartIdentity: string | null): HostPidMetadata {
  return {
    pid: TEST_PID,
    hostId: "host-1",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:7100/rpc",
    startedAt: "2026-09-06T22:00:00.000Z",
    processStartIdentity,
    processStartIdentityRead:
      processStartIdentity === null ? "absent" : "present",
    layer0: null,
    layer0Slot: null,
  };
}

describe("hostHolderProcessGone: a Windows session-0 service that took over a dead holder's pid", () => {
  it("reports gone when the exact read is denied and WMI creation differs by more than 1 microsecond", () => {
    deniedDmtf = "20260506070809.123458+000";

    expect(hostHolderProcessGone(holder)).toBe(true);
  });

  it("control: does not report gone when WMI creation matches the recorded token", () => {
    deniedDmtf = "20260506070809.123456+000";

    expect(hostHolderProcessGone(holder)).toBe(false);
  });
});

describe("publishedHostProcessGone: the same session-0 takeover through pid.json", () => {
  it("reports gone when the exact read is denied and WMI creation differs by more than 1 microsecond", () => {
    deniedDmtf = "20260506070809.123458+000";

    expect(publishedHostProcessGone(pidMetadata(RECORDED_TOKEN))).toBe(true);
  });

  it("control: does not report gone when WMI creation matches the recorded token", () => {
    deniedDmtf = "20260506070809.123456+000";

    expect(publishedHostProcessGone(pidMetadata(RECORDED_TOKEN))).toBe(false);
  });
});

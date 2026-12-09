// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { REMOTE_DESKTOP_LABEL_MAX_CHARS } from "@traycer/protocol/host/browser/contracts";
import {
  readRemoteDesktopDeviceLabel,
  type RemoteDeviceLabelReaderDeps,
} from "../remote-device-label";

function makeDeps(
  overrides: Partial<RemoteDeviceLabelReaderDeps>,
): RemoteDeviceLabelReaderDeps {
  return {
    platform: "darwin",
    hostname: () => "fallback-host.local",
    readFile: () => Promise.reject(new Error("readFile not stubbed")),
    execFile: () => Promise.reject(new Error("execFile not stubbed")),
    ...overrides,
  };
}

describe("readRemoteDesktopDeviceLabel", () => {
  it("reads and trims macOS ComputerName via scutil", async () => {
    const execFile = vi.fn(async () => "  Alice\u2019s MacBook Pro \n");
    const label = await readRemoteDesktopDeviceLabel(
      makeDeps({ platform: "darwin", execFile }),
    );

    expect(label).toBe("Alice\u2019s MacBook Pro");
    expect(execFile).toHaveBeenCalledWith(
      "/usr/sbin/scutil",
      ["--get", "ComputerName"],
      2000,
    );
  });

  it("returns null on macOS when scutil fails or times out", async () => {
    const label = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "darwin",
        execFile: () => Promise.reject(new Error("ETIMEDOUT")),
      }),
    );
    expect(label).toBeNull();
  });

  it("parses double-quoted, single-quoted, and unquoted PRETTY_HOSTNAME on Linux", async () => {
    const doubleQuoted = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "linux",
        readFile: async (path) => {
          expect(path).toBe("/etc/machine-info");
          return [
            "# system info",
            "ICON_NAME=computer-laptop",
            'PRETTY_HOSTNAME="Build\\tVM \\"West\\"\\nNode \\\\ \\$5 \\`x\\`"',
          ].join("\n");
        },
      }),
    );
    // As systemd reads it: only `"`, `\`, `$` and backquote are escapes
    // inside double quotes; `\t` and `\n` stay a backslash and a letter.
    expect(doubleQuoted).toBe('Build\\tVM "West"\\nNode \\ $5 `x`');

    const singleQuoted = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "linux",
        readFile: async () => "PRETTY_HOSTNAME='Dev\\nBox'\n",
      }),
    );
    expect(singleQuoted).toBe("Dev\\nBox");

    const unquoted = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "linux",
        readFile: async () => "PRETTY_HOSTNAME=Studio\\ Desktop\\tTwo\n",
      }),
    );
    // Unquoted, a backslash escapes whatever follows it.
    expect(unquoted).toBe("Studio DesktoptTwo");
  });

  it("returns null on Linux when /etc/machine-info is missing or lacks PRETTY_HOSTNAME", async () => {
    const missingFile = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "linux",
        readFile: () => Promise.reject(new Error("ENOENT")),
      }),
    );
    expect(missingFile).toBeNull();

    const missingKey = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "linux",
        readFile: async () => "CHASSIS=vm\nDEPLOYMENT=staging\n",
      }),
    );
    expect(missingKey).toBeNull();
  });

  it("returns null on unsupported platforms", async () => {
    const execFile = vi.fn(async () => "Should Not Run");
    const readFile = vi.fn(async () => 'PRETTY_HOSTNAME="Should Not Run"');
    const label = await readRemoteDesktopDeviceLabel(
      makeDeps({ platform: "win32", execFile, readFile }),
    );
    expect(label).toBeNull();
    expect(execFile).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each([
    ["matches os.hostname()", "dev-macbook.corp.", "dev-macbook.corp"],
    ["matches os.hostname() case-insensitively", "DEV-BOX", "dev-box"],
    [".local hostname", "alice-mac.local", "other-host"],
    [".local hostname with trailing dot", "alice-mac.LOCAL.", "other-host"],
    ["IPv4 address", "192.168.1.50", "other-host"],
    ["IPv4 address with port", "127.0.0.1:8080", "other-host"],
    ["IPv6 address", "::1", "other-host"],
    ["IPv6 zoned address", "fe80::1%en0", "other-host"],
    ["bracketed IPv6 address", "[::1]", "other-host"],
    ["bracketed IPv6 address with port", "[fe80::1%25en0]:8443", "other-host"],
    ["multi-label DNS hostname", "vm-01.us-west.example.com", "other-host"],
    ["empty string", "   ", "other-host"],
    ["control-only string", "\u0000\u001f\u007f\t\r\n", "other-host"],
  ])(
    "rejects non-human label (%s)",
    async (_caseLabel, candidate, osHostname) => {
      const label = await readRemoteDesktopDeviceLabel(
        makeDeps({
          platform: "darwin",
          hostname: () => osHostname,
          execFile: async () => candidate,
        }),
      );
      expect(label).toBeNull();
    },
  );

  it("collapses control characters into spaces in valid human names", async () => {
    const label = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "darwin",
        execFile: async () => "Work\u0007\tMac\nStudio  ",
      }),
    );
    expect(label).toBe("Work Mac Studio");
  });

  it.each([
    [
      "a hostname",
      `${"x".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS - 12)}.example.com Lab`,
      "other-host",
    ],
    [
      "a .local name",
      `${"y".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS - 6)}.local Lab`,
      "other-host",
    ],
    [
      "this computer's hostname",
      `${"z".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS)} Lab`,
      "z".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS),
    ],
  ])(
    "rejects a name the truncation would cut down to %s",
    async (_caseLabel, candidate, osHostname) => {
      const label = await readRemoteDesktopDeviceLabel(
        makeDeps({
          platform: "darwin",
          hostname: () => osHostname,
          execFile: async () => candidate,
        }),
      );
      expect(label).toBeNull();
    },
  );

  it("truncates to REMOTE_DESKTOP_LABEL_MAX_CHARS without splitting a UTF-16 surrogate pair", async () => {
    const prefix = "a".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS - 1);
    const label = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "darwin",
        execFile: async () => `${prefix}😀extra`,
      }),
    );
    expect(label).toBe(prefix);

    const trailingSpace = await readRemoteDesktopDeviceLabel(
      makeDeps({
        platform: "darwin",
        execFile: async () =>
          `${"b".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS - 1)}  xyz`,
      }),
    );
    expect(trailingSpace).toBe("b".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS - 1));
  });
});

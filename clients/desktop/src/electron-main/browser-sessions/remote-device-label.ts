import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { hostname as osHostname } from "node:os";
import { promisify } from "node:util";
import { REMOTE_DESKTOP_LABEL_MAX_CHARS } from "@traycer/protocol/host/browser/contracts";

const execFileAsync = promisify(execFile);

const MACOS_COMPUTER_NAME_TIMEOUT_MS = 2000;
const LINUX_MACHINE_INFO_PATH = "/etc/machine-info";
const DNS_HOSTNAME_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/i;

export interface RemoteDeviceLabelReaderDeps {
  readonly platform: NodeJS.Platform;
  readonly hostname: () => string;
  readonly readFile: (
    path: string,
    encoding: BufferEncoding,
  ) => Promise<string>;
  readonly execFile: (
    file: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<string>;
}

const DEFAULT_READER_DEPS: RemoteDeviceLabelReaderDeps = {
  platform: process.platform,
  hostname: () => osHostname(),
  readFile: (path, encoding) => readFile(path, encoding),
  execFile: async (file, args, timeoutMs) => {
    const result = await execFileAsync(file, [...args], {
      timeout: timeoutMs,
      encoding: "utf8",
    });
    return result.stdout;
  },
};

/**
 * Reads the computer's OS display name for `remoteDesktopLifecycleReady`:
 * macOS `ComputerName` (`scutil --get ComputerName`) or Linux `PRETTY_HOSTNAME`
 * (`/etc/machine-info`). Returns `null` when the platform has no human display
 * name or when the candidate looks like a network hostname, `.local` name, or
 * IP address; viewers fall back to neutral copy.
 */
export async function readRemoteDesktopDeviceLabel(
  deps: RemoteDeviceLabelReaderDeps | null,
): Promise<string | null> {
  const active = deps ?? DEFAULT_READER_DEPS;
  const raw = await readPlatformComputerName(active);
  if (raw === null) return null;
  let networkHostname = "";
  try {
    networkHostname = active.hostname();
  } catch {
    networkHostname = "";
  }
  return sanitizeRemoteDesktopDeviceLabel(raw, networkHostname);
}

async function readPlatformComputerName(
  deps: RemoteDeviceLabelReaderDeps,
): Promise<string | null> {
  if (deps.platform === "darwin") {
    try {
      return await deps.execFile(
        "/usr/sbin/scutil",
        ["--get", "ComputerName"],
        MACOS_COMPUTER_NAME_TIMEOUT_MS,
      );
    } catch {
      return null;
    }
  }
  if (deps.platform === "linux") {
    try {
      const content = await deps.readFile(LINUX_MACHINE_INFO_PATH, "utf8");
      return parseLinuxPrettyHostname(content);
    } catch {
      return null;
    }
  }
  return null;
}

function parseLinuxPrettyHostname(content: string): string | null {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (key !== "PRETTY_HOSTNAME") continue;
    const rawValue = line.slice(eqIndex + 1).trim();
    return unquoteShellAssignment(rawValue);
  }
  return null;
}

/**
 * The value as systemd reads `/etc/machine-info`, so the name shown is the
 * one `hostnamectl` shows: single quotes are literal; inside double quotes a
 * backslash escapes only `"`, `\\`, `` ` `` and `$`, and is kept with any
 * other character; unquoted, a backslash escapes whatever follows it.
 */
function unquoteShellAssignment(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return unescapeValue(raw.slice(1, -1), DOUBLE_QUOTE_ESCAPABLE);
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1);
  }
  return unescapeValue(raw, null);
}

/** What a backslash escapes inside double quotes (systemd's SHELL_NEED_ESCAPE). */
const DOUBLE_QUOTE_ESCAPABLE: ReadonlySet<string> = new Set([
  '"',
  "\\",
  "`",
  "$",
]);

/** `escapable` null: a backslash escapes any character, as unquoted. */
function unescapeValue(
  value: string,
  escapable: ReadonlySet<string> | null,
): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const ch = value.charAt(index);
    if (ch !== "\\" || index + 1 >= value.length) {
      result += ch;
      continue;
    }
    const next = value.charAt(index + 1);
    index += 1;
    if (escapable === null || escapable.has(next)) {
      result += next;
    } else {
      result += `\\${next}`;
    }
  }
  return result;
}

function sanitizeRemoteDesktopDeviceLabel(
  raw: string | null,
  networkHostname: string,
): string | null {
  if (raw === null) return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;

  const normalizedHost = networkHostname
    .trim()
    .replace(/\.$/, "")
    .toLowerCase();
  if (looksLikeNetworkName(cleaned, normalizedHost)) return null;
  const label = truncateUtf16Safe(cleaned, REMOTE_DESKTOP_LABEL_MAX_CHARS);
  // What is sent is the truncated label, and cutting a name at the bound can
  // leave exactly a hostname, a `.local` name or an address.
  if (label === null || looksLikeNetworkName(label, normalizedHost)) {
    return null;
  }
  return label;
}

function looksLikeNetworkName(
  candidate: string,
  normalizedHost: string,
): boolean {
  const normalizedCandidate = candidate.replace(/\.$/, "").toLowerCase();
  if (normalizedHost.length > 0 && normalizedCandidate === normalizedHost) {
    return true;
  }
  if (/\.local\.?$/i.test(candidate)) return true;
  if (looksLikeIpAddress(candidate)) return true;
  return !/\s/.test(candidate) && DNS_HOSTNAME_PATTERN.test(candidate);
}

function stripBracketsAndZone(value: string): string {
  const unbracketed =
    value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  const zoneIndex = unbracketed.indexOf("%");
  return zoneIndex >= 0 ? unbracketed.slice(0, zoneIndex) : unbracketed;
}

function looksLikeIpAddress(candidate: string): boolean {
  if (isIP(stripBracketsAndZone(candidate)) !== 0) return true;
  const hostOnly = extractHostBeforePort(candidate);
  return hostOnly !== null && isIP(stripBracketsAndZone(hostOnly)) !== 0;
}

function extractHostBeforePort(candidate: string): string | null {
  const colon = candidate.lastIndexOf(":");
  if (colon <= 0) return null;
  const port = candidate.slice(colon + 1);
  if (!/^\d+$/.test(port)) return null;
  return candidate.slice(0, colon);
}

function truncateUtf16Safe(text: string, maxLength: number): string | null {
  if (text.length <= maxLength) return text;
  let end = maxLength;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const trimmed = text.slice(0, end).trimEnd();
  return trimmed.length > 0 ? trimmed : null;
}

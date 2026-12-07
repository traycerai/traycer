import fs from "node:fs";
import net from "node:net";

/**
 * When this file exists, browser.sessions TCP goes to 127.0.0.1:listenPort
 * and the TLS name stays the URL host. Absent, the dial is unchanged.
 * The forwarder at rt-probes/shared/stall-forward.py is the other end.
 */
const FORWARD_FILE =
  "/Users/hardikshingala/.traycer/epics/560d1146-fd92-4ff7-8d09-f9b189545c9a/scratch/browsers-on-mobile/rt-probes/p4/dial-forward.json";

const targets = new Set<string>();
let installed = false;

function listenPort(): number | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(FORWARD_FILE, "utf8"));
    if (typeof parsed !== "object" || parsed === null || !("listenPort" in parsed)) {
      return null;
    }
    const port = (parsed as { listenPort?: unknown }).listenPort;
    if (
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      return null;
    }
    return port;
  } catch {
    return null;
  }
}

function install(): void {
  if (installed) return;
  installed = true;
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connected(
    this: net.Socket,
    ...args: unknown[]
  ) {
    const port = listenPort();
    const first = args[0];
    if (port !== null && typeof first === "object" && first !== null) {
      const opts = first as {
        host?: unknown;
        port?: unknown;
        servername?: unknown;
      };
      if (
        typeof opts.host === "string" &&
        (typeof opts.port === "number" || typeof opts.port === "string")
      ) {
        const key = `${opts.host}:${Number(opts.port)}`;
        if (targets.has(key)) {
          args[0] = {
            ...opts,
            host: "127.0.0.1",
            port,
            servername:
              typeof opts.servername === "string" ? opts.servername : opts.host,
          };
        }
      }
    }
    return original.apply(this, args as never);
  } as typeof original;
}

/** One-line dial override. No file: the platform WebSocket, unchanged. */
export function rtProbeDial(url: string): WebSocket {
  const forward = listenPort();
  if (forward !== null) {
    const parsed = new URL(url);
    const destPort =
      parsed.port === ""
        ? parsed.protocol === "wss:"
          ? 443
          : 80
        : Number(parsed.port);
    targets.add(`${parsed.hostname}:${destPort}`);
    install();
  }
  return new WebSocket(url);
}

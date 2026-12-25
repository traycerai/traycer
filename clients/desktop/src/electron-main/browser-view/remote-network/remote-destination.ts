import { BlockList, isIP } from "node:net";
import type { LoopbackAddress } from "@traycer/protocol/host/loopback-tunnel";

/**
 * Where a remote partition's traffic may go. Chosen by main from its own
 * record of the home and the streams the home offers, never by a frame.
 *
 * - `direct`: a tab of the person's own computer. Loopback goes to the home;
 *   every other destination, the Mac's LAN included, is dialled from the Mac,
 *   as in any tab they open.
 * - `via-home`: a tab of a machine whose outgoing traffic its own gateway
 *   governs. Everything goes to the home, which looks the name up and opens
 *   the connection; nothing is dialled or looked up on the Mac. WebRTC, which
 *   asks no proxy, is closed (`web-rtc-closure.ts`).
 */
export type RemoteEgressMode = "direct" | "via-home";

export type RemoteDestination =
  /** The home computer's loopback, as the wire's address value. */
  | {
      readonly kind: "loopback";
      readonly address: LoopbackAddress;
      readonly port: number;
    }
  /** Another spelling of a loopback or unspecified address: never dialled. */
  | { readonly kind: "loopback-literal" }
  /** Anything else, by name or by address. */
  | { readonly kind: "other"; readonly host: string; readonly port: number };

/**
 * Addresses that would land on the Mac itself however they were spelled:
 * IPv4 loopback and `0.0.0.0/8`, IPv6 loopback and unspecified, and both
 * IPv4 ranges written as IPv4-mapped IPv6.
 */
const MAC_LOCAL_ADDRESSES = new BlockList();
MAC_LOCAL_ADDRESSES.addSubnet("127.0.0.0", 8, "ipv4");
MAC_LOCAL_ADDRESSES.addSubnet("0.0.0.0", 8, "ipv4");
MAC_LOCAL_ADDRESSES.addAddress("::1", "ipv6");
MAC_LOCAL_ADDRESSES.addAddress("::", "ipv6");
MAC_LOCAL_ADDRESSES.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
MAC_LOCAL_ADDRESSES.addSubnet("::ffff:0.0.0.0", 104, "ipv6");

export function isMacLocalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return MAC_LOCAL_ADDRESSES.check(address, "ipv4");
  if (family === 6) return MAC_LOCAL_ADDRESSES.check(address, "ipv6");
  return false;
}

/**
 * Reads a proxied authority (`host:port`, `[v6]:port`, or a bare host for an
 * absolute-form request) the way the browser does, then classifies it.
 * `null` for an authority that is not one.
 *
 * Loopback means the home computer: `localhost`, `*.localhost`, `127.0.0.1`
 * and `[::1]` go to the tunnel with the address value the host dials, so
 * `[::1]:5173` never lands on a server bound to `127.0.0.1:5173`. `0.0.0.0`
 * and `[::]`, which a server listening on every interface prints, go to the
 * home's `127.0.0.1` and `::1`, where that server answers. Every other
 * spelling of a Mac-local address is refused, so the Mac's own loopback is
 * never reachable from the partition.
 */
export function classifyAuthority(
  authority: string,
  defaultPort: number | null,
): RemoteDestination | null {
  const explicitPort = /:(\d{1,5})$/.exec(authority);
  if (explicitPort === null && defaultPort === null) return null;
  let url: URL;
  try {
    url = new URL(`http://${authority}`);
  } catch {
    return null;
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.host.length === 0
  ) {
    return null;
  }
  const port =
    explicitPort === null ? defaultPort : Number.parseInt(explicitPort[1], 10);
  if (port === null || port < 1 || port > 65_535) return null;
  const hostname = url.hostname.endsWith(".")
    ? url.hostname.slice(0, -1)
    : url.hostname;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return { kind: "loopback", address: "localhost", port };
  }
  if (hostname === "127.0.0.1" || hostname === "0.0.0.0") {
    return { kind: "loopback", address: "127.0.0.1", port };
  }
  if (hostname === "[::1]" || hostname === "[::]") {
    return { kind: "loopback", address: "::1", port };
  }
  const literal =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  if (isMacLocalAddress(literal)) return { kind: "loopback-literal" };
  return { kind: "other", host: literal, port };
}

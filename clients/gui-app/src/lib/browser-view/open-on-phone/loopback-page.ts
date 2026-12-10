import type { HostPageViewSupport } from "@traycer-clients/shared/platform/host-page-view";
import type { LoopbackAddress } from "@traycer/protocol/host/loopback-tunnel";

/**
 * The address family the host dials for a loopback host name, or `null` for a
 * name that is not loopback. `*.localhost` resolves as `localhost` does, and
 * an unspecified address - `0.0.0.0` or `[::]`, which a server listening on
 * every interface prints - as its own family's loopback, where that server
 * answers. `host` is a URL host as written, so IPv6 keeps its brackets.
 */
export function loopbackAddressOf(host: string): LoopbackAddress | null {
  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return "localhost";
  if (name === "127.0.0.1" || name === "0.0.0.0") return "127.0.0.1";
  if (name === "[::1]" || name === "[::]") return "::1";
  return null;
}

/**
 * Whether `url` is an http page a host serves on its own loopback that a
 * phone's view with `support` can open.
 */
export function isOpenableLoopbackPage(
  url: string,
  support: HostPageViewSupport,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    parsed.protocol === "http:" &&
    loopbackAddressOf(host) !== null &&
    (support.localhostSubdomains || !host.endsWith(".localhost"))
  );
}

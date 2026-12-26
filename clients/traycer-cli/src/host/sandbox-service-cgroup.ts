import { existsSync, readFileSync } from "node:fs";
import { platform } from "node:os";

/** The sandbox image names the host unit's cgroup here, for its root helper. */
const SANDBOX_NFT_CONFIG = "/etc/traycer-sandbox-nft.conf";

/** systemd's own test for "systemd runs this machine". */
const SYSTEMD_RUNTIME = "/run/systemd/system";

/**
 * Whether a host started by this process would run outside its service on a
 * sandbox. The sandbox's root helper opens the network only for the service's
 * cgroup, so such a host never finishes its setup. False without systemd, as
 * in a container of the sandbox image, where there is no service to start
 * instead; false on every other machine, and wherever either side cannot be
 * read.
 */
export function startsOutsideSandboxService(): boolean {
  if (platform() !== "linux" || !existsSync(SYSTEMD_RUNTIME)) return false;
  try {
    const service = /^service_cgroup=(.+)$/mu.exec(
      readFileSync(SANDBOX_NFT_CONFIG, "utf8"),
    )?.[1];
    const own = /^0::\/(.*)$/mu.exec(
      readFileSync("/proc/self/cgroup", "utf8"),
    )?.[1];
    return service !== undefined && own !== undefined && own !== service;
  } catch {
    return false;
  }
}

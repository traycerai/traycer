import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { stageFallbackHostLine } from "@/lib/sandboxes/sandbox-strings";

/**
 * The action that takes a stage off a composer, named for `hostId`, the host
 * its chip falls back to, in the words that chip uses.
 */
export function useStageFallbackHostLine(hostId: string | null): string {
  return stageFallbackHostLineIn(useHostOptions().hosts, hostId);
}

/** {@link useStageFallbackHostLine} for a caller that already lists the hosts. */
export function stageFallbackHostLineIn(
  hosts: readonly HostScopeOption[],
  hostId: string | null,
): string {
  return stageFallbackHostLine(stageFallbackHostName(hosts, hostId));
}

/** The name that line has for `hostId`; `null` when it says "another host". */
export function useStageFallbackHostName(hostId: string | null): string | null {
  return stageFallbackHostName(useHostOptions().hosts, hostId);
}

function stageFallbackHostName(
  hosts: readonly HostScopeOption[],
  hostId: string | null,
): string | null {
  const title = findHostOption(hosts, hostId)?.name ?? null;
  return title === UNNAMED_HOST_LABEL ? null : title;
}

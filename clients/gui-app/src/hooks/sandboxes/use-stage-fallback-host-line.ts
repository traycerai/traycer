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
  const host = findHostOption(hosts, hostId);
  const title = host?.name ?? null;
  return stageFallbackHostLine(title === UNNAMED_HOST_LABEL ? null : title);
}

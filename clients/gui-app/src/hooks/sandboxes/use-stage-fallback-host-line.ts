import { findHostOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { stageFallbackHostLine } from "@/lib/sandboxes/sandbox-strings";

/**
 * The action that takes a stage off a composer, named for `hostId`, the host
 * its chip falls back to, in the words that chip uses.
 */
export function useStageFallbackHostLine(hostId: string | null): string {
  return stageFallbackHostLine(useStageFallbackHostName(hostId));
}

/** The name that line has for `hostId`; `null` when it says "another host". */
export function useStageFallbackHostName(hostId: string | null): string | null {
  const { hosts } = useHostOptions();
  const title = findHostOption(hosts, hostId)?.name ?? null;
  return title === UNNAMED_HOST_LABEL ? null : title;
}

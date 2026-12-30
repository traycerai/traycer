import { useMemo } from "react";
import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { useNoOwnComputer } from "@/hooks/host/use-no-own-computer";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import {
  stageFallbackHostLine,
  USE_YOUR_OWN_COMPUTER_FREE,
} from "@/lib/sandboxes/sandbox-strings";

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

/**
 * The way forward beside `Add credits` at a short balance: the surface's own
 * fallback host, or, for a person with no computer to fall back to, connecting
 * theirs. The stage and the draft stay while they do. `null` on a surface that
 * offers no other host.
 */
export function useNoCreditsFallback(
  onChooseAnotherHost: (() => void) | null | undefined,
  chooseAnotherHostLabel: string,
): { readonly label: string; readonly onAction: () => void } | null {
  const noOwnComputer = useNoOwnComputer();
  const openConnectComputer = useOpenConnectComputer();
  return useMemo(() => {
    if (!onChooseAnotherHost) return null;
    return noOwnComputer
      ? { label: USE_YOUR_OWN_COMPUTER_FREE, onAction: openConnectComputer }
      : { label: chooseAnotherHostLabel, onAction: onChooseAnotherHost };
  }, [
    chooseAnotherHostLabel,
    noOwnComputer,
    onChooseAnotherHost,
    openConnectComputer,
  ]);
}

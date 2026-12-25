import { useEffect, useEffectEvent } from "react";
import type { ProfileDropdownUsagePresentation } from "@/components/providers/profile-dropdown-usage";

/**
 * Opening a list of accounts asks its computer for any usage it has not
 * answered about lately, as the usage popover does. The background poll covers
 * only the computer serving the app, so a list for another computer would
 * otherwise keep showing whatever was last read there.
 */
export function useReadUsageOnOpen(
  open: boolean,
  usage: ProfileDropdownUsagePresentation | null,
): void {
  const readable =
    usage === null || !usage.isHostReady
      ? []
      : [...usage.entries.values()].filter((entry) => entry.fetchEligible);
  const readAll = useEffectEvent(() => {
    for (const entry of readable) void entry.ensureFresh();
  });
  // Accounts can become readable after the list opens, once the computer
  // connects or its sign-ins load.
  const readableAccounts = JSON.stringify(
    readable.map((entry) => entry.profileId),
  );
  useEffect(() => {
    if (open) readAll();
  }, [open, readableAccounts]);
}

import type { ReactNode } from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { profileDisplayLabel } from "@/components/providers/provider-profile-model";
import type { ProfileDropdownUsageEntry } from "@/components/providers/profile-dropdown-usage";

export function ProfileUsageSignInMenuItem({
  profile,
  entry,
  isHostReady,
}: {
  readonly profile: ProviderProfile;
  readonly entry: ProfileDropdownUsageEntry | undefined;
  readonly isHostReady: boolean;
}): ReactNode {
  if (entry?.requiresSignIn !== true) return null;
  return (
    <DropdownMenuItem
      aria-label={`Sign in to see usage for ${profileDisplayLabel(profile)}`}
      disabled={!isHostReady || entry.onSignIn === undefined}
      onSelect={() => entry.onSignIn?.()}
    >
      Sign in to see usage
    </DropdownMenuItem>
  );
}

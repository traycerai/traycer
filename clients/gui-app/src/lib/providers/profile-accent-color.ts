import { deriveProfileAccentColor } from "@traycer/protocol/host/provider-profile-accent-color";

/**
 * The color a profile is drawn in. An older computer, or a profile that was
 * since removed, can name none.
 */
export function resolveProfileAccentColor(
  profileId: string,
  accentColor: string | null,
): string {
  return accentColor ?? deriveProfileAccentColor(profileId);
}

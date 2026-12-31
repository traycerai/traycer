import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  providerProfileAccentColorSchema,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";

/**
 * The colours of provider profiles, shared by the clients, `traycer-host` and
 * `authn-v3` so that one environment profile looks the same on every surface.
 */

/** A palette colour fixed by `seed` (FNV-1a 32-bit), for a profile with none saved. */
export function deriveProfileAccentColor(
  seed: string,
): ProviderProfileAccentColor {
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const index = (hash >>> 0) % PROVIDER_PROFILE_ACCENT_COLORS.length;
  return (
    PROVIDER_PROFILE_ACCENT_COLORS[index] ?? PROVIDER_PROFILE_ACCENT_COLORS[0]
  );
}

/**
 * The one colour of an environment profile. `savedColor` is its item's `color`;
 * without a usable one, its id decides, never what a computer keeps.
 */
export function environmentProfileAccentColor(
  profileId: string,
  savedColor: string | null,
): ProviderProfileAccentColor {
  return (
    providerProfileAccentColorSchema.safeParse(savedColor).data ??
    deriveProfileAccentColor(profileId)
  );
}

/**
 * The colour a new profile gets beside others showing `shownColors`: the first
 * in palette order that the fewest of them show, so a full palette starts over.
 */
export function nextProfileAccentColor(
  shownColors: readonly string[],
): ProviderProfileAccentColor {
  const timesShown = (color: string): number =>
    shownColors.filter((shown) => shown === color).length;
  return PROVIDER_PROFILE_ACCENT_COLORS.reduce((best, color) =>
    timesShown(color) < timesShown(best) ? color : best,
  );
}

import type { ProviderId } from "@traycer/protocol/host/provider-schemas";

/**
 * Both CLI flows accept pasted codes. Only the desktop command opens its
 * own browser and listens for Google on localhost. Legacy ACP sign-ins can
 * also have a localhost redirect, but do not accept codes.
 */
export function antigravityOpenedBrowser(
  providerId: ProviderId,
  acceptsCode: boolean,
  url: string | null,
): boolean {
  if (providerId !== "antigravity" || !acceptsCode || !url) return false;
  try {
    const consent = new URL(url);
    return (
      consent.origin === "https://accounts.google.com" &&
      /^http:\/\/localhost:\d+\/auth\/callback$/.test(
        consent.searchParams.get("redirect_uri") ?? "",
      )
    );
  } catch {
    return false;
  }
}

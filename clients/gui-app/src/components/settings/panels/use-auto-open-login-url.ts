import { antigravityOpenedBrowser } from "@traycer-clients/shared/providers/antigravity-login";
import { useEffect, useRef } from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { shouldAutoOpenLoginUrl } from "@/components/providers/provider-signin-availability";

/** Label for the waiting-step browser button: "again" only after we opened it. */
export function openBrowserLabel(autoOpen: boolean): string {
  return autoOpen ? "Open browser again" : "Open browser";
}

/**
 * Opens `loginUrl` once per URL when the GUI is the side that should open
 * the browser. An AGY desktop attempt already opened its own consent tab.
 */
export function useAutoOpenLoginUrl({
  isLocalHost,
  loginCapability,
  loginUrl,
  codePaste,
  onOpen,
}: {
  readonly isLocalHost: boolean;
  readonly loginCapability: ProviderCliState["loginCapability"] | undefined;
  readonly loginUrl: string | null;
  readonly codePaste: {
    readonly providerId: ProviderCliState["providerId"];
    readonly enabled: boolean;
  };
  readonly onOpen: (url: string) => void;
}): {
  readonly autoOpen: boolean;
  readonly antigravityCode: "fallback" | "required" | null;
} {
  const openedByCli = antigravityOpenedBrowser(
    codePaste.providerId,
    codePaste.enabled,
    loginUrl,
  );
  const autoOpen =
    !(isLocalHost && openedByCli) &&
    shouldAutoOpenLoginUrl(isLocalHost, loginCapability);
  const openedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autoOpen || loginUrl === null) return;
    if (openedUrlRef.current === loginUrl) return;
    openedUrlRef.current = loginUrl;
    onOpen(loginUrl);
  }, [autoOpen, loginUrl, onOpen]);
  if (openedByCli) return { autoOpen, antigravityCode: "fallback" };
  return {
    autoOpen,
    antigravityCode:
      codePaste.enabled && codePaste.providerId === "antigravity"
        ? "required"
        : null,
  };
}

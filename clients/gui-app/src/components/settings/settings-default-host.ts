import { createContext, useContext, useMemo } from "react";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";

interface SettingsPageHost {
  readonly hostId: string | null;
}

export const SettingsDefaultHost = createContext<SettingsPageHost | null>(null);

/**
 * The page's host is the computer that serves the app, for as long as
 * Settings is open: when the app moves to another computer, or to Traycer
 * cloud, the page stays and reads the one that serves now.
 */
export function useOpenSettingsHost(): SettingsPageHost {
  const hostId = useEffectiveHostId();
  const parent = useContext(SettingsDefaultHost);
  const local = useMemo(() => ({ hostId }), [hostId]);
  return parent ?? local;
}

export function useSettingsDefaultHostId(
  effectiveHostId: string | null,
): string | null {
  const page = useContext(SettingsDefaultHost);
  return page === null ? effectiveHostId : page.hostId;
}

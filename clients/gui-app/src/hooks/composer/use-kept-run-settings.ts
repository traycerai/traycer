import { useState } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What a New bot box starts from: `own`, the settings last used on its
 * computer or, on a computer with none, those of the computer the box was on
 * before. Kept for as long as the box is mounted, for one account.
 */
export function useKeptRunSettings(
  own: ChatRunSettings | null,
): ChatRunSettings | null {
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const [kept, setKept] = useState({ accountId, settings: own });
  const settings = own ?? (kept.accountId === accountId ? kept.settings : null);
  if (kept.accountId !== accountId || kept.settings !== settings)
    setKept({ accountId, settings });
  return settings;
}

import { useLayoutEffect } from "react";
import { useSettingsPresence } from "@/hooks/settings/use-settings-presence";
import { useSettingsTabVisible } from "@/hooks/settings/use-settings-tab-visible";
import { useOffersBehindSettings } from "@/lib/toast/offers-behind-settings";

export function OffersBehindSettingsBridge(): null {
  const shown = useSettingsPresence() === "shown";
  const tabVisible = useSettingsTabVisible();
  const behind = shown || tabVisible;
  useLayoutEffect(() => {
    useOffersBehindSettings.setState({ behind });
    return () => useOffersBehindSettings.setState({ behind: false });
  }, [behind]);
  return null;
}

import { createContext, use } from "react";
import type { SettingsPresence } from "@/hooks/settings/use-settings-presence";

/** A test page's "Settings is open" switch, in place of the router's. */
export const SettingsOpenContext = createContext<boolean | "behind">(true);

export function useSettingsPresence(): SettingsPresence {
  const now: unknown = use(SettingsOpenContext);
  if (now === "behind") return "behind";
  return now ? "shown" : "closed";
}

import { Pause, Play } from "lucide-react";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import type { ServiceRowAction } from "./service-row";

export function servicePauseAction(
  name: string,
  pause: ServicePause | null,
  busy: boolean,
): ServiceRowAction | null {
  if (!pause?.toggle) return null;
  return {
    icon: pause.paused ? Play : Pause,
    label: pause.paused ? `Resume in ${name}` : `Pause in ${name}`,
    external: false,
    destructive: false,
    disabled: busy,
    onSelect: pause.toggle,
  };
}

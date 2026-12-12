import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useListedTask } from "./listed-task";
import { factoryOfferApplies } from "./new-conversation-actions";

/**
 * Whether the open task offers "Make this task a factory": it is listed, can
 * become one, and its host can make it one.
 */
export function useFactoryOfferShown(): boolean {
  const handle = useOpenEpicHandle();
  const { row } = useListedTask(handle.epicId);
  const hostCanMake = useHostSupportsMethod(handle.hostId, "epic.setTaskKind");
  return row !== null && hostCanMake && factoryOfferApplies(row);
}

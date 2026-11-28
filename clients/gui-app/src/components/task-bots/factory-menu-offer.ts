import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useListedTask } from "./listed-task";
import { factoryOfferApplies } from "./new-conversation-actions";

/** What the task's More menu offers for the task whose session it is in. */
export type FactoryMenuOffer = "make" | "change";

/**
 * "Make" for a task the factory offer applies to, "change" (its contact) for
 * a factory, and null where neither applies or the task's computer cannot
 * write either.
 */
export function useFactoryMenuOffer(): FactoryMenuOffer | null {
  const handle = useOpenEpicHandle();
  const row = useListedTask(handle.epicId);
  const hostCanMake = useHostSupportsMethod(handle.hostId, "epic.setTaskKind");
  if (row === null || !hostCanMake) return null;
  if (row.kind === "factory") return "change";
  return factoryOfferApplies(row) ? "make" : null;
}

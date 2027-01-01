import type { NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";

type NewTaskHost = Pick<NewBotHostAnswer, "hostId" | "tier"> &
  Partial<Pick<NewBotHostAnswer, "foreignHostId">>;
type NewTaskHostReader = (stagedAhead: boolean) => NewTaskHost;

let installed: NewTaskHostReader | null = null;

/**
 * Set by the app as it loads. The draft stores read the host through here, so
 * that they don't import the host runtime the facts come from.
 */
export function installNewTaskHostReader(reader: NewTaskHostReader): void {
  installed = reader;
}

/** The host a new task starts on; the serving computer until installed. */
export function readInstalledNewTaskHost(stagedAhead: boolean): NewTaskHost {
  if (installed !== null) return installed(stagedAhead);
  const hostId = servingComputerHostIdOf(useSelectionAuthorityStore.getState());
  return { hostId, tier: hostId === null ? null : "effective" };
}

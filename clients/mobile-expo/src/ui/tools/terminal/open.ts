import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { recordSetupTerminal } from "@/stores/worktree/setup-terminals";
import type { ComputerClient, Task } from "../../../client";
import { toast } from "../../parts";
import type { Navigator } from "../../shell/navigator";
import { startSignIn } from "./origins";
import { openTerminal, type TerminalTarget } from "./TerminalScreen";

/** The shell that prepares a worktree. */
export function openSetupTerminal(
  navigator: Navigator,
  computer: ComputerClient,
  task: Task,
  { hostId, terminalId, title }: Omit<TerminalTarget, "durable">,
) {
  recordSetupTerminal({ hostId, sessionId: terminalId });
  openTerminal(navigator, computer, task, {
    hostId,
    terminalId,
    title,
    durable: false,
  });
}

/** Signs in to a provider whose sign-in needs a terminal. */
export async function openSignInTerminal(
  navigator: Navigator,
  computer: ComputerClient,
  task: Task | null,
  hostId: string,
  providerId: ProviderId,
) {
  try {
    const target = await startSignIn(computer, task, hostId, providerId);
    openTerminal(navigator, computer, task, target);
  } catch {
    toast({ tone: "error", message: "Couldn’t open a sign-in terminal." });
  }
}

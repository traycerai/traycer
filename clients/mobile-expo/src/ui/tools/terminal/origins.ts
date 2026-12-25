import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import {
  providerLoginTerminalProviderId,
  recordProviderLoginTerminal,
} from "@/stores/providers/provider-login-terminals";
import { isSetupTerminal } from "@/stores/worktree/setup-terminals";
import type { ComputerClient, Task } from "../../../client";
import { call, scopeOf } from "./authority";
import { remoteOf } from "./computers";
import { likelyGrid } from "./session";
import type { TerminalTarget } from "./TerminalScreen";

/**
 * The computer starts setup and sign-in terminals itself, and its list doesn't
 * say which ones they are, so each is remembered where the app first meets it.
 */
export type Origin =
  | { kind: "setup" }
  | { kind: "sign-in"; providerId: ProviderId }
  | null;

export function originOf(hostId: string, terminalId: string): Origin {
  const providerId = providerLoginTerminalProviderId(hostId, terminalId);
  if (providerId !== null) return { kind: "sign-in", providerId };
  return isSetupTerminal(hostId, terminalId) ? { kind: "setup" } : null;
}

/** A new terminal running the provider's own sign-in. It ends the last one. */
export async function startSignIn(
  computer: ComputerClient,
  task: Task | null,
  hostId: string,
  providerId: ProviderId,
): Promise<TerminalTarget> {
  const { sessionId } = await call(
    await remoteOf(computer, hostId),
    "providers.startTerminalLogin",
    {
      providerId,
      scope: scopeOf(task),
      ...likelyGrid(),
    },
  );
  recordProviderLoginTerminal({ hostId, sessionId, providerId });
  return {
    hostId,
    terminalId: sessionId,
    durable: false,
    title: `${PROVIDER_DISPLAY_NAMES[providerId]} sign-in`,
  };
}

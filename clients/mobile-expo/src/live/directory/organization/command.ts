import type { OrganizationAction } from "@traycer/protocol/host/organization/contracts";
import type { ComputerClient } from "../../../client";
import { accountPeer, call, mayRetry, messageOf } from "../rpc";
import { organizationView } from "./view";

const COMMAND = "organization.command";

/** Sends one edit. It settles once the edit is taken, before it is saved. */
export async function sendCommand(
  computer: ComputerClient,
  commandId: string,
  action: OrganizationAction,
): Promise<void> {
  organizationView(computer).sending(commandId);
  await call(
    accountPeer(computer, COMMAND),
    COMMAND,
    { commandId, action },
    null,
  );
}

/** What to tell the person about an edit that was not taken. */
export function commandError(error: unknown): Error {
  return new Error(
    mayRetry(error, COMMAND)
      ? "Couldn’t save the change. Try again."
      : messageOf(error),
  );
}

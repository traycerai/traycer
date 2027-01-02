import { meetsTeamCustodyFloor } from "@traycer-clients/shared/host-update/team-custody-floor";
import { HOST_STORE_FORMAT_REFUSAL_MESSAGE } from "@traycer-clients/shared/host-update/store-format-refusal-copy";
import { CLI_ERROR_CODES, cliError, CliError } from "../runner/errors";

// Consent to unreadable chat stores cannot authorize a host that may
// delete the team's credential. This floor also applies to relaunches.
export async function assertTeamCustodyFloor(
  hostHome: string,
  target: { readonly executablePath: string } | "installed" | null,
): Promise<void> {
  if (await meetsTeamCustodyFloor(hostHome, target)) return;
  refuseTeamCustodyFloor();
}

export function refuseTeamCustodyFloor(): never {
  throw cliError({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    message: HOST_STORE_FORMAT_REFUSAL_MESSAGE,
    details: { verdict: "team-custody" },
    exitCode: 1,
  });
}

export function isStoreFormatFloorRefusal(cause: unknown): boolean {
  return (
    cause instanceof CliError &&
    cause.code === CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR
  );
}

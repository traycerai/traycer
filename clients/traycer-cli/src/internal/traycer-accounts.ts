import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { TraycerProfileScope } from "@traycer/protocol/host/traycer-account-profile";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { resolveHostAuth } from "./host-auth";
import { resolveEndpoint } from "./host-rpc";
import { isManagedSignIn } from "./managed-host-auth";
import { readTaskCloud, readTaskHosts } from "./task-placement";

/** Who can pay for a Traycer chat, named as the app names them. */
export interface NamedTraycerAccount {
  readonly account: AccountContext;
  readonly label: string;
}

/** A computer that is still learning whose it is. */
export function payersNotKnownYet() {
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message:
      "traycer: that computer can't tell yet who can pay for Traycer on it. Try again in a moment.",
    details: null,
    exitCode: 1,
  });
}

/**
 * Who can pay for Traycer on this computer: the signed-in person's accounts,
 * or the team that owns it. `null` on a managed sign-in, which has no person
 * whose teams could be read.
 */
export async function readTraycerAccounts(
  scope: TraycerProfileScope,
): Promise<readonly NamedTraycerAccount[] | null> {
  const auth = isManagedSignIn() ? null : await resolveHostAuth("required");
  if (auth === null) return null;
  const cloud = await readTaskCloud(auth);
  const teams = cloud.user.teamSubscriptions.map(
    ({ team }): NamedTraycerAccount => ({
      account: { type: "TEAM", teamId: team.id },
      label: team.slug,
    }),
  );
  if (scope === "personal-and-seats")
    return [{ account: { type: "PERSONAL" }, label: "Personal" }, ...teams];
  const { hostId } = await resolveEndpoint();
  const found = (await readTaskHosts(cloud)).lookup(hostId);
  const owner = found.kind === "present" ? found.row.owner : null;
  if (owner?.kind !== "team") throw payersNotKnownYet();
  return [
    teams.find(
      ({ account }) => account.type === "TEAM" && account.teamId === owner.id,
    ) ?? { account: { type: "TEAM", teamId: owner.id }, label: "Team" },
  ];
}

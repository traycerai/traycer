import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  attachTaskEnvironmentViaHttp,
  type TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { epicShareRefusalFromErrorCode } from "@traycer/protocol/host/epic/share-refusal";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { fleetOf } from "../../settings/machine/fleet";
import { Refusal } from "../writes";

const FAILED = "Couldn’t continue on the team host.";
const REFUSED = "Ask the task’s owner to continue it on a team host.";
const SAID: Readonly<
  Record<Exclude<TaskEnvironmentAttachmentResult["kind"], "ok">, string>
> = {
  unauthorized: "Sign in again to continue on the team host.",
  forbidden: REFUSED,
  team_plan_required:
    "This team needs the Sync plan before it can share tasks.",
  refused: FAILED,
  no_response: FAILED,
};

/**
 * Lets a team's computers open the task, before a chat of it continues on one
 * of them. `own` is a computer no team owns: it readies the task, which may
 * still be on its way to the cloud, and the person's own sign-in attaches it.
 */
export async function attachToTeam(
  computer: ComputerClient,
  own: ComputerClient | null,
  taskId: string,
  teamId: string,
): Promise<void> {
  const account = computer.accountReads;
  if (account === undefined || !own?.remote)
    throw new Refusal(
      "Open this task on your own computer to continue it on a team host.",
    );
  try {
    await request(own.remote, "epic.attachEnvironment", { epicId: taskId });
  } catch (error) {
    // A computer from before teams could be attached forks as it always has.
    if (isUnsupported(error)) return;
    throw new Refusal(prepareText(error));
  }
  const environments = await fleetOf(computer)
    .environments.value()
    .catch(() => []);
  const environment = environments.find(
    ({ ownerKind, ownerId }) =>
      ownerKind === "organization" && ownerId === teamId,
  );
  if (environment === undefined) throw new Refusal(FAILED);
  const proxy = await account.server.proxyToken().catch(() => {
    throw new Refusal(FAILED);
  });
  // Read last: a sign-out while the rest was asked must stop it.
  const bearer = account.signal.aborted ? null : account.bearer();
  if (bearer === null) throw new Refusal(SAID.unauthorized);
  const { kind } = await attachTaskEnvironmentViaHttp(
    account.server.baseUrl,
    bearer,
    proxy,
    fetchEnvironmentTransport,
    { taskId, environmentId: environment.environmentId },
  );
  if (kind !== "ok") throw new Refusal(SAID[kind]);
}

function isUnsupported(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.code !== "E_COMPUTER_NEEDED" &&
    isUnservedMethodCode(error.code)
  );
}

function prepareText(error: unknown): string {
  if (!(error instanceof HostRpcError)) return FAILED;
  if (error.code === "FORBIDDEN") return REFUSED;
  return epicShareRefusalFromErrorCode(error.code)?.kind === "promotion-pending"
    ? "This task is still being set up. Fork again in a moment."
    : FAILED;
}

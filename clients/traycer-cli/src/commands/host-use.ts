import type { Environment } from "../runner/environment";
import { environmentKeySchema } from "@traycer/protocol/environment/directory";
import { readHostOwnershipViaHttp } from "@traycer-clients/shared/host-client/host-ownership";
import { resolveEndpoint } from "../internal/host-rpc";
import { readSignInEnvironments } from "../internal/sign-in-environments";
import {
  denied,
  missing,
  openDirectory,
  resolveEnvironment,
  unavailable,
  type EnvironmentSession,
} from "../internal/environment-directory";
import { TeamGivePending, useInstalledHostTeam } from "../host/install-auth";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { CommandFn } from "../runner/runner";

async function installedComputer(session: EnvironmentSession) {
  const { hostId } = await resolveEndpoint();
  const { cloud } = session;
  const token = cloud.bearer.getBearerToken();
  if (!token || !cloud.onOriginSignIn()) throw denied();
  const result = await readHostOwnershipViaHttp(
    cloud.authnBaseUrl,
    token,
    hostId,
  );
  if (!cloud.onOriginSignIn() || result.kind === "unauthorized") throw denied();
  if (result.kind === "network-error") throw unavailable();
  if (result.kind !== "ok") throw missing();
  const { host } = result;
  if (host.kind === "sandbox") throw denied();
  const from =
    host.environmentId ??
    (host.owner.kind === "user" && host.owner.id === session.personId
      ? session.rows.find(
          (row) => row.owner.kind === "personal" && row.entry?.isDefault,
        )?.environmentId
      : null);
  if (!from) throw missing();
  return { hostId, from };
}

async function previewNamedMove(selector: string) {
  const signedIn = await readSignInEnvironments(denied);
  const exact = signedIn.environments.find(
    (row) => row.environmentId === selector,
  );
  if (exact?.ownerKind === "organization" && !exact.named) return null;
  if (!exact && !selector.includes(" / ")) throw missing();
  const session = await openDirectory();
  if (signedIn.userId !== session.personId || session.actingAs !== null)
    throw denied();
  return previewInstalledMove(session, selector, null);
}

export async function previewInstalledMove(
  session: EnvironmentSession,
  selector: string,
  freshInstall: Environment | null,
) {
  const destination = resolveEnvironment(session, selector);
  if (!destination.capabilities.includes("moveComputerIn")) throw denied();
  const { hostId, from } = await installedComputer(session);
  const { move } = await import("./environment-move");
  return move(
    session,
    {
      kind: "move",
      resource: "host",
      host: null,
      id: hostId,
      from,
      to: destination.environmentId,
    },
    freshInstall,
  );
}

export function buildHostUseCommand(team: string): CommandFn {
  return async (ctx) => {
    if (environmentKeySchema.safeParse(team).success || team.includes(" / ")) {
      const preview = await previewNamedMove(team);
      if (preview) return preview;
    }
    let binding: EnvironmentHostBinding;
    try {
      binding = await useInstalledHostTeam(team, ctx.progress);
    } catch (error) {
      if (!(error instanceof TeamGivePending)) throw error;
      return {
        data: { binding: null, recoveryPending: true },
        human: `This computer belongs to ${error.label}.\n${error.message}`,
        exitCode: 0,
      };
    }
    return {
      data: { binding },
      human: `This computer belongs to ${binding.environment.label}.`,
      exitCode: 0,
    };
  };
}

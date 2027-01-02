import { hostIdentityMayExist } from "../host/install-auth";
import { teamUseCommand } from "../host/team-install-token";
import type { Environment } from "../runner/environment";
import { cliError, CLI_ERROR_CODES } from "../runner/errors";
import { dispatchScoped } from "@traycer/protocol/environment/compatibility";
import { mintTeamComputerInstallTokenViaHttp } from "@traycer-clients/shared/host-client/team-computer-install";
import { storedCredentialRejectedCliError } from "../internal/host-door-words";
import {
  parseScopedMethods,
  SCOPED_METHODS_RESPONSE_HEADER,
} from "@traycer/protocol/auth/user-record-negotiation";
import {
  discover,
  openDirectory,
  requireMethod,
  resolveEnvironment,
  unsupported,
  denied,
  missing,
  unavailable,
} from "../internal/environment-directory";
export async function installTarget(
  selector: string,
  environment: Environment,
) {
  const session = await openDirectory();
  if (!session.rows.some((row) => row.environmentId === selector))
    await discover(session);
  const row = resolveEnvironment(session, selector);
  if (
    session.actingAs !== null ||
    !row.capabilities.includes("installComputer")
  )
    throw denied();
  if (!row.entry) throw denied();
  if (await hostIdentityMayExist(environment)) {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "This computer is already registered. Run `" +
        teamUseCommand(row.environmentId) +
        "` on this computer.",
      details: null,
      exitCode: 1,
    });
  }
  if (row.owner.kind === "personal") {
    if (
      row.owner.userId !== session.personId ||
      !row.capabilities.includes("moveComputerIn")
    )
      throw denied();
    for (const method of [
      "scoped.host.directory",
      "scoped.host.plan",
      "scoped.host.accept",
      "scoped.host.settle",
    ] as const)
      requireMethod(session, method);
    return {
      label: row.label,
      environmentId: row.environmentId,
      token: null,
      session,
    };
  }
  requireMethod(session, "scoped.host.install");
  await requireTeamRedeemer(session.cloud.authnBaseUrl);
  const bearer = session.cloud.bearer.getBearerToken();
  if (!bearer || !session.cloud.onOriginSignIn())
    throw storedCredentialRejectedCliError();
  const minted = await mintTeamComputerInstallTokenViaHttp(
    session.cloud.authnBaseUrl,
    bearer,
    row.environmentId,
  );
  if (!session.cloud.onOriginSignIn() || minted.kind === "unauthorized")
    throw storedCredentialRejectedCliError();
  if (minted.kind === "refused") {
    if (minted.status === 404) throw missing();
    if (minted.status === 403) throw denied();
  }
  if (minted.kind !== "ok" || minted.expiresAt <= Date.now())
    throw unavailable();
  return {
    label: row.label,
    environmentId: row.environmentId,
    token: minted.token,
  };
}

/** Redemption is a separate, signed-out receiver even on a signed-in install. */
async function requireTeamRedeemer(authnBaseUrl: string) {
  const response = await fetch(
    new URL(
      "api/v3/hosts/team-install",
      authnBaseUrl.endsWith("/") ? authnBaseUrl : authnBaseUrl + "/",
    ),
    {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    },
  ).catch(() => {
    throw unavailable();
  });
  await response.body?.cancel();
  if (!response.ok) throw unsupported("scoped.host.redeem");
  const methods = parseScopedMethods(
    response.headers.get(SCOPED_METHODS_RESPONSE_HEADER),
  );
  if (dispatchScoped("scoped.host.redeem", methods, "", () => true) !== true)
    throw unsupported("scoped.host.redeem");
}

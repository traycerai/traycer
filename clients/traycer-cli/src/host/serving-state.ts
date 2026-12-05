import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { HostPidMetadata } from "./pid-metadata";
import { hostHomeDir } from "../store/paths";
import type { Environment } from "../runner/environment";
import { matchLiveProcessStartIdentity } from "../store/process-identity";

export type ServingState =
  | {
      readonly state: "serving";
      readonly authorizationRefused: "team" | "personal" | null;
    }
  | {
      readonly state: "not_serving";
      readonly reason: "owner_change" | "owner_unconfirmed" | "restarting";
      readonly since: string;
    };

export async function readServingState(
  environment: Environment,
  host: HostPidMetadata | null,
): Promise<ServingState | null> {
  if (
    host === null ||
    !isProcessStartIdentity(host.processStartIdentity) ||
    matchLiveProcessStartIdentity(host.pid, host.processStartIdentity) !==
      "same"
  )
    return null;
  try {
    const data: unknown = JSON.parse(
      await readFile(
        join(hostHomeDir(environment), "serving-state.json"),
        "utf8",
      ),
    );
    if (
      matchLiveProcessStartIdentity(host.pid, host.processStartIdentity) !==
      "same"
    )
      return null;
    if (
      typeof data !== "object" ||
      data === null ||
      !("version" in data) ||
      data.version !== 1 ||
      !("pid" in data) ||
      data.pid !== host.pid ||
      !("processStartIdentity" in data) ||
      data.processStartIdentity !== host.processStartIdentity ||
      !("state" in data)
    )
      return null;
    if (
      !("reason" in data) ||
      !("since" in data) ||
      typeof data.since !== "string" ||
      !Number.isFinite(Date.parse(data.since))
    )
      return null;
    if (
      data.state === "serving" &&
      (data.reason === null ||
        data.reason === "team_authorization_refused" ||
        data.reason === "personal_authorization_refused")
    )
      if (
        data.reason !== null &&
        (!("validUntil" in data) ||
          typeof data.validUntil !== "string" ||
          !Number.isFinite(Date.parse(data.validUntil)) ||
          // Personal delegated bearers stop being served ten seconds before exp.
          Date.parse(data.validUntil) -
            (data.reason === "personal_authorization_refused" ? 10_000 : 0) <=
            Date.now())
      )
        return null;
    if (
      data.state === "serving" &&
      (data.reason === null ||
        data.reason === "team_authorization_refused" ||
        data.reason === "personal_authorization_refused")
    )
      return {
        state: "serving",
        authorizationRefused:
          data.reason === "team_authorization_refused"
            ? "team"
            : data.reason === "personal_authorization_refused"
              ? "personal"
              : null,
      };
    if (
      data.state !== "not_serving" ||
      (data.reason !== "owner_change" &&
        data.reason !== "owner_unconfirmed" &&
        data.reason !== "restarting")
    )
      return null;
    return { state: "not_serving", reason: data.reason, since: data.since };
  } catch {
    return null;
  }
}

export function servingStateMessage(
  state: Extract<ServingState, { state: "not_serving" }>,
): string {
  const since = new Date(state.since).toLocaleString();
  switch (state.reason) {
    case "owner_change":
      return `This computer has not been serving since ${since} while it changes owners. Check again shortly.`;
    case "owner_unconfirmed":
      return `This computer has not been serving since ${since} because its owner could not be confirmed. Check this computer in the app, then run \`traycer host restart\`.`;
    case "restarting":
      return `This computer has not been serving since ${since} because it is restarting. Check again shortly.`;
  }
}

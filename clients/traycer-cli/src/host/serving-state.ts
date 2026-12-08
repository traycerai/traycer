import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { HostPidMetadata } from "./pid-metadata";
import { hostHomeDir } from "../store/paths";
import type { Environment } from "../runner/environment";
import { matchLiveProcessStartIdentity } from "../store/process-identity";
import { isErrnoException } from "../runner/errors";

// `null` from the reader means the running host has published no record at
// all - what every host older than the record does - so the caller says
// nothing new. `unknown` means a record is there for that process and cannot
// be trusted.
export type ServingState =
  | { readonly state: "unknown" }
  | {
      readonly state: "serving";
      readonly authorizationRefused: "team" | "personal" | null;
    }
  | {
      readonly state: "not_serving";
      readonly reason:
        | "owner_change"
        | "owner_unconfirmed"
        | "restarting"
        | "previous_account_settings";
      readonly since: string;
    };

const UNKNOWN: ServingState = { state: "unknown" };

export async function readServingState(
  environment: Environment,
  host: HostPidMetadata | null,
): Promise<ServingState | null> {
  if (host === null || !isProcessStartIdentity(host.processStartIdentity))
    return null;
  let contents: string;
  try {
    contents = await readFile(
      join(
        hostHomeDir(environment),
        `serving-state.${host.pid}.${createHash("sha256").update(host.processStartIdentity).digest("hex")}.json`,
      ),
      "utf8",
    );
  } catch (cause) {
    return isErrnoException(cause) && cause.code === "ENOENT" ? null : UNKNOWN;
  }
  // Checked after the read: a record read from a process that has since gone
  // is not this host's word.
  if (
    matchLiveProcessStartIdentity(host.pid, host.processStartIdentity) !==
    "same"
  )
    return UNKNOWN;
  let data: unknown;
  try {
    data = JSON.parse(contents);
  } catch {
    return UNKNOWN;
  }
  if (
    typeof data !== "object" ||
    data === null ||
    !("version" in data) ||
    data.version !== 1 ||
    !("pid" in data) ||
    data.pid !== host.pid ||
    !("processStartIdentity" in data) ||
    data.processStartIdentity !== host.processStartIdentity ||
    !("state" in data) ||
    !("reason" in data) ||
    !("since" in data) ||
    typeof data.since !== "string" ||
    !Number.isFinite(Date.parse(data.since))
  )
    return UNKNOWN;
  if (
    data.state === "serving" &&
    (data.reason === null ||
      data.reason === "team_authorization_refused" ||
      data.reason === "personal_authorization_refused")
  ) {
    if (
      data.reason !== null &&
      (!("validUntil" in data) ||
        typeof data.validUntil !== "string" ||
        !Number.isFinite(Date.parse(data.validUntil)) ||
        Date.parse(data.validUntil) <= Date.now())
    )
      return UNKNOWN;
    return {
      state: "serving",
      authorizationRefused:
        data.reason === "team_authorization_refused"
          ? "team"
          : data.reason === "personal_authorization_refused"
            ? "personal"
            : null,
    };
  }
  if (
    data.state !== "not_serving" ||
    (data.reason !== "owner_change" &&
      data.reason !== "owner_unconfirmed" &&
      data.reason !== "restarting" &&
      data.reason !== "previous_account_settings")
  )
    return UNKNOWN;
  return { state: "not_serving", reason: data.reason, since: data.since };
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
    case "previous_account_settings":
      return `This computer has not been serving since ${since} because the previous account's settings are still here. Remove them in the app, or run \`traycer host remove-previous\`.`;
  }
}

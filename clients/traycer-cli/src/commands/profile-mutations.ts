import { createInterface } from "node:readline/promises";
import { localSignInLabel } from "@traycer/protocol/host/agent/gui/profile-label";
import type {
  ProviderId,
  ProviderProfileActionV22,
} from "@traycer/protocol/host/provider-schemas";
import {
  nameProfileRecordViaHttp,
  PROFILE_RECORD_FAILURE_COPY,
  removeProfileRecordViaHttp,
  type ProfileRecordActionFailure,
} from "@traycer-clients/shared/host-client/profile-record-actions";
import { setProfileRecordEnabledViaHttp } from "@traycer-clients/shared/host-client/provider-profile-enablement";
import { GUI_HARNESS_BY_PROVIDER_ID } from "@traycer-clients/shared/providers/provider-harness-ids";
import { profilePersonActionCopy } from "@traycer-clients/shared/providers/profile-person-action-copy";
import { resolveHostAuth, type HostAuth } from "../internal/host-auth";
import {
  signedOutCliError,
  storedCredentialRejectedCliError,
} from "../internal/host-door-words";
import { handSaveToRunningHost } from "../internal/config-host-write";
import {
  type callHostRpcWithDispatch,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "../internal/host-rpc";
import {
  describeProvider,
  isAmbientProfileId,
  type LocalProfileBinding,
  parseProfileArgument,
  parseProviderArgument,
  printable,
  readListedProfile,
} from "../internal/profile-target";
import {
  askWithStoredSignIn,
  readSignInEnvironmentLabel,
} from "../internal/sign-in-environments";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import type { CommandFn } from "../runner/runner";

/**
 * Earlier minors strip unknown fields. The action requires 2.1 to avoid
 * enabling the provider by mistake, and a local binding guard requires 2.3.
 */
async function applyProfileAction(
  request: typeof callHostRpcWithDispatch,
  binding: LocalProfileBinding | null,
  providerId: ProviderId,
  profileAction: ProviderProfileActionV22,
): Promise<void> {
  await toAgentCliError(
    request(
      "providers.setEnabled",
      // `enabled` is the carrier method's own field and is not read when a
      // profile action is present; `true` matches what the GUI sends.
      { providerId, enabled: true, profileAction, ...binding },
      {
        ...PLAIN_DISPATCH,
        requiredHostMethodVersion: {
          method: "providers.setEnabled",
          version: { major: 2, minor: binding === null ? 1 : 3 },
        },
      },
    ),
  );
}

/**
 * Sends a write of a record in `environmentId` to authn under the stored
 * sign-in the list was read with. An accepted write is handed to the running
 * host before this returns, so the list it serves next already has it.
 */
async function withRecordSignIn<Answer extends { readonly kind: string }>(
  listedAuth: HostAuth,
  environmentId: string,
  send: (authnBaseUrl: string, token: string) => Promise<Answer>,
): Promise<Exclude<Answer, { readonly kind: "unauthorized" }>> {
  const auth = await resolveHostAuth("required");
  if (auth === null) throw signedOutCliError();
  if (
    auth.userId !== listedAuth.userId ||
    auth.authnBaseUrl !== listedAuth.authnBaseUrl
  )
    throw storedCredentialRejectedCliError();
  const answer = await askWithStoredSignIn(
    listedAuth.userId,
    auth,
    (token) => send(auth.authnBaseUrl, token),
    {
      refusedAgain: storedCredentialRejectedCliError,
      notConfirmed: storedCredentialRejectedCliError,
    },
  );
  if (answer.kind === "ok")
    await handSaveToRunningHost(listedAuth, environmentId);
  return answer;
}

function recordActionError(
  failure: Exclude<
    ProfileRecordActionFailure,
    { readonly kind: "unauthorized" }
  >,
): CliError {
  const code =
    failure.kind === "forbidden"
      ? CLI_ERROR_CODES.FORBIDDEN
      : failure.kind === "not-found"
        ? CLI_ERROR_CODES.NOT_FOUND
        : failure.kind === "invalid"
          ? CLI_ERROR_CODES.INVALID_ARGUMENT
          : CLI_ERROR_CODES.UNEXPECTED;
  return cliError({
    code,
    message: failure.message,
    details: "code" in failure ? { reason: failure.code } : null,
    exitCode: 1,
  });
}

/** `traycer profile rename <provider> <profile> <label>`. */
export function buildProfileRenameCommand(opts: {
  readonly provider: string;
  readonly profile: string;
  readonly label: string;
}): CommandFn {
  return async () => {
    const providerId = parseProviderArgument(opts.provider);
    const typed = parseProfileArgument(opts.profile);
    const requestedLabel = parseProfileLabel(opts.label);
    const { row, request, record, binding } = await readListedProfile(
      providerId,
      typed,
    );
    let profileId = row?.profileId ?? typed;
    const label = isAmbientProfileId(profileId)
      ? localSignInLabel(requestedLabel)
      : requestedLabel;
    let savedLabel = label;
    if (record !== null) {
      const named = await withRecordSignIn(
        record.auth,
        record.environmentId,
        (baseUrl, token) =>
          nameProfileRecordViaHttp(
            baseUrl,
            token,
            // A CLI command runs on the one sign-in it read.
            () => true,
            record.environmentId,
            providerId,
            profileId,
            label,
            null,
            null,
          ),
      );
      if (named.kind !== "ok") throw recordActionError(named);
      savedLabel = named.name;
      profileId = named.profileId;
    } else if ((row?.otherNames?.length ?? 0) > 0) {
      const named = await toAgentCliError(
        request(
          "providers.answerProfileName",
          { providerId, profileId, label },
          PLAIN_DISPATCH,
        ),
      );
      savedLabel = named.label;
    } else {
      await applyProfileAction(request, binding, providerId, {
        type: "rename",
        profileId,
        label,
        environmentProfileId: null,
      });
    }
    return {
      data: { providerId, profileId, label: savedLabel },
      human: renamedLine(providerId, profileId, savedLabel),
      exitCode: 0,
    };
  };
}

function renamedLine(
  providerId: ProviderId,
  profileId: string,
  label: string,
): string {
  return `Renamed ${describeProvider(providerId)} profile ${printable(profileId)} to "${printable(label)}".`;
}

/** The label cap both profile label fields carry on the wire. */
const PROFILE_LABEL_MAX_LENGTH = 64;

export function parseProfileLabel(value: string): string {
  const label = value.trim();
  if (label.length === 0 || label.length > PROFILE_LABEL_MAX_LENGTH) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `traycer: a profile label is 1 to ${String(PROFILE_LABEL_MAX_LENGTH)} characters.`,
      details: null,
      exitCode: 1,
    });
  }
  return label;
}

/** `traycer profile enable|disable <provider> <profile>`. */
export function buildProfileSetEnabledCommand(opts: {
  readonly provider: string;
  readonly profile: string;
  readonly enabled: boolean;
}): CommandFn {
  return async () => {
    const providerId = parseProviderArgument(opts.provider);
    const typed = parseProfileArgument(opts.profile);
    const { row, request, record, binding } = await readListedProfile(
      providerId,
      typed,
    );
    const profileId = row?.profileId ?? typed;
    const response =
      record !== null
        ? await setRecordEnabled(
            record.auth,
            record.environmentId,
            providerId,
            profileId,
            opts.enabled,
          )
        : await toAgentCliError(
            request(
              "providers.setProfileEnabled",
              { providerId, profileId, enabled: opts.enabled, ...binding },
              binding === null
                ? PLAIN_DISPATCH
                : {
                    ...PLAIN_DISPATCH,
                    requiredHostMethodVersion: {
                      method: "providers.setProfileEnabled",
                      version: { major: 1, minor: 1 },
                    },
                  },
            ),
          );
    return {
      data: { providerId, profileId, enabled: response.enabled },
      human: `${response.enabled ? "Enabled" : "Disabled"} ${describeProvider(providerId)} profile ${printable(profileId)}.`,
      exitCode: 0,
    };
  };
}

async function setRecordEnabled(
  auth: HostAuth,
  environmentId: string,
  providerId: ProviderId,
  profileId: string,
  enabled: boolean,
): Promise<{ readonly enabled: boolean }> {
  const result = await withRecordSignIn(auth, environmentId, (baseUrl, token) =>
    setProfileRecordEnabledViaHttp(
      baseUrl,
      token,
      // A CLI command runs on the one sign-in it read.
      () => true,
      environmentId,
      GUI_HARNESS_BY_PROVIDER_ID[providerId],
      profileId,
      enabled,
      null,
      null,
    ),
  );
  if (result.kind === "ok" && result.enabled !== null)
    return { enabled: result.enabled };
  const forbidden = result.kind === "forbidden";
  const conflict = result.kind === "conflict";
  throw cliError({
    code: forbidden
      ? CLI_ERROR_CODES.FORBIDDEN
      : result.kind === "not-found"
        ? CLI_ERROR_CODES.NOT_FOUND
        : CLI_ERROR_CODES.UNEXPECTED,
    message: forbidden
      ? PROFILE_RECORD_FAILURE_COPY.forbidden
      : conflict
        ? "This connection changed. Refresh and try again."
        : "Couldn't update profile availability.",
    details: conflict ? { reason: "binding-changed" } : null,
    exitCode: 1,
  });
}

/**
 * `traycer profile remove <provider> <profile> [--yes]` - deletes a managed
 * profile and its stored sign-in. The ambient login is the provider's own and
 * is never removed here.
 */
export function buildProfileRemoveCommand(opts: {
  readonly provider: string;
  readonly profile: string;
  readonly yes: boolean;
}): CommandFn {
  return async (ctx) => {
    const providerId = parseProviderArgument(opts.provider);
    const typed = parseProfileArgument(opts.profile);
    if (isAmbientProfileId(typed)) throw ambientNotRemovable();
    const { row, request, record, binding } = await readListedProfile(
      providerId,
      typed,
    );
    let profileId = row?.profileId ?? typed;
    if (isAmbientProfileId(profileId)) throw ambientNotRemovable();
    if (
      !opts.yes &&
      (ctx.runtime.json ||
        ctx.runtime.nonInteractive ||
        process.stdin.isTTY !== true)
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          record !== null
            ? "traycer: removing this profile removes it from every list in the environment - pass --yes to confirm."
            : "traycer: removing a profile deletes its stored sign-in - pass --yes to confirm.",
        details: null,
        exitCode: 1,
      });
    }
    // Resolving the target and its environment is read-only. No mutation
    // is sent until the person confirms or passes --yes.
    if (!opts.yes) {
      const environmentLabel =
        record === null
          ? null
          : await readSignInEnvironmentLabel(
              record.auth,
              record.environmentId,
            ).catch(() => null);
      const question =
        record === null
          ? `Remove ${describeProvider(providerId)} profile ${printable(binding === null ? typed : profileId)} and its stored sign-in?`
          : profilePersonActionCopy(
              "remove",
              printable(record.label),
              environmentLabel === null || environmentLabel.trim().length === 0
                ? null
                : printable(environmentLabel),
            ).description;
      await confirmRemoval(question);
    }
    if (record === null) {
      await applyProfileAction(request, binding, providerId, {
        type: "remove",
        profileId,
      });
    } else {
      const removed = await withRecordSignIn(
        record.auth,
        record.environmentId,
        (baseUrl, token) =>
          removeProfileRecordViaHttp(
            baseUrl,
            token,
            // A CLI command runs on the one sign-in it read.
            () => true,
            record.environmentId,
            providerId,
            profileId,
            null,
            null,
          ),
      );
      if (removed.kind !== "ok") throw recordActionError(removed);
      profileId = removed.profileId;
    }
    return {
      data: { providerId, profileId, removed: true },
      human: `Removed ${describeProvider(providerId)} profile ${printable(profileId)}.`,
      exitCode: 0,
    };
  };
}

function ambientNotRemovable(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message:
      "traycer: the local sign-in cannot be removed. Use 'traycer profile disable' to stop Traycer using it.",
    details: null,
    exitCode: 1,
  });
}

async function confirmRemoval(question: string): Promise<void> {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  // Ctrl+C (or a closed stdin) at the prompt rejects the question. That is
  // the person declining, the same as answering "no", not a failure.
  const answer = await prompt
    .question(`${question} [y/N] `)
    .catch(() => "")
    .finally(() => prompt.close());
  if (!/^y(es)?$/i.test(answer.trim())) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "traycer: profile not removed.",
      details: null,
      exitCode: 1,
    });
  }
}

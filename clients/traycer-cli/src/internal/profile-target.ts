import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  GUI_HARNESS_BY_PROVIDER_ID,
  providerIdFromHarnessOrProviderName,
} from "../../../shared/providers/provider-harness-ids";
import { isSyncedProviderProfile } from "@traycer-clients/shared/host-client/profile-record-actions";
import { MISSING_PROFILE_MESSAGE } from "../../../shared/host-transport/profile-lifecycle-rejection";
import type { HostAuth } from "./host-auth";
import { olderHostCliError } from "./host-door-words";
import { isManagedSignIn, managedSignInRefusal } from "./managed-host-auth";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  callHostRpcWithDispatch,
  callHostRpcWithDispatchAndAuth,
  createManagedHostRequest,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "./host-rpc";

/**
 * Every provider's state, profiles included, as the host holds it now.
 *
 * No version floor, deliberately. A host from before profiles existed
 * (`providers.list` below 4.0) is upgraded with `profiles: []` and reads as
 * holding none, and a floor would be the way to tell the two apart - but a
 * floor is matched within ONE major, and this method has opened a new major
 * four times. Naming today's major would refuse hosts on 7.x and 8.x that
 * list their profiles correctly, and would refuse a NEWER host the day the
 * next major opens, where the negotiated downgrade serves this read fine.
 * The commands that change anything name their own floors.
 */
export async function readProviderStates(): Promise<
  readonly ProviderListState[]
> {
  return (await readProvidersList()).providers;
}

export async function readProvidersList(): Promise<ProvidersListResponse> {
  return await toAgentCliError(
    callHostRpcWithDispatch("providers.list", { native: null }, PLAIN_DISPATCH),
  );
}

export type ProviderListState = ProvidersListResponse["providers"][number];

interface ProfileNames {
  readonly profileId: string;
  readonly aliases?: readonly string[] | undefined;
}

/** An id more than one row lists is not guessed: null when no row or several list it. */
export function findProfileByIdOrAlias<Profile extends ProfileNames>(
  profiles: readonly Profile[],
  id: string,
): Profile | null {
  const listing = profiles.filter(
    (profile) =>
      profile.profileId === id || profile.aliases?.includes(id) === true,
  );
  return listing.length === 1 ? (listing[0] ?? null) : null;
}

/**
 * Whether the list answer records `id` as removed, by its own id or one of
 * its aliases. A removed account is never a row, so this is the only place
 * the list says so; an id in no row and not here is unknown, not removed.
 */
export function isProfileRemoved(
  list: ProvidersListResponse,
  providerId: ProviderId,
  id: string,
): boolean {
  return (list.removedProfiles ?? []).some(
    (removed) =>
      removed.providerId === providerId &&
      (removed.profileId === id || removed.aliases.includes(id)),
  );
}

export interface LocalProfileBinding {
  readonly expectedLocalBindingVersion: number;
  readonly expectedLocalMaterialRevision: number;
}

/** A local folder can name itself as its environment profile, just like a synced row. */
function listedLocalBinding(
  response: ProvidersListResponse,
  providerId: ProviderId,
  row: ProviderProfile,
): LocalProfileBinding {
  const items = response.environmentItems;
  const matches = (profile: {
    readonly providerId: string;
    readonly profileId: string;
  }): boolean =>
    profile.providerId === providerId && profile.profileId === row.profileId;
  const home = row.credentialHome;
  const local = response.onHostOnly?.filter(matches);
  const materialRevision =
    local?.length === 1 ? local[0]?.materialRevision : undefined;
  if (
    row.kind !== "managed" ||
    response.scope !== "personal" ||
    materialRevision === undefined ||
    items?.placement.kind !== "environment" ||
    (response.profileRecordsEnvironmentId !== undefined &&
      response.profileRecordsEnvironmentId !== items.placement.environmentId) ||
    items.profiles.some(matches) ||
    // A folded record always carries this field, even after its name is settled.
    // Its displayed id can also belong to a detached local folder.
    row.otherNames !== undefined ||
    row.presence?.kind !== "admitted" ||
    row.presence.bindingVersion === "unknown" ||
    // A replacement between the displayed row and the local listing can keep the binding.
    home?.bindingVersion !== row.presence.bindingVersion ||
    home.materialRevision !== materialRevision ||
    home.custodyClass !== "self-sufficient" ||
    home.environmentPresence !== null ||
    home.handoffEnvironmentId !== null
  )
    throw managedSignInRefusal();
  return {
    expectedLocalBindingVersion: home.bindingVersion,
    expectedLocalMaterialRevision: home.materialRevision,
  };
}

// A confirmation can outlive the sign-in mode that authorized the list.
// Never let a personal write select a managed endpoint on its second call.
const personalProfileRequest: typeof callHostRpcWithDispatch = async (
  method,
  params,
  dispatch,
) => {
  if (isManagedSignIn()) throw managedSignInRefusal();
  const { response } = await callHostRpcWithDispatchAndAuth(method, params, {
    ...dispatch,
    requirePersonalSignIn: true,
  });
  return response;
};

/** Keep local mutations on the list's sign-in mode and record writes on its personal sign-in. */
export async function readListedProfile(
  providerId: ProviderId,
  id: string,
): Promise<{
  readonly row: ProviderProfile | null;
  readonly request: typeof callHostRpcWithDispatch;
  readonly binding: LocalProfileBinding | null;
  readonly record: {
    readonly auth: HostAuth;
    readonly environmentId: string;
    readonly label: string;
  } | null;
}> {
  const managed = isManagedSignIn() ? createManagedHostRequest() : null;
  const { response, auth } =
    managed === null
      ? await toAgentCliError(
          callHostRpcWithDispatchAndAuth(
            "providers.list",
            { native: null },
            PLAIN_DISPATCH,
          ),
        )
      : {
          response: await toAgentCliError(
            managed(
              "providers.list",
              { native: null },
              {
                ...PLAIN_DISPATCH,
                requiredHostMethodVersion: {
                  method: "providers.list",
                  version: { major: 10, minor: 19 },
                },
              },
            ),
          ),
          auth: null,
        };
  if (isManagedSignIn() !== (managed !== null)) throw managedSignInRefusal();
  const profiles =
    response.providers.find((provider) => provider.providerId === providerId)
      ?.profiles ?? [];
  const row = findProfileByIdOrAlias(profiles, id);
  const request = managed ?? personalProfileRequest;
  if (auth === null) {
    // A missing or ambiguous row cannot establish that this id is local.
    if (
      row === null ||
      (id !== row.profileId &&
        findProfileByIdOrAlias(profiles, row.profileId) !== row) ||
      row.readability?.kind !== "readable" ||
      isProfileRemoved(response, providerId, id) ||
      isProfileRemoved(response, providerId, row.profileId)
    )
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: `traycer: ${MISSING_PROFILE_MESSAGE}`,
        details: null,
        exitCode: 1,
      });
    const binding = listedLocalBinding(response, providerId, row);
    return { row, request, binding, record: null };
  }
  if (!isSyncedProviderProfile(row))
    return { row, request, binding: null, record: null };
  const environmentId = response.profileRecordsEnvironmentId;
  if (environmentId === undefined) throw olderHostCliError();
  return {
    row,
    request,
    binding: null,
    record: { auth, environmentId, label: row.label },
  };
}

/**
 * The `<provider>` argument of the `traycer profile` commands: a harness id as
 * `traycer agent create --harness` takes it (`claude`), or the provider id
 * (`claude-code`).
 *
 * Whether the provider HAS profiles is not decided here. The host refuses a
 * profile mutation for a provider without them, and the CLI prints that
 * refusal rather than keeping a third copy of the list the host and the GUI
 * already hold.
 */
export function parseProviderArgument(value: string): ProviderId {
  const providerId = providerIdFromHarnessOrProviderName(value.trim());
  if (providerId === null) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `traycer: unknown provider '${printable(value)}' - run 'traycer profile list' to see the providers that have profiles.`,
      details: null,
      exitCode: 1,
    });
  }
  return providerId;
}

/**
 * The `<profile>` argument: `ambient` for the provider's own CLI login, or a
 * managed profile id from `traycer profile list`. Returned as the row id the
 * host's profile mutations take, where ambient is the literal sentinel.
 */
export function parseProfileArgument(value: string): string {
  const profileId = value.trim();
  if (profileId.length === 0) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `traycer: profile must be '${AMBIENT_PROFILE_ID_SENTINEL}' or a managed profile id - run 'traycer profile list' to see them.`,
      details: null,
      exitCode: 1,
    });
  }
  return profileId;
}

export function isAmbientProfileId(profileId: string): boolean {
  return profileId === AMBIENT_PROFILE_ID_SENTINEL;
}

/**
 * Text from the host, made safe to print in a terminal line. A profile label,
 * an account email and a provider's refusal reason are all written by someone
 * else - a label can arrive with a profile copied from another machine - and
 * a newline or an escape sequence in one would split a table row or drive the
 * terminal. Control characters are shown as `\xNN` / `\uNNNN`; anything else
 * is unchanged. Structured (`--json`) output keeps the original value.
 */
export function printable(text: string): string {
  return text.replace(
    // C0 controls, DEL, C1 controls, and the two Unicode line separators.
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (character) => {
      const code = character.charCodeAt(0);
      return code <= 0xff
        ? `\\x${code.toString(16).padStart(2, "0")}`
        : `\\u${code.toString(16).padStart(4, "0")}`;
    },
  );
}

/** How a provider is named back to the user: `claude (Claude Code)`. */
export function describeProvider(providerId: ProviderId): string {
  return `${GUI_HARNESS_BY_PROVIDER_ID[providerId]} (${PROVIDER_DISPLAY_NAMES[providerId]})`;
}

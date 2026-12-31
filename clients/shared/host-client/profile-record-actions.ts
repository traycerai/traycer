import { z } from "zod";
import {
  TUI_HARNESS_ID_TO_PROVIDER_ID,
  providerProfileAccentColorSchema,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { isRedirectAnswer } from "../auth/redirect-answer";
import { PATH_ID_PATTERN } from "./path-id";
import {
  expectedHostHeaders,
  isHostNotBound,
  writeForExpectedHost,
  type EnvironmentWriteTarget,
  type ExpectedHost,
} from "../environment/expected-host";

/** Older list adapters can synthesize aliases; a folded record also names its canonical id. */
export function isSyncedProviderProfile(
  profile: ProviderProfile | null,
): profile is ProviderProfile & { readonly environmentProfileId: string } {
  return (
    profile !== null &&
    profile.kind === "managed" &&
    profile.aliases !== undefined &&
    profile.environmentProfileId === profile.profileId
  );
}

export type ProfileRecordFailure =
  | { readonly kind: "unauthorized" }
  | (typeof PROFILE_RECORD_ACTION_REFUSALS)[keyof typeof PROFILE_RECORD_ACTION_REFUSALS]["failure"]
  | { readonly kind: "failed" };
export type ProfileRecordFailureKind = ProfileRecordFailure["kind"];

export type ProfileRecordAction = "sign-out" | "remove" | "name";

export const PROFILE_RECORD_FAILURE_COPY = {
  unauthorized: "Please sign in again.",
  forbidden: "You don't have permission to do that.",
  action: {
    "sign-out": "Couldn't sign out.",
    remove: "Couldn't remove profile.",
    name: "Couldn't rename profile.",
  },
} as const;

export type ProfileRecordActionFailure = ProfileRecordFailure & {
  readonly message:
    | typeof PROFILE_RECORD_FAILURE_COPY.unauthorized
    | typeof PROFILE_RECORD_FAILURE_COPY.forbidden
    | (typeof PROFILE_RECORD_FAILURE_COPY.action)[ProfileRecordAction];
};

export const PROFILE_RECORD_ACTION_REFUSALS = {
  profile_record_not_found: {
    status: 404,
    failure: { kind: "not-found", code: "profile_record_not_found" },
    messages: PROFILE_RECORD_FAILURE_COPY.action,
  },
  profile_record_alias_ambiguous: {
    status: 409,
    failure: { kind: "ambiguous", code: "profile_record_alias_ambiguous" },
    messages: PROFILE_RECORD_FAILURE_COPY.action,
  },
  environment_action_forbidden: {
    status: 403,
    failure: { kind: "forbidden", code: "environment_action_forbidden" },
    messages: {
      "sign-out": PROFILE_RECORD_FAILURE_COPY.forbidden,
      remove: PROFILE_RECORD_FAILURE_COPY.forbidden,
      name: PROFILE_RECORD_FAILURE_COPY.forbidden,
    },
  },
  environment_not_found: {
    status: 404,
    failure: { kind: "not-found", code: "environment_not_found" },
    messages: PROFILE_RECORD_FAILURE_COPY.action,
  },
  profile_record_action_invalid: {
    status: 400,
    failure: { kind: "invalid", code: "profile_record_action_invalid" },
    messages: PROFILE_RECORD_FAILURE_COPY.action,
  },
} as const;

export function profileRecordActionFailure(
  action: ProfileRecordAction,
  failure: ProfileRecordFailure,
): ProfileRecordActionFailure {
  let message: ProfileRecordActionFailure["message"];
  if (failure.kind === "unauthorized") {
    message = PROFILE_RECORD_FAILURE_COPY.unauthorized;
  } else if (failure.kind === "failed") {
    message = PROFILE_RECORD_FAILURE_COPY.action[action];
  } else {
    message = PROFILE_RECORD_ACTION_REFUSALS[failure.code].messages[action];
  }
  return {
    ...failure,
    message,
  };
}

/** Public record metadata only; the broker never returns the provider key. */
export type EnvironmentProviderKeyRecord = z.infer<
  typeof providerKeyListRowSchema
>;

/** The same shape as a computer's list: an id a person removed, never a row, with the ids folded into it. */
export type EnvironmentRemovedProfile = NonNullable<
  ProvidersListResponse["removedProfiles"]
>[number];

/** An old id and the record, listed or removed, it answers to. */
export interface EnvironmentAccountAlias {
  readonly providerId: string;
  readonly oldProfileId: string;
  readonly profileId: string;
}

export interface EnvironmentProfileRecords {
  /** The environment's revision these rows were read at; null where it lists none. */
  readonly environmentRevision: string | null;
  readonly profileSyncEnabled: boolean;
  /** Each row lists the environment's aliases that name it. */
  readonly providers: readonly {
    readonly providerId: string;
    readonly profiles: readonly ProviderProfile[];
  }[];
  readonly removedProfiles: readonly EnvironmentRemovedProfile[];
  readonly providerKeys: readonly EnvironmentProviderKeyRecord[];
  /**
   * Every old id that answers to one record, listed or removed, for a caller that is no computer:
   * each environment alias, and a computer's alias when no environment alias names its id, the id is
   * no record's own, and every computer's alias for it names the same record.
   */
  readonly accountAliases: readonly EnvironmentAccountAlias[];
}

export type ProfileRecordListResult =
  | { readonly kind: "ok"; readonly list: EnvironmentProfileRecords }
  | ProfileRecordFailure;
export interface ProfileRecordActionSuccess {
  readonly kind: "ok";
  readonly profileId: string;
  readonly harnessId: string;
  readonly recordRevision: string;
}
export type ProfileRecordActionResult =
  | ProfileRecordActionSuccess
  | ProfileRecordActionFailure;
export type ProfileRecordNameResult =
  | (ProfileRecordActionSuccess & { readonly name: string })
  | ProfileRecordActionFailure;

export interface ProfileRecordNameChange {
  readonly profileId: string;
  readonly name: string;
}

/** Implemented by AuthService; a caller never supplies or receives a bearer. */
export interface ProfileRecordClient {
  readProfileRecords(
    environmentId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordListResult>;
  signOutProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    profileId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordActionResult>;
  removeProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    profileId: string,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordActionResult>;
  nameProfileRecord(
    target: EnvironmentWriteTarget,
    providerId: string,
    change: ProfileRecordNameChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordNameResult>;
}

const profileIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const harnessIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const profileNameSchema = z.string().min(1).max(64);
const revisionSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
// The session wire shape excludes the computer's account key and joining fence.
const recordSchema = z.strictObject({
  profileId: profileIdSchema,
  harnessId: harnessIdSchema,
  name: profileNameSchema,
  color: z.string().max(32).nullable(),
  enabled: z.boolean(),
  kind: z
    .enum([
      "oauth_code",
      "setup_token",
      "device_auth",
      "api_key",
      "grok-oidc",
      "antigravity-google",
    ])
    .nullable(),
  state: z.enum(["live", "signed-out-by-person", "refused-by-provider"]),
  custodyMode: z.enum(["legacy", "owned"]),
  signInNumber: revisionSchema,
  renewalNumber: revisionSchema,
  recordRevision: revisionSchema,
  personIntentNumber: revisionSchema,
  expiresAt: z.number().int().positive().nullable(),
  renewal: z
    .strictObject({
      unsettledSince: z.number().int().positive(),
      standing: z.enum(["settling", "lost"]),
    })
    .nullable(),
  readerLabel: z.enum(["live", "waiting", "needs-sign-in"]),
  otherNames: z.array(profileNameSchema),
});
const removedRecordSchema = z.strictObject({
  profileId: profileIdSchema,
  harnessId: harnessIdSchema,
  removedAt: z.number().int().positive(),
  personIntentNumber: revisionSchema,
});
const recordAliasSchema = z.strictObject({
  harnessId: harnessIdSchema,
  sourceScope: z.union([z.uuid(), z.literal("environment")]),
  oldProfileId: profileIdSchema,
  profileId: profileIdSchema,
});
type RecordAlias = z.infer<typeof recordAliasSchema>;
const providerKeyListRowSchema = z
  .strictObject({
    profileId: profileIdSchema,
    providerId: z.enum([
      "cursor",
      "kiro",
      "droid",
      "openrouter",
      "huggingface",
      "amp",
      "antigravity",
    ]),
    state: z.enum(["live", "removed"]),
    signInNumber: revisionSchema,
    recordRevision: revisionSchema,
    personIntentNumber: revisionSchema,
    removedAt: z.number().int().positive().nullable(),
  })
  .refine(
    (row) => (row.state === "removed") === (row.removedAt !== null),
    "removedAt is set exactly when removed",
  );
export const profileRecordsSessionResponseSchema = z.discriminatedUnion(
  "enabled",
  [
    z.strictObject({ enabled: z.literal(false) }),
    z.strictObject({
      enabled: z.literal(true),
      environmentRevision: revisionSchema,
      records: z.array(recordSchema),
      removed: z.array(removedRecordSchema),
      aliases: z.array(recordAliasSchema),
      providerKeys: z.array(providerKeyListRowSchema),
    }),
  ],
);
const actionSchema = z.strictObject({
  profileId: profileIdSchema,
  harnessId: harnessIdSchema,
  recordRevision: revisionSchema,
});
const namedSchema = actionSchema.extend({ name: profileNameSchema });
const codedBodySchema = z.strictObject({
  statusCode: z.number().int(),
  error: z.string(),
  code: z.enum([
    "profile_record_not_found",
    "profile_record_alias_ambiguous",
    "environment_action_forbidden",
    "environment_not_found",
    "profile_record_action_invalid",
  ]),
});

interface RecordAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** Neither a transport exception nor server text escapes. */
async function callRecord(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  suffix: string,
  body:
    | { readonly harnessId: string }
    | { readonly harnessId: string; readonly name: string }
    | null,
  hostId: string | null,
  callerSignal: AbortSignal | null,
): Promise<RecordAnswer | null> {
  if (!PATH_ID_PATTERN.test(environmentId)) return null;
  const abort = composeRequestAbort(callerSignal, 15_000);
  try {
    const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
    const url = new URL(
      `api/v3/environments/${encodeURIComponent(environmentId)}/profile-records${suffix}`,
      base,
    );
    const response = await untilAborted(
      fetch(url, {
        method: body === null ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          ...expectedHostHeaders(hostId),
        },
        body: body === null ? null : JSON.stringify(body),
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (isRedirectAnswer(response.status) || response.status === 401) {
      return { status: response.status, body: null };
    }
    const text = await untilAborted(response.text(), abort.signal);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { status: response.status, body: null };
    }
    return { status: response.status, body: parsed };
  } catch {
    return null;
  } finally {
    abort.clear();
  }
}

function failureResult(answer: RecordAnswer | null): ProfileRecordFailure {
  if (answer === null) return { kind: "failed" };
  if (answer.status === 401) return { kind: "unauthorized" };
  const coded = codedBodySchema.safeParse(answer.body);
  if (!coded.success) return { kind: "failed" };
  const refusal = PROFILE_RECORD_ACTION_REFUSALS[coded.data.code];
  if (
    answer.status !== refusal.status ||
    coded.data.statusCode !== refusal.status
  )
    return { kind: "failed" };
  return refusal.failure;
}

function harnessOf(providerId: string): string {
  return (
    Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
      ([, provider]) => provider === providerId,
    )?.[0] ?? providerId
  );
}

function providerOf(harnessId: string): string {
  return (
    Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
      ([harness]) => harness === harnessId,
    )?.[1] ?? harnessId
  );
}

/** Standing is computed by the broker, never against the app's clock. */
export async function readProfileRecordsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordListResult> {
  const answer = await callRecord(
    authnBaseUrl,
    bearerToken,
    environmentId,
    "",
    null,
    null,
    callerSignal,
  );
  if (answer?.status !== 200) return failureResult(answer);
  const parsed = profileRecordsSessionResponseSchema.safeParse(answer.body);
  if (!parsed.success) return { kind: "failed" };
  if (!parsed.data.enabled)
    return {
      kind: "ok",
      list: {
        environmentRevision: null,
        profileSyncEnabled: false,
        providers: [],
        removedProfiles: [],
        providerKeys: [],
        accountAliases: [],
      },
    };
  const { records, removed, aliases } = parsed.data;
  // A computer-scoped alias names that computer's own id; the session is no computer.
  const aliasesOf = (harnessId: string, profileId: string): string[] =>
    aliases
      .filter(
        (alias) =>
          alias.sourceScope === "environment" &&
          alias.harnessId === harnessId &&
          alias.profileId === profileId,
      )
      .map((alias) => alias.oldProfileId);
  const groups = new Map<string, ProviderProfile[]>();
  for (const record of records) {
    const providerId = providerOf(record.harnessId);
    const profiles = groups.get(providerId) ?? [];
    const color = providerProfileAccentColorSchema.safeParse(record.color);
    profiles.push({
      profileId: record.profileId,
      kind: "managed",
      label: record.name,
      accentColor: color.success ? color.data : null,
      enabled: record.enabled,
      authType: "oauth",
      auth: {
        status:
          record.readerLabel === "needs-sign-in"
            ? "unauthenticated"
            : "authenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: null,
      usageUpdatedAt: null,
      rateLimitStatus: "unknown",
      rateLimitLimitedScopes: null,
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
      personNotice: record.readerLabel === "live" ? null : record.readerLabel,
      otherNames: record.otherNames,
      aliases: aliasesOf(record.harnessId, record.profileId),
      ...(record.kind === "api_key"
        ? { apiKey: { supported: false, configured: true } }
        : {}),
    });
    groups.set(providerId, profiles);
  }
  return {
    kind: "ok",
    list: {
      environmentRevision: parsed.data.environmentRevision,
      profileSyncEnabled: true,
      providerKeys: parsed.data.providerKeys,
      providers: [...groups].map(([providerId, profiles]) => ({
        providerId,
        profiles,
      })),
      removedProfiles: removed.map((entry) => ({
        providerId: providerOf(entry.harnessId),
        profileId: entry.profileId,
        aliases: aliasesOf(entry.harnessId, entry.profileId),
      })),
      accountAliases: accountAliasesOf(
        aliases,
        new Set(
          [...records, ...removed].map(
            (entry) => `${entry.harnessId}:${entry.profileId}`,
          ),
        ),
      ),
    },
  };
}

/**
 * A computer's alias names an id that computer stored. With no computer in view authn refuses an id
 * that computers gave to two records (`profile_record_alias_ambiguous`), and a record's own id is
 * that record's whatever an alias says.
 */
function accountAliasesOf(
  aliases: readonly RecordAlias[],
  recordIds: ReadonlySet<string>,
): EnvironmentAccountAlias[] {
  const environment = aliases.filter(
    (alias) => alias.sourceScope === "environment",
  );
  const environmentIds = new Set(
    environment.map((alias) => `${alias.harnessId}:${alias.oldProfileId}`),
  );
  // null once two computers' aliases name two records.
  const computers = new Map<string, RecordAlias | null>();
  for (const alias of aliases) {
    const id = `${alias.harnessId}:${alias.oldProfileId}`;
    if (
      alias.sourceScope === "environment" ||
      environmentIds.has(id) ||
      recordIds.has(id)
    )
      continue;
    const earlier = computers.get(id);
    computers.set(
      id,
      earlier === undefined ||
        (earlier !== null && earlier.profileId === alias.profileId)
        ? alias
        : null,
    );
  }
  return [
    ...environment,
    ...[...computers.values()].filter((alias) => alias !== null),
  ].map((alias) => ({
    providerId: providerOf(alias.harnessId),
    oldProfileId: alias.oldProfileId,
    profileId: alias.profileId,
  }));
}

export async function signOutProfileRecordViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  providerId: string,
  profileId: string,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordActionResult> {
  const answer = await writeRecord(
    authnBaseUrl,
    bearerToken,
    signInCurrent,
    environmentId,
    providerId,
    profileId,
    "sign-out",
    null,
    expectedHost,
    callerSignal,
  );
  return actionResult("sign-out", answer, providerId);
}

export async function removeProfileRecordViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  providerId: string,
  profileId: string,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordActionResult> {
  const answer = await writeRecord(
    authnBaseUrl,
    bearerToken,
    signInCurrent,
    environmentId,
    providerId,
    profileId,
    "remove",
    null,
    expectedHost,
    callerSignal,
  );
  return actionResult("remove", answer, providerId);
}

export async function nameProfileRecordViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  providerId: string,
  profileId: string,
  name: string,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordNameResult> {
  const answer = await writeRecord(
    authnBaseUrl,
    bearerToken,
    signInCurrent,
    environmentId,
    providerId,
    profileId,
    "name",
    name,
    expectedHost,
    callerSignal,
  );
  if (answer?.status !== 200)
    return profileRecordActionFailure("name", failureResult(answer));
  const parsed = namedSchema.safeParse(answer.body);
  if (!parsed.success || parsed.data.harnessId !== harnessOf(providerId))
    return profileRecordActionFailure("name", { kind: "failed" });
  return { kind: "ok", ...parsed.data };
}

function actionResult(
  action: "sign-out" | "remove",
  answer: RecordAnswer | null,
  providerId: string,
): ProfileRecordActionResult {
  if (answer?.status !== 200)
    return profileRecordActionFailure(action, failureResult(answer));
  const parsed = actionSchema.safeParse(answer.body);
  if (!parsed.success || parsed.data.harnessId !== harnessOf(providerId))
    return profileRecordActionFailure(action, { kind: "failed" });
  return { kind: "ok", ...parsed.data };
}

/** No request after the first goes once `signInCurrent` says its sign-in ended. */
async function writeRecord(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  providerId: string,
  profileId: string,
  action: ProfileRecordAction,
  name: string | null,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<RecordAnswer | null> {
  if (!profileIdSchema.safeParse(profileId).success) return null;
  const harnessId = harnessOf(providerId);
  return writeForExpectedHost(
    { environmentId, expectedHost },
    (hostId) =>
      callRecord(
        authnBaseUrl,
        bearerToken,
        environmentId,
        `/${encodeURIComponent(profileId)}/${action}`,
        name === null ? { harnessId } : { harnessId, name },
        hostId,
        callerSignal,
      ),
    (answer) => answer !== null && isHostNotBound(answer.status, answer.body),
    signInCurrent,
  );
}

import { z } from "zod";
import type { ProviderProfileAccentColor } from "@traycer/protocol/host/provider-schemas";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { PATH_ID_PATTERN } from "./path-id";
import {
  MANAGED_PROFILE_IDENTITY_CAPABILITY,
  managedProfileEntryId,
  releasedManagedProfileValue,
} from "../environment/authn-environment-schemas";
import { CAPABILITIES_HEADER } from "../environment/environment-cloud";
import {
  expectedHostHeaders,
  isHostNotBound,
  writeForExpectedHost,
  WriteSignInEndedError,
  type EnvironmentWriteTarget,
  type ExpectedHost,
} from "../environment/expected-host";

type ProfileRecordEnablementFailure =
  | { readonly kind: "forbidden" }
  | { readonly kind: "conflict" }
  | {
      readonly kind: "failed";
      /** Whether the edit may be saved all the same: it went out, and no refusal came back. */
      readonly mayHaveLanded: boolean;
    };

export type ProfileRecordEnablementResult =
  | { readonly kind: "ok" }
  | ProfileRecordEnablementFailure;

type ProfileRecordItemWriteResult =
  | { readonly kind: "ok"; readonly enabled: boolean | null }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not-found" }
  | ProfileRecordEnablementFailure;

export interface ProfileRecordEnablementClient {
  setProfileRecordEnabled(
    target: EnvironmentWriteTarget,
    harnessId: string,
    change: ProfileRecordEnabledChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordEnablementResult>;
}

export interface ProfileRecordColorChange {
  readonly profileId: string;
  readonly color: ProviderProfileAccentColor;
}

export interface ProfileRecordColorClient {
  setProfileRecordColor(
    target: EnvironmentWriteTarget,
    harnessId: string,
    change: ProfileRecordColorChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProfileRecordEnablementResult>;
}

export interface ProfileRecordEnabledChange {
  readonly profileId: string;
  readonly enabled: boolean;
}

const itemsSchema = z.object({
  items: z.array(
    z.object({
      kind: z.string(),
      key: z.string(),
      value: z.json(),
      revision: z.number().int().nonnegative(),
    }),
  ),
});

const writtenEnablementSchema = z.object({
  item: z.object({
    value: z.object({ enabled: z.boolean() }),
  }),
});

/**
 * A revision-checked edit on the person's session, with no local write. The only
 * retry is the one a `host_not_bound` refusal earns. `signInCurrent` says
 * whether the sign-in `bearerToken` is from still sends: no request after the
 * first goes once it has ended, and the edit throws `WriteSignInEndedError`.
 */
export function setProfileRecordEnabledViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  harnessId: string,
  profileId: string,
  enabled: boolean,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordItemWriteResult> {
  return writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    signInCurrent,
    environmentId,
    harnessId,
    profileId,
    patch: { enabled },
    expectedHost,
    callerSignal,
  });
}

export async function setProfileRecordColorViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  harnessId: string,
  change: ProfileRecordColorChange,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordEnablementResult> {
  const result = await writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    signInCurrent,
    environmentId,
    harnessId,
    profileId: change.profileId,
    patch: { color: change.color },
    expectedHost,
    callerSignal,
  });
  if (result.kind === "unauthorized" || result.kind === "not-found")
    return { kind: "failed", mayHaveLanded: false };
  return result.kind === "ok" ? { kind: "ok" } : result;
}

interface ProfileRecordItemWrite {
  readonly authnBaseUrl: string;
  readonly bearerToken: string;
  readonly signInCurrent: () => boolean;
  readonly environmentId: string;
  readonly harnessId: string;
  readonly profileId: string;
  readonly patch:
    | { readonly enabled: boolean }
    | { readonly color: ProviderProfileAccentColor };
  readonly expectedHost: ExpectedHost | null;
  readonly callerSignal: AbortSignal | null;
}

/**
 * Both edits write the item the record reads (its family's entry) and keep
 * every other value a released reader sees. A retry after `host_not_bound`
 * reads the item again; a refusal that stands answers as any other 409 does.
 */
async function writeProfileRecordItem(
  input: ProfileRecordItemWrite,
): Promise<ProfileRecordItemWriteResult> {
  const answer = await writeForExpectedHost(
    { environmentId: input.environmentId, expectedHost: input.expectedHost },
    (hostId) => writeProfileRecordItemIn(input, hostId),
    (written) => written.kind === "host-not-bound",
    input.signInCurrent,
  );
  return answer.kind === "host-not-bound" ? { kind: "conflict" } : answer;
}

async function writeProfileRecordItemIn(
  input: ProfileRecordItemWrite,
  hostId: string | null,
): Promise<ProfileRecordItemWriteResult | { readonly kind: "host-not-bound" }> {
  const {
    authnBaseUrl,
    bearerToken,
    environmentId,
    harnessId,
    profileId,
    patch,
    callerSignal,
  } = input;
  if (!PATH_ID_PATTERN.test(environmentId))
    return { kind: "failed", mayHaveLanded: false };
  let mayHaveLanded = false;
  const abort = composeRequestAbort(callerSignal, 15_000);
  try {
    const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
    const itemsUrl = new URL(
      `api/v3/environments/${encodeURIComponent(environmentId)}/items`,
      base,
    );
    itemsUrl.searchParams.set("kind", "managed_profile");
    const headers = {
      Authorization: `Bearer ${bearerToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    const listed = await untilAborted(
      fetch(itemsUrl, {
        method: "GET",
        headers: {
          ...headers,
          [CAPABILITIES_HEADER]: MANAGED_PROFILE_IDENTITY_CAPABILITY,
        },
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (listed.status === 401) return { kind: "unauthorized" };
    if (listed.status === 403) return { kind: "forbidden" };
    if (listed.status === 404) return { kind: "not-found" };
    if (!listed.ok) return { kind: "failed", mayHaveLanded };
    const body: unknown = JSON.parse(
      await untilAborted(listed.text(), abort.signal),
    );
    const parsed = itemsSchema.safeParse(body);
    if (!parsed.success) return { kind: "failed", mayHaveLanded };
    const itemOf = (id: string) =>
      parsed.data.items.find(
        (entry) =>
          entry.kind === "managed_profile" &&
          entry.key === `${harnessId}:${id}`,
      );
    const own = itemOf(profileId);
    if (own === undefined) return { kind: "conflict" };
    const item = itemOf(managedProfileEntryId(own.value, profileId));
    if (item === undefined) return { kind: "conflict" };
    const value = item.value;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { kind: "failed", mayHaveLanded };
    }
    // The read went out on this sign-in; the edit goes only while it is current.
    if (!input.signInCurrent()) throw new WriteSignInEndedError();
    mayHaveLanded = true;
    const written = await untilAborted(
      fetch(new URL(`${itemsUrl.pathname}/managed_profile`, base), {
        method: "PUT",
        headers: { ...headers, ...expectedHostHeaders(hostId) },
        body: JSON.stringify({
          key: item.key,
          os: null,
          value: { ...releasedManagedProfileValue(value), ...patch },
          revision: item.revision,
          upload: null,
        }),
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (written.status === 401) return { kind: "unauthorized" };
    if (written.status === 403) return { kind: "forbidden" };
    if (written.status === 404) return { kind: "not-found" };
    if (written.status === 409) {
      let refusal: unknown = null;
      try {
        refusal = JSON.parse(await untilAborted(written.text(), abort.signal));
      } catch {
        /* A conflict without a JSON body is still a conflict. */
      }
      return isHostNotBound(written.status, refusal)
        ? { kind: "host-not-bound" }
        : { kind: "conflict" };
    }
    if (written.status >= 400 && written.status < 500)
      return { kind: "failed", mayHaveLanded: false };
    if (!written.ok) return { kind: "failed", mayHaveLanded };
    if ("color" in patch || written.status === 204)
      return { kind: "ok", enabled: null };
    if (written.status !== 200) return { kind: "failed", mayHaveLanded };
    const confirmed = writtenEnablementSchema.safeParse(
      JSON.parse(await untilAborted(written.text(), abort.signal)),
    );
    if (!confirmed.success) return { kind: "failed", mayHaveLanded };
    return { kind: "ok", enabled: confirmed.data.item.value.enabled };
  } catch (error) {
    if (error instanceof WriteSignInEndedError) throw error;
    return { kind: "failed", mayHaveLanded };
  } finally {
    abort.clear();
  }
}

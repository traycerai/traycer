import { z } from "zod";
import type { ProviderProfileAccentColor } from "@traycer/protocol/host/provider-schemas";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { PATH_ID_PATTERN } from "./path-id";
import {
  expectedHostHeaders,
  isHostNotBound,
  writeForExpectedHost,
  type EnvironmentWriteTarget,
  type ExpectedHost,
} from "../environment/expected-host";

type ProfileRecordWriteFailure =
  | { readonly kind: "forbidden" }
  | { readonly kind: "conflict" }
  | { readonly kind: "failed" };

type ProfileRecordSessionFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not-found" };

/** `enabled` is what authn answered the record now holds, not what was asked for. */
export type ProfileRecordEnablementResult =
  | { readonly kind: "ok"; readonly enabled: boolean }
  | ProfileRecordWriteFailure;

export type ProfileRecordColorResult =
  | { readonly kind: "ok" }
  | ProfileRecordWriteFailure;

type ProfileRecordEnabledWriteResult =
  | ProfileRecordEnablementResult
  | ProfileRecordSessionFailure;

/** `written` is the body of a 200, the item as authn now holds it; null for any other success. */
type ProfileRecordItemWriteResult =
  | { readonly kind: "ok"; readonly written: unknown }
  | ProfileRecordSessionFailure
  | ProfileRecordWriteFailure;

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
  ): Promise<ProfileRecordColorResult>;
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
 * retry is the one a `host_not_bound` refusal earns.
 */
export async function setProfileRecordEnabledViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  harnessId: string,
  profileId: string,
  enabled: boolean,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordEnabledWriteResult> {
  const result = await writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    environmentId,
    harnessId,
    profileId,
    patch: { enabled },
    expectedHost,
    callerSignal,
  });
  if (result.kind !== "ok") return result;
  // The caller hands this value on as the cloud's, so an answer without it confirms nothing.
  const confirmed = writtenEnablementSchema.safeParse(result.written);
  return confirmed.success
    ? { kind: "ok", enabled: confirmed.data.item.value.enabled }
    : { kind: "failed" };
}

export async function setProfileRecordColorViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  harnessId: string,
  change: ProfileRecordColorChange,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordColorResult> {
  const result = await writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    environmentId,
    harnessId,
    profileId: change.profileId,
    patch: { color: change.color },
    expectedHost,
    callerSignal,
  });
  if (result.kind === "unauthorized" || result.kind === "not-found")
    return { kind: "failed" };
  return result.kind === "ok" ? { kind: "ok" } : result;
}

interface ProfileRecordItemWrite {
  readonly authnBaseUrl: string;
  readonly bearerToken: string;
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
 * Both edits read the exact record's item and preserve every other value. A
 * retry after `host_not_bound` reads the item again; a refusal that stands
 * answers as any other 409 does.
 */
async function writeProfileRecordItem(
  input: ProfileRecordItemWrite,
): Promise<ProfileRecordItemWriteResult> {
  const answer = await writeForExpectedHost(
    input.environmentId,
    input.expectedHost,
    (hostId) => writeProfileRecordItemIn(input, hostId),
    (written) => written.kind === "host-not-bound",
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
  if (!PATH_ID_PATTERN.test(environmentId)) return { kind: "failed" };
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
        headers,
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (listed.status === 401) return { kind: "unauthorized" };
    if (listed.status === 403) return { kind: "forbidden" };
    if (listed.status === 404) return { kind: "not-found" };
    if (!listed.ok) return { kind: "failed" };
    const body: unknown = JSON.parse(
      await untilAborted(listed.text(), abort.signal),
    );
    const parsed = itemsSchema.safeParse(body);
    if (!parsed.success) return { kind: "failed" };
    const key = `${harnessId}:${profileId}`;
    const item = parsed.data.items.find(
      (entry) => entry.kind === "managed_profile" && entry.key === key,
    );
    if (item === undefined) return { kind: "conflict" };
    const value = item.value;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { kind: "failed" };
    }
    const written = await untilAborted(
      fetch(new URL(`${itemsUrl.pathname}/managed_profile`, base), {
        method: "PUT",
        headers: { ...headers, ...expectedHostHeaders(hostId) },
        body: JSON.stringify({
          key,
          os: null,
          value: { ...value, ...patch },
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
    if (!written.ok) return { kind: "failed" };
    if (written.status !== 200) return { kind: "ok", written: null };
    const answered: unknown = JSON.parse(
      await untilAborted(written.text(), abort.signal),
    );
    return { kind: "ok", written: answered };
  } catch {
    return { kind: "failed" };
  } finally {
    abort.clear();
  }
}

import { z } from "zod";
import type { ProviderProfileAccentColor } from "@traycer/protocol/host/provider-schemas";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { PATH_ID_PATTERN } from "./path-id";

type ProfileRecordEnablementFailure =
  | { readonly kind: "forbidden" }
  | { readonly kind: "conflict" }
  | { readonly kind: "failed" };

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
    environmentId: string,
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
    environmentId: string,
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

/** A revision-checked edit on the person's session; no retry or local write. */
export function setProfileRecordEnabledViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  harnessId: string,
  profileId: string,
  enabled: boolean,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordItemWriteResult> {
  return writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    environmentId,
    harnessId,
    profileId,
    patch: { enabled },
    callerSignal,
  });
}

export async function setProfileRecordColorViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  harnessId: string,
  change: ProfileRecordColorChange,
  callerSignal: AbortSignal | null,
): Promise<ProfileRecordEnablementResult> {
  const result = await writeProfileRecordItem({
    authnBaseUrl,
    bearerToken,
    environmentId,
    harnessId,
    profileId: change.profileId,
    patch: { color: change.color },
    callerSignal,
  });
  if (result.kind === "unauthorized" || result.kind === "not-found")
    return { kind: "failed" };
  return result.kind === "ok" ? { kind: "ok" } : result;
}

/** Both edits read the exact record's item and preserve every other value. */
async function writeProfileRecordItem(input: {
  readonly authnBaseUrl: string;
  readonly bearerToken: string;
  readonly environmentId: string;
  readonly harnessId: string;
  readonly profileId: string;
  readonly patch:
    | { readonly enabled: boolean }
    | { readonly color: ProviderProfileAccentColor };
  readonly callerSignal: AbortSignal | null;
}): Promise<ProfileRecordItemWriteResult> {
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
        headers,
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
    if (written.status === 409) return { kind: "conflict" };
    if (!written.ok) return { kind: "failed" };
    if ("color" in patch || written.status === 204)
      return { kind: "ok", enabled: null };
    if (written.status !== 200) return { kind: "failed" };
    const confirmed = writtenEnablementSchema.safeParse(
      JSON.parse(await untilAborted(written.text(), abort.signal)),
    );
    if (!confirmed.success) return { kind: "failed" };
    return { kind: "ok", enabled: confirmed.data.item.value.enabled };
  } catch {
    return { kind: "failed" };
  } finally {
    abort.clear();
  }
}

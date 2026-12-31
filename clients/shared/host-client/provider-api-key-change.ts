import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { z } from "zod";
import type {
  ProvidersSetApiKeyResponse,
  ProvidersBeginApiKeyChangeResponse,
  ProviderId,
  ProvidersSettleApiKeyChangeResponse,
  ProvidersSettleApiKeyChangeRequest,
} from "@traycer/protocol/host/provider-schemas";
import type { HostRequester } from "./host-client";
import { HostRpcError } from "../host-transport/host-messenger";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { isRedirectAnswer } from "../auth/redirect-answer";
import { hostAnswerMissing } from "./host-answer-missing";
import { PATH_ID_PATTERN } from "./path-id";
import {
  expectedHostHeaders,
  isHostNotBound,
  writeForExpectedHost,
  type EnvironmentWriteTarget,
  type ExpectedHost,
} from "../environment/expected-host";
type ProviderApiKeyChangeHost = Pick<
  HostRequester<HostRpcRegistry>,
  "request" | "getRequestContext"
>;
export interface ProviderApiKeyChangeOutcome {
  /** Null when the cloud change landed and the host's settle answer never came. */
  readonly response: ProvidersSetApiKeyResponse | null;
  readonly result: ProvidersSettleApiKeyChangeResponse["result"] | null;
}

/** Client-only completion data; the released host mutation responses stay unchanged. */
export interface ProviderApiKeyChangeResponse {
  readonly state: ProvidersSetApiKeyResponse["state"] | null;
  readonly keyChangeResult:
    | ProvidersSettleApiKeyChangeResponse["result"]
    | null;
}

/**
 * The environment holds the change and this computer has not confirmed it:
 * the host finishes it from the record once it reads the change.
 */
const SETTLE_UNANSWERED: ProviderApiKeyChangeOutcome = {
  response: null,
  result: "unavailable",
};

/** A team page cannot send a key after its computer changes environments. */
export class ProviderApiKeyEnvironmentChangedError extends HostRpcError {
  constructor(action: "set" | "clear") {
    super({
      code: "RPC_ERROR",
      requestId: "provider-key-change",
      method:
        action === "set" ? "providers.setApiKey" : "providers.clearApiKey",
      message: "Provider key change failed",
      fatalDetails: null,
    });
  }
}

/** The key travels to the computer only on the released legacy path. */
export async function changeProviderApiKey(
  host: ProviderApiKeyChangeHost,
  records: ProviderKeyRecordClient,
  providerId: ProviderId,
  change: ProviderApiKeyChange,
  expectedEnvironmentId: string | null,
  expectedHost: ExpectedHost | null,
): Promise<ProviderApiKeyChangeOutcome> {
  const legacy = async (): Promise<ProviderApiKeyChangeOutcome> => ({
    response:
      change.action === "set"
        ? await host.request("providers.setApiKey", {
            providerId,
            apiKey: change.apiKey,
          })
        : await host.request("providers.clearApiKey", { providerId }),
    result: null,
  });
  if (!isProviderKeyProviderId(providerId)) {
    if (expectedEnvironmentId !== null)
      throw new ProviderApiKeyEnvironmentChangedError(change.action);
    return legacy();
  }
  const context = host.getRequestContext();
  let begin: ProvidersBeginApiKeyChangeResponse;
  try {
    begin = await host.request("providers.beginApiKeyChange", { providerId });
  } catch (error) {
    if (error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED") {
      if (expectedEnvironmentId !== null)
        throw new ProviderApiKeyEnvironmentChangedError(change.action);
      return legacy();
    }
    throw error;
  }
  if (
    expectedEnvironmentId !== null &&
    (begin.mode === "legacy" || begin.environmentId !== expectedEnvironmentId)
  ) {
    throw new ProviderApiKeyEnvironmentChangedError(change.action);
  }
  if (begin.mode === "legacy") return legacy();
  const method =
    change.action === "set" ? "providers.setApiKey" : "providers.clearApiKey";
  if (
    context === null ||
    context.abortSignal.aborted ||
    !context.cloudAuthorized ||
    host.getRequestContext() !== context
  ) {
    throw changeRefusal(method, "UNAUTHORIZED");
  }
  const accepted = await records.changeProviderKeyRecord(
    { environmentId: begin.environmentId, expectedHost },
    providerId,
    change,
    context.abortSignal,
  );
  if (
    host.getRequestContext() !== context ||
    context.abortSignal.aborted ||
    !context.cloudAuthorized
  ) {
    if (accepted.kind === "record") return SETTLE_UNANSWERED;
    throw changeRefusal(method, "UNAUTHORIZED");
  }
  if (accepted.kind === "legacy") return legacy();
  if (accepted.kind === "refused") throw changeRefusal(method, accepted.code);
  const common = { providerId, changeToken: begin.changeToken };
  let request: ProvidersSettleApiKeyChangeRequest;
  if (accepted.kind === "record") {
    request = {
      ...common,
      action: change.action,
      recordId: accepted.record.profileId,
      signInNumber: accepted.record.signInNumber,
      recordRevision: accepted.record.recordRevision,
    };
  } else if (change.action === "clear") {
    request = {
      ...common,
      action: "clear",
      recordId: null,
      signInNumber: null,
      recordRevision: null,
    };
  } else {
    throw changeRefusal(method, "RPC_ERROR");
  }
  let settled: ProvidersSettleApiKeyChangeResponse;
  try {
    settled = await host.request("providers.settleApiKeyChange", request);
  } catch (error) {
    if (accepted.kind === "record" && hostAnswerMissing(error))
      return SETTLE_UNANSWERED;
    throw error;
  }
  return { response: { state: settled.state }, result: settled.result };
}

function changeRefusal(
  method: string,
  code: "UNAUTHORIZED" | "FORBIDDEN" | "RPC_ERROR",
): HostRpcError {
  return new HostRpcError({
    code,
    requestId: "provider-key-change",
    method,
    message: "Provider key change failed",
    fatalDetails: null,
  });
}

const providerKeyProviderIdSchema = z.enum([
  "cursor",
  "openrouter",
  "huggingface",
  "amp",
  "kiro",
  "droid",
  "antigravity",
]);
export type ProviderKeyProviderId = z.infer<typeof providerKeyProviderIdSchema>;

export type ProviderApiKeyChange =
  | { readonly action: "set"; readonly apiKey: string }
  | { readonly action: "clear" };

const revisionSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
const recordSchema = z.strictObject({
  profileId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  providerId: providerKeyProviderIdSchema,
  state: z.enum(["live", "removed"]),
  signInNumber: revisionSchema,
  recordRevision: revisionSchema,
  personIntentNumber: revisionSchema,
});
export type ProviderKeyRecord = z.infer<typeof recordSchema>;

export type ProviderKeyRecordChangeResult =
  | { readonly kind: "record"; readonly record: ProviderKeyRecord }
  | { readonly kind: "absent" }
  | { readonly kind: "legacy" }
  | {
      readonly kind: "refused";
      readonly code: "UNAUTHORIZED" | "FORBIDDEN" | "RPC_ERROR";
    };

export interface ProviderKeyRecordClient {
  changeProviderKeyRecord(
    target: EnvironmentWriteTarget,
    providerId: ProviderKeyProviderId,
    change: ProviderApiKeyChange,
    callerSignal: AbortSignal | null,
  ): Promise<ProviderKeyRecordChangeResult>;
}

/** The broker's error body is used only to distinguish absence from an older server. */
const codedBodySchema = z.object({ code: z.string() });
const keySchema = z.string().regex(/^[\x21-\x7e]{1,4096}$/);

export function isProviderKeyProviderId(
  providerId: string,
): providerId is ProviderKeyProviderId {
  return providerKeyProviderIdSchema.safeParse(providerId).success;
}

/**
 * Nothing is queued. The only retry is the one a `host_not_bound` refusal earns,
 * once, in the environment the computer is in now, and only while
 * `signInCurrent` says the sign-in `bearerToken` is from still sends.
 */
export async function changeProviderKeyRecordViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signInCurrent: () => boolean,
  environmentId: string,
  providerId: ProviderKeyProviderId,
  change: ProviderApiKeyChange,
  expectedHost: ExpectedHost | null,
  callerSignal: AbortSignal | null,
): Promise<ProviderKeyRecordChangeResult> {
  if (change.action === "set" && !keySchema.safeParse(change.apiKey).success) {
    return { kind: "refused", code: "RPC_ERROR" };
  }
  const answer = await writeForExpectedHost(
    { environmentId, expectedHost },
    (hostId) =>
      sendProviderKeyChange(
        authnBaseUrl,
        bearerToken,
        environmentId,
        providerId,
        change,
        hostId,
        callerSignal,
      ),
    (sent) => sent.kind === "host-not-bound",
    signInCurrent,
  );
  return answer.kind === "host-not-bound"
    ? { kind: "refused", code: "RPC_ERROR" }
    : answer;
}

async function sendProviderKeyChange(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
  providerId: ProviderKeyProviderId,
  change: ProviderApiKeyChange,
  hostId: string | null,
  callerSignal: AbortSignal | null,
): Promise<
  ProviderKeyRecordChangeResult | { readonly kind: "host-not-bound" }
> {
  if (!PATH_ID_PATTERN.test(environmentId)) {
    return { kind: "refused", code: "RPC_ERROR" };
  }
  const abort = composeRequestAbort(callerSignal, 15_000);
  try {
    const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
    const url = new URL(
      `api/v3/environments/${encodeURIComponent(environmentId)}/provider-keys/${providerId}`,
      base,
    );
    const response = await untilAborted(
      fetch(url, {
        method: change.action === "set" ? "PUT" : "DELETE",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          ...expectedHostHeaders(hostId),
        },
        // A clear carries no payload, but a request without one must not leave
        // its content type to the platform, and authn refuses a JSON type with
        // an empty body; so it sends the empty object, which the route ignores.
        body:
          change.action === "set"
            ? JSON.stringify({ key: change.apiKey, onlyIfAbsent: false })
            : "{}",
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (isRedirectAnswer(response.status)) {
      return { kind: "refused", code: "RPC_ERROR" };
    }
    if (response.status === 401)
      return { kind: "refused", code: "UNAUTHORIZED" };
    if (response.status === 403) return { kind: "refused", code: "FORBIDDEN" };
    const text = await untilAborted(response.text(), abort.signal);
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* An older server may answer with an empty or non-JSON body. */
    }
    if (isHostNotBound(response.status, body))
      return { kind: "host-not-bound" };
    if (response.status === 404) {
      const coded = codedBodySchema.safeParse(body);
      if (!coded.success) return { kind: "legacy" };
      if (
        change.action === "clear" &&
        coded.data.code === "profile_record_not_found"
      ) {
        return { kind: "absent" };
      }
      return { kind: "refused", code: "RPC_ERROR" };
    }
    if (response.status !== 200) return { kind: "refused", code: "RPC_ERROR" };
    const record = recordSchema.safeParse(body);
    if (
      !record.success ||
      record.data.providerId !== providerId ||
      record.data.state !== (change.action === "set" ? "live" : "removed")
    ) {
      return { kind: "refused", code: "RPC_ERROR" };
    }
    return { kind: "record", record: record.data };
  } catch {
    return { kind: "refused", code: "RPC_ERROR" };
  } finally {
    abort.clear();
  }
}

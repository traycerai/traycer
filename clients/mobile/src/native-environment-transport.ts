import { SCOPED_METHODS_RESPONSE_HEADER } from "@traycer/protocol/auth/user-record-negotiation";
import { Capacitor, CapacitorHttp, type HttpResponse } from "@capacitor/core";
import { addBreadcrumb, type SeverityLevel } from "@sentry/browser";
import {
  MAX_FAILURE_BODY_BYTES,
  type EnvironmentTransport,
} from "@traycer-clients/shared/environment/environment-cloud";

/**
 * Every method, GET included, goes to the native request with redirects disabled:
 * Capacitor's patched `fetch` follows them. A failure rejects with nothing of the
 * request or its answer in its text. The native layer has no stream or size limit,
 * so a failure's body cap applies after the body arrives; a success is kept whole.
 */
export const nativeEnvironmentTransport: EnvironmentTransport = async (
  request,
) => {
  let answer: NativeAnswer;
  try {
    answer = await nativeRequest({
      url: request.url,
      method: request.method,
      headers: request.headers,
      data: request.body,
    });
  } catch {
    throw new Error("The request was not answered.");
  }
  const text = answer.text;
  const success = answer.status >= 200 && answer.status < 300;
  const overCap =
    !success &&
    new TextEncoder().encode(text).byteLength > MAX_FAILURE_BODY_BYTES;
  const methods = Object.entries(answer.headers).find(
    ([key]) => key.toLowerCase() === SCOPED_METHODS_RESPONSE_HEADER,
  )?.[1];
  return {
    status: answer.status,
    text: overCap ? null : text,
    ...(methods ? { scopedMethods: methods } : {}),
  };
};

/**
 * One request as the native layer sends it: `data` is the body (a string, or
 * a JSON value it serializes for `application/json`), or null for none.
 */
export interface NativeRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly data: unknown;
}

export interface NativeAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

export type NativeRequester = (request: NativeRequest) => Promise<NativeAnswer>;

/**
 * The phone's one native request: sent once, with redirects disabled, so a
 * 3xx is the answer. It rejects when nothing answered.
 */
export const nativeRequest: NativeRequester = async (request) => {
  let answer: HttpResponse;
  try {
    answer = await CapacitorHttp.request({
      url: request.url,
      method: request.method,
      headers: { ...request.headers },
      ...(request.data === null ? {} : { data: request.data }),
      disableRedirects: true,
      responseType: "text",
    });
  } catch (error) {
    recordNetworkBreadcrumb(request, null);
    throw error;
  }
  recordNetworkBreadcrumb(request, answer.status);
  return {
    status: answer.status,
    headers: answer.headers,
    text: textOf(answer.data),
  };
};

/**
 * The network half of a report's trail. Every request sent here bypasses the
 * SDK's own `fetch` wrapper - a `redirect: "manual"` fetch is handed over by
 * `manual-redirect-fetch.ts` underneath it, and the environment transport
 * calls this directly - and those are all of the app's authenticated cloud
 * calls, so without this entry a report shows no network activity at all.
 *
 * The same shape the SDK records for a `fetch`, so Sentry lists it as an HTTP
 * request: method, URL and status, `error` when nothing answered. Recorded
 * through `addBreadcrumb`, so the shell's `beforeBreadcrumb` cuts the URL to
 * its origin before it is kept: no path and no query, so no identifier and no
 * sign-in code. Nothing is kept while reporting is off.
 *
 * Native only: in the dev browser Capacitor's web implementation sends
 * through the global `fetch`, which the SDK already records.
 */
function recordNetworkBreadcrumb(
  request: NativeRequest,
  status: number | null,
): void {
  try {
    if (!Capacitor.isNativePlatform()) return;
    addBreadcrumb({
      category: "fetch",
      type: "http",
      level: breadcrumbLevelOf(status),
      data: {
        method: request.method.toUpperCase(),
        url: request.url,
        ...(status === null ? {} : { status_code: status }),
      },
    });
  } catch {
    // A hook inside the SDK can throw, and so can the platform read, and a
    // trail entry is never worth changing what the request itself answered.
  }
}

/**
 * The SDK's own rule for an HTTP entry, plus an unanswered request as an
 * error: 5xx errors, 4xx warns, anything else is plain.
 */
function breadcrumbLevelOf(status: number | null): SeverityLevel | undefined {
  if (status === null || status >= 500) return "error";
  if (status >= 400) return "warning";
  return undefined;
}

/** The native layer parses a JSON answer whatever `responseType` asks; this undoes it. */
function textOf(data: unknown): string {
  if (typeof data === "string") return data;
  if (data === null || data === undefined) return "";
  return JSON.stringify(data);
}

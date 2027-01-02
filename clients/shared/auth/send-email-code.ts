import { requestAuthnJson } from "./authn-json-request";

export type SendEmailCodeFetchResult =
  | { readonly kind: "sent" }
  /** Refused without a reason: the address, or too many codes for it. */
  | { readonly kind: "not-sent" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/**
 * Emails a code to `email`, which shows that the person reads that address.
 * While an earlier code for it still works, that one is sent again.
 */
export async function sendEmailCodeViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  email: string,
): Promise<SendEmailCodeFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: "api/user/email-verification",
    method: "POST",
    body: JSON.stringify({ email, resend: true }),
    bearerToken,
    signal: null,
  });
  if (answer === null) return { kind: "network-error" };
  const { status, body } = answer;
  if (status >= 200 && status < 300) {
    return typeof body === "object" &&
      body !== null &&
      "success" in body &&
      body.success === true
      ? { kind: "sent" }
      : { kind: "not-sent" };
  }
  switch (status) {
    case 400:
      return { kind: "not-sent" };
    case 401:
    case 403:
      return { kind: "unauthorized" };
    default:
      return { kind: "network-error" };
  }
}

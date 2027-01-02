import { requestAuthnJson, saysSuccess } from "./authn-json-request";

/** The new address, and the code that was sent to it. */
export interface UserEmailChange {
  readonly email: string;
  readonly code: string;
}

export type UpdateUserEmailFetchResult =
  | { readonly kind: "ok" }
  | { readonly kind: "step-up-required" }
  | { readonly kind: "address-in-use" }
  | { readonly kind: "code-wrong" }
  | { readonly kind: "code-expired" }
  /** Five wrong codes: no code for this address is accepted for a while. */
  | { readonly kind: "code-locked" }
  /** Refused by a server that doesn't say why. */
  | { readonly kind: "code-refused" }
  | { readonly kind: "invalid-email" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

function stringField(body: unknown, field: "error" | "reason"): string | null {
  const value: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, field)
      : undefined;
  return typeof value === "string" ? value : null;
}

function refusedChange(body: unknown): UpdateUserEmailFetchResult {
  switch (stringField(body, "reason")) {
    case "code_wrong":
      return { kind: "code-wrong" };
    case "code_expired":
      return { kind: "code-expired" };
    case "too_many_tries":
      return { kind: "code-locked" };
    default:
      return stringField(body, "error") === "Invalid OTP"
        ? { kind: "code-refused" }
        : { kind: "invalid-email" };
  }
}

/**
 * Changes the account's email. `bearerToken` is the confirm credential when
 * the shell holds one. A `network-error` can follow a change that was made.
 */
export async function updateUserEmailViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  change: UserEmailChange,
): Promise<UpdateUserEmailFetchResult> {
  const answer = await requestAuthnJson({
    authnBaseUrl,
    path: "api/user/update-email",
    method: "POST",
    body: JSON.stringify({ email: change.email, otp: change.code }),
    bearerToken,
    signal: null,
  });
  if (answer === null) return { kind: "network-error" };
  const { status, body } = answer;
  if (status >= 200 && status < 300) {
    return saysSuccess(body) ? { kind: "ok" } : { kind: "network-error" };
  }
  switch (status) {
    case 400:
      return refusedChange(body);
    case 401:
    case 403:
      return stringField(body, "reason") === "step_up_required"
        ? { kind: "step-up-required" }
        : { kind: "unauthorized" };
    case 409:
      return { kind: "address-in-use" };
    default:
      return { kind: "network-error" };
  }
}

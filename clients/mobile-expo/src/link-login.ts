import {
  claimLinkLoginCodeViaHttp,
  linkLoginTokenViaHttp,
  parseLinkLoginInput,
} from "@traycer-clients/shared/auth/link-login";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { shippedConfig } from "../../mobile/scripts/shipped-config";

export const stagingConfig = shippedConfig(
  "staging",
  { sentryDsn: "", sentryRelease: "", buildCommit: "" },
  "",
);
const platformOrigin = new URL(stagingConfig.signInUrl).origin;

// Only explicitly authored copy can reach the sign-in surface. In particular,
// a parser or native networking error can contain the entire scanned payload.
export class SignInError extends Error {}

export function stagingPage(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      url.origin === platformOrigin &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url
      : null;
  } catch {
    return null;
  }
}

export function linkCode(raw: string): string | null {
  if (raw.length > 512) return null;
  const input = raw.trim();
  if (!/^[a-z0-9 -]+$/i.test(input)) {
    const page = stagingPage(input);
    if (!page || page.searchParams.getAll("code").length !== 1) return null;
  }
  return parseLinkLoginInput(input);
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

const invalid =
  "That code is invalid, expired, or already used. Scan the fresh one on the desktop and try again.";
const offline =
  "Couldn’t reach the sign-in service. Check your connection and try again.";
const timeout =
  "No approval arrived in time. Scan a fresh code and confirm on your computer.";

export async function approvedLinkToken(
  raw: string,
  signal: AbortSignal,
  showMatchCode: (matchCode: string | null) => void,
): Promise<string> {
  const code = linkCode(raw);
  if (!code)
    throw new SignInError(
      "That doesn’t look like a link code. Scan the QR, or copy the code shown under it.",
    );
  if (signal.aborted) throw new SignInError("Sign-in canceled.");
  const { authnBaseUrl } = stagingConfig;
  // The shared link endpoints own their request timeout. Cancellation abandons
  // the result immediately, even when a request is already in flight.
  const claim = await untilAborted(
    claimLinkLoginCodeViaHttp(authnBaseUrl, code, null),
    signal,
  );
  if (signal.aborted) throw new SignInError("Sign-in canceled.");
  switch (claim.kind) {
    case "network-error":
      throw new SignInError(offline);
    case "invalid-code":
      throw new SignInError(invalid);
    case "rate-limited":
      throw new SignInError(
        "Too many attempts from this network. Wait a minute and try again.",
      );
  }

  const deadline = Date.now() + 120_000;
  const interval = Math.max(1000, claim.pollIntervalSeconds * 1000);
  let wait = interval;
  let failures = 0;
  showMatchCode(claim.matchCode);
  while (!signal.aborted && Date.now() < deadline) {
    await pause(Math.min(wait, deadline - Date.now()), signal);
    if (signal.aborted || Date.now() >= deadline) break;
    const result = await untilAborted(
      linkLoginTokenViaHttp(authnBaseUrl, claim.secret),
      signal,
    );
    if (signal.aborted || Date.now() >= deadline) break;
    if (result.kind !== "network-error") failures = 0;
    switch (result.kind) {
      case "authorized":
        return result.response.token;
      case "access-denied":
        throw new SignInError("The sign-in was rejected on your computer.");
      case "invalid-code":
        throw new SignInError(invalid);
      case "network-error":
        if (++failures >= 3) throw new SignInError(offline);
        break;
      case "slow-down":
        wait = Math.max(
          1000,
          (result.retryAfterSeconds ?? claim.pollIntervalSeconds) * 1000,
        );
        break;
      case "authorization-pending":
        wait = interval;
        break;
    }
  }
  throw new SignInError(signal.aborted ? "Sign-in canceled." : timeout);
}

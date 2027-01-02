import {
  isManagedSignIn,
  managedSignInRefusal,
} from "../internal/managed-host-auth";
import { spawn } from "node:child_process";
import { hostname, platform as osPlatform } from "node:os";
import type { MutationResult } from "@traycer/protocol/config/credentials-mutation";
import {
  applySlowDown,
  createPollSchedule,
  DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
  type DevicePollSchedule,
  isDeviceExpired,
  pollDeviceToken,
  resetPollInterval,
  startDeviceAuthorization,
} from "../../../shared/auth/device-auth";
import {
  credentialsIdentityFromAuthenticatedUser,
  validateAuthTokenIdentityAccessOnly,
} from "../../../shared/auth/auth-validation";
import { config } from "../config";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import { forgetCliHostTokens } from "../internal/cli-host-tokens";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { CommandContext } from "../runner/runner";
import { clearDiskChatPartCache } from "../store/chat-part-cache";
import type { StoredCredentials } from "../store/credentials";
import { runWithCliStore, withCommitRetry } from "../store/credentials-store";
import {
  personalTakeoverFor,
  preparePersonalTakeover,
  signInPairFingerprint,
} from "../../../shared/auth/personal-takeover";
import { hostEnrollmentRecordPath, cliChatPartCacheDir } from "../store/paths";

interface LoginSuccess {
  readonly confirmedTakeover?: true;
  readonly token: string;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  };
  readonly authnBaseUrl: string;
}

// Without --token, use the OAuth 2.0 Device Authorization Grant (RFC 8628).
// Headless users open the verification URL and enter the code on another
// device while the CLI polls. The locked signIn mutation stores the token
// pair in the same StoredCredentials format the host reads.
export async function runDeviceAuthFlow(
  ctx: CommandContext,
  source: "login" | "install",
): Promise<LoginSuccess> {
  if (isManagedSignIn()) throw managedSignInRefusal();
  if (ctx.runtime.json && ctx.runtime.noProgress) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "Omit --no-progress so JSON sign-in can show the approval link and code.",
      details: null,
      exitCode: 1,
    });
  }
  const { authnBaseUrl } = config;

  const scoped =
    source === "login"
      ? await personalTakeoverFor(hostEnrollmentRecordPath(config.environment))
      : null;
  const authorization = await startDeviceAuthorization(
    authnBaseUrl,
    {
      clientId: "cli",
      hostLabel: hostname(),
      ...(scoped && { takeover: scoped.request }),
    },
    // No expiry deadline exists yet (it comes from this very response); a
    // bounded timeout still stops `/device/authorize` hanging the CLI forever.
    { signal: undefined, timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS },
  );
  if (authorization.kind === "network-error") {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NETWORK,
      message: "Could not reach Traycer to start sign-in; check your network.",
      details: null,
      exitCode: 2,
    });
  }

  const {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete,
    expiresInSeconds,
    intervalSeconds,
  } = authorization;

  // Always print the code + URL. `humanRequired` survives `--quiet` (the prompt
  // is load-bearing - the user can't proceed without it) and is a no-op in JSON
  // mode so the NDJSON stream stays clean; the structured `progress` event below
  // carries the same instruction for JSON consumers.
  ctx.output.humanRequired(
    `To sign in, open this URL in a browser on any device:\n` +
      `  ${verificationUri}\n` +
      `and enter the code:\n` +
      `  ${userCode}\n\n` +
      `Or open this one-click link directly:\n` +
      `  ${verificationUriComplete}`,
  );
  ctx.progress({
    stage: "authorization-pending",
    message: `Waiting for approval at ${verificationUri} (code: ${userCode})`,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });

  // Best-effort: open the one-click link locally. On a headless box the spawn
  // simply fails and is swallowed - the printed code + URL above is the
  // guaranteed path, so there is no fallback notice to print here.
  openInBrowser(verificationUriComplete);

  const schedule = createPollSchedule({
    intervalSeconds,
    expiresInSeconds,
    startedAtMs: Date.now(),
  });
  const tokens = await pollUntilAuthorized(authnBaseUrl, deviceCode, schedule);

  // The device flow just minted a FRESH pair, so an access-only `/user` probe
  // validates it without ever spending the refresh token (§3/§7). No
  // stale-access fallback-refresh belongs here: a freshly-minted token that
  // fails to validate is a genuine rejection, not an expiry to refresh past.
  const validation = await validateAuthTokenIdentityAccessOnly(
    authnBaseUrl,
    tokens.token,
    null,
  );
  if (validation.kind === "network-error") {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NETWORK,
      message: "Sign-in succeeded but Traycer is unreachable.",
      details: null,
      exitCode: 2,
    });
  }
  if (validation.kind !== "valid") {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message: "Sign-in succeeded but the token was rejected by Traycer.",
      details: null,
      exitCode: 1,
    });
  }

  const user = credentialsIdentityFromAuthenticatedUser(validation.user);
  const credentials: StoredCredentials = {
    token: tokens.token,
    refreshToken: tokens.refreshToken,
    savedAt: new Date().toISOString(),
    user,
  };
  const intentId = tokens.takeoverIntentId;
  const staged =
    scoped && intentId
      ? await preparePersonalTakeover(
          scoped,
          intentId,
          tokens.token,
          signInPairFingerprint(credentials),
        ).catch(() => null)
      : null;
  let confirmedTakeover = false;
  const persisted = await persistLoginCredentials(
    credentials,
    false,
    staged
      ? async (saved) => {
          confirmedTakeover = await staged
            .publish(saved, () => true)
            .catch(() => false);
        }
      : null,
  ).finally(() => staged?.dispose());
  if (persisted.outcome !== "applied") {
    throw cliError({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message:
        "Sign-in succeeded but the credentials could not be saved - please try again.",
      details: null,
      exitCode: 1,
    });
  }
  return {
    token: tokens.token,
    user,
    authnBaseUrl,
    ...(confirmedTakeover ? { confirmedTakeover: true } : {}),
  };
}

export async function persistLoginCredentials(
  credentials: StoredCredentials,
  keepStoredRefreshToken: boolean,
  onCommitted: ((saved: StoredCredentials) => Promise<void>) | null,
): Promise<MutationResult> {
  // The CLI no longer uses these cache files. Remove them before replacing
  // credentials so an interrupted commit leaves no cleanup step behind.
  await clearDiskChatPartCache(cliChatPartCacheDir());
  const { previous, persisted } = await runWithCliStore(async (store) => {
    const previous = await store.read().catch(() => null);
    const persisted = await withCommitRetry(
      () =>
        onCommitted
          ? store.signInObserved(credentials, ({ saved }) => onCommitted(saved))
          : store.signIn(credentials, keepStoredRefreshToken, null),
      null,
    );
    return { previous, persisted };
  });
  if (persisted.outcome === "applied" && previous !== null) {
    const departed = readAccessTokenFamilyId(previous.token);
    if (
      previous.user.id !== credentials.user.id ||
      departed !== readAccessTokenFamilyId(credentials.token)
    )
      await forgetCliHostTokens(previous.user.id, departed).catch(
        () => undefined,
      );
  }
  return persisted;
}

// Drives the `/device/token` poll loop until the request is approved, denied,
// or the `device_code` expires. Honors the server-supplied `interval`, backs
// off on `slow_down`, tolerates transient `network-error`s (keeps polling until
// expiry), and stops cleanly at `expires_in` instead of looping forever. Every
// one of the client's 7 poll variants is handled here.
async function pollUntilAuthorized(
  authnBaseUrl: string,
  deviceCode: string,
  initialSchedule: DevicePollSchedule,
): Promise<{ token: string; refreshToken: string; takeoverIntentId?: string }> {
  let schedule = initialSchedule;
  // Aborts any in-flight `/device/token` request once the device_code TTL
  // elapses, so a request stuck on a black-holed socket can't keep the expiry
  // check from ever running (it sits behind the awaited poll otherwise).
  const expiryController = new AbortController();
  const expiryTimer = setTimeout(
    () => expiryController.abort(),
    Math.max(0, schedule.expiresAtMs - Date.now()),
  );
  try {
    for (;;) {
      // Wait the (possibly backed-off) interval before each poll, then bail if
      // the device_code has expired so a never-approved request can't poll past
      // its TTL.
      await sleep(schedule.intervalMs);
      if (isDeviceExpired(schedule, Date.now())) {
        throw cliError({
          code: CLI_ERROR_CODES.AUTH_REJECTED,
          message:
            "Sign-in request expired before it was approved - re-run `traycer login` to try again.",
          details: null,
          exitCode: 1,
        });
      }

      const poll = await pollDeviceToken(authnBaseUrl, deviceCode, "cli", {
        signal: expiryController.signal,
        timeoutMs: Math.max(
          schedule.intervalMs,
          DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
        ),
      });
      switch (poll.kind) {
        case "authorized":
          return poll;
        case "authorization-pending":
          // Not approved yet - and the server accepted this poll's pacing, so
          // decay any earlier slow_down widening back to the base interval.
          schedule = resetPollInterval(schedule);
          break;
        case "slow-down":
          // Polling too fast - widen the interval (honoring Retry-After).
          schedule = applySlowDown(schedule, poll.retryAfterSeconds);
          break;
        case "network-error":
          // Transient (transport blip or 5xx) - keep polling until expiry.
          break;
        case "access-denied":
          throw cliError({
            code: CLI_ERROR_CODES.AUTH_REJECTED,
            message: "Sign-in was denied. Re-run `traycer login` to try again.",
            details: null,
            exitCode: 1,
          });
        case "expired":
          throw cliError({
            code: CLI_ERROR_CODES.AUTH_REJECTED,
            message:
              "Sign-in request expired before it was approved - re-run `traycer login` to try again.",
            details: null,
            exitCode: 1,
          });
        case "invalid":
          throw cliError({
            code: CLI_ERROR_CODES.AUTH_REJECTED,
            message:
              "Sign-in request was rejected. Re-run `traycer login` to try again.",
            details: null,
            exitCode: 1,
          });
      }
    }
  } finally {
    clearTimeout(expiryTimer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Best-effort open of a URL in the platform browser. Errors (e.g. a headless
// box with no `xdg-open`) are swallowed: the device-flow prompt always prints
// the code + URL, so opening the browser is purely a convenience.
export function openInBrowser(url: string): void {
  const plat = osPlatform();
  // None of these openers route the URL through a shell: `open` / `xdg-open`
  // receive it as a plain argv entry, and on Windows `rundll32
  // url.dll,FileProtocolHandler` hands the URL to the protocol handler directly.
  // Even validated HTTP(S) URLs can contain shell metacharacters. Keep
  // server-supplied URLs out of shell command strings.
  const { cmd, args } =
    plat === "darwin"
      ? { cmd: "open", args: [url] }
      : plat === "win32"
        ? { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", url] }
        : { cmd: "xdg-open", args: [url] };
  try {
    const child = spawn(cmd, args, {
      stdio: "ignore",
      detached: true,
      windowsHide: plat === "win32",
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No browser available (headless) - the printed code + URL is the path.
  }
}

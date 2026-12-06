/**
 * How a host refuses a request that names a managed profile it cannot use,
 * and how a client recognizes that refusal (`transport/rpc/handler.ts`'s
 * profile arms).
 *
 * A host answers a caller that lists
 * `CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1` with a code for the account's
 * state (`PROFILE_NOT_FOUND`, `PROFILE_DISABLED`, `PROFILE_NOT_READY`,
 * `PROFILE_NOT_INHERITED`) and a sentence that names no account. Any other
 * caller gets the same sentence under the older code: `E_INVALID_ARGUMENT`
 * for an unknown, removed-folder or still-pending account, `RPC_ERROR` for
 * the rest. An account a person removed is refused under `removed-by-person`
 * with the unknown-profile template, which names the account's id.
 *
 * Older hosts send four fixed templates under `RPC_ERROR`, recognized here by
 * message. Each pattern allows the interpolated profile and provider ids and
 * anything the host appends after the first sentence (for example the
 * retained-worktree disclosure `agent-tui-prepare-launch-resolver.ts` adds).
 * The templates are coupled to the constructors of `ProfileNotFoundError`,
 * `ProfileTombstonedError`, `ProfileSetupPendingError` and
 * `ProfileNotSupportedByProviderError` in the host's `profile-resolver.ts`.
 *
 * Users: the CLI's host-error mapper (`traycer-cli/src/internal/host-rpc.ts`),
 * the GUI model picker's refusal row
 * (`gui-app/src/components/home/pickers/harness-model-picker-empty.tsx`), and
 * a calling host, which classifies a dialed refusal before adding the
 * destination to its message.
 */
const PROFILE_LIFECYCLE_MESSAGE_PATTERNS: ReadonlyArray<RegExp> = [
  /^No profile ".*" is registered for provider ".*"\./,
  /^Profile ".*" for provider ".*" was removed and can no longer be used\./,
  /^Profile ".*" for provider ".*" is still completing setup and cannot be used yet\./,
  /^Provider ".*" does not support managed profiles\./,
];

/**
 * The sentence a host gives for an account that no longer exists. A client
 * prints it for an account a person removed, whose refusal from a host names
 * the account's id.
 */
export const MISSING_PROFILE_MESSAGE =
  "That profile no longer exists. Choose a profile.";

/**
 * The sentence a host gives for an account that is not ready yet: under
 * `RPC_ERROR` while it installs, under `E_INVALID_ARGUMENT` while its setup is
 * pending, from a host that sends this client no code of its own.
 */
export const PROFILE_NOT_READY_MESSAGE =
  "The selected provider profile is not ready yet. Try again shortly.";

/**
 * A host's label for a model list refused because its account was removed:
 * under `removed-by-person` for a person's removal, and under `RPC_ERROR` for
 * a retired folder.
 */
export const PROFILE_REMOVED_LABEL = "Was removed";

/**
 * True for a refusal of an account that is gone or not usable yet: the
 * `PROFILE_NOT_FOUND` or `PROFILE_NOT_READY` code, or an older host's
 * `RPC_ERROR` whose message is one of the four lifecycle templates. Any other
 * code, including `E_INVALID_ARGUMENT`, is false.
 */
export function isProfileLifecycleRejection(
  code: string,
  message: string,
): boolean {
  if (code === "PROFILE_NOT_FOUND" || code === "PROFILE_NOT_READY") return true;
  if (code !== "RPC_ERROR") return false;
  return PROFILE_LIFECYCLE_MESSAGE_PATTERNS.some((pattern) =>
    pattern.test(message),
  );
}

/**
 * True for a refusal of an account a person removed. Its code alone decides,
 * whatever the sentence; the sentence is not read and stays in the signature
 * for the callers that pass it. The CLI prints {@link MISSING_PROFILE_MESSAGE}
 * for it; the GUI keeps its own removed-profile handling.
 */
export function isRemovedProfileRefusal(
  code: string,
  _message: string,
): boolean {
  return code === "removed-by-person";
}

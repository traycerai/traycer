import { scopedToastChannel } from "@/lib/toast/toast-channel";

/*
 * Central registry of replacement-semantics toast channels. One place to see
 * every "this supersedes its prior state" toast id, and the single source of
 * truth for their prefixes. Add a new channel here rather than hand-rolling an
 * id string at the call site, so two emitters of the same thing can't drift
 * onto different ids and stack.
 *
 * Scope each entity-keyed channel by the id of the thing it describes (epic id,
 * host id, ...). Different entities stay independent; repeated signals for
 * the SAME entity replace in place.
 */

/**
 * Show the latest role per epic across upgrades and downgrades.
 */
export const epicRoleToast = scopedToastChannel("epic-role");

/**
 * One terminal notice per epic for deletion, revocation or failed access
 * on open.
 */
export const epicAccessToast = scopedToastChannel("epic-access");

/**
 * Stored-session rehydration failure. This is a global auth-state notice, so
 * repeated session-expired signals replace the prior toast instead of leaving
 * persistent inline sign-in copy behind.
 */
export const authSessionExpiredToast =
  scopedToastChannel("auth-session")("expired");

/** An interactive attempt failed while the saved session stayed open. */
export const authSignInFailureToast =
  scopedToastChannel("auth-session")("sign-in-failed");

/**
 * Repeat link-login QR scans on a signed-in phone get the same answer.
 */
export const linkLoginAlreadySignedInToast =
  scopedToastChannel("link-login")("already-signed-in");

/** An "Open in Traycer" link to a chat this person can't open. */
export const chatLinkRefusedToast = scopedToastChannel("chat-link")("refused");

/** An "Open in Traycer" link to a chat its task's lists do not hold. */
export const chatLinkMissingToast = scopedToastChannel("chat-link")("missing");

/**
 * A host this client refused because its published Noise static key no longer
 * matches the one pinned on first sight.
 * Per-host: repeated refusals of the same host say the same thing, and the
 * recovery is one decision, not a growing stack.
 */
export const hostKeyPinMismatchToast = scopedToastChannel("host-key-pin");

/**
 * Every server certificate this machine refused. Global, not server-scoped: a
 * router, a Wi-Fi sign-in page or a proxy answers for every server at once, so
 * all of them are one fault.
 */
export const insecureConnectionToast =
  scopedToastChannel("connection")("insecure");

/**
 * Main refused a cross-window auth-session projection this window pushed
 * (`WindowsBridgeAuthSessionBridge`) - the bearer failed verification, so the
 * sibling window did not adopt it. This refusal is global.
 */
export const authSessionRefusedToast =
  scopedToastChannel("auth-session")("refused");

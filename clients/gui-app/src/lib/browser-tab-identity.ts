import { isMobileApp } from "@/lib/mobile-app";
import {
  mobileWindowIdKey,
  persistKey,
  PERSIST_PREFIX,
} from "@/lib/persist/keys";

/**
 * THIS BROWSER TAB's stable identity.
 *
 * Share one id across consumers. If two tabs share a recovery partition,
 * saving or clearing a draft in one can overwrite unsaved work in the other.
 *
 * PER-TAB IDENTITY IS A CLAIM PROTOCOL, NOT A STORAGE CHOICE, and that is the
 * whole reason this is a module rather than a one-line `sessionStorage` read.
 * `sessionStorage` is per-tab in the sense that a reload keeps it and a sibling
 * tab does not see it - but Chrome and Firefox COPY it into a duplicated tab,
 * so a cached id alone can never tell a duplicate from its origin. The
 * `BroadcastChannel` claim below is what actually disambiguates: whichever tab
 * observes a live collision on its own id regenerates.
 *
 * KNOWN, SHARED, ACCEPTED: nothing reclaims the durable rows a retired tab id
 * leaves behind - not here, and not in `file-edit-recovery-store.ts`, which has
 * had this property since it was written. A consumer keying durable state by
 * this id inherits it rather than introducing it. The bound is one row per
 * browser-tab lifetime.
 *
 * THE INSTALLED MOBILE APP IS NOT A BROWSER TAB, and gets one id per install
 * from localStorage instead. Its WebView loses `sessionStorage` when the process
 * is killed, so the path above would mint an id per launch and rotate everything
 * keyed by it. It has one WebView and cannot duplicate it, so the claim protocol
 * has nothing to disambiguate there, and nothing ever regenerates this id. Ids
 * minted per launch before this existed are abandoned, not migrated: their pin
 * entries and recovery databases stay where they are, and nothing sweeps them.
 *
 * `"default"` is the last resort - no `window`, or storage denied - and it
 * deliberately collapses every such tab onto one identity: a caller that cannot
 * tell tabs apart must fail to the SAME shared answer every time rather than
 * mint a fresh id per call and fragment its own state.
 */

// BOTH NAMES ARE HISTORICAL AND STAY VERBATIM. They read as file-edit-recovery's
// own, and the identity is now shared - but renaming them would hand every tab
// already holding an id a fresh one on upgrade, orphaning the recovery
// partition an in-flight edit is filed under. The name is cosmetic; the
// continuity is not.
const BROWSER_TAB_PARTITION_KEY = persistKey("file-edit-recovery-tab");
const BROWSER_TAB_CLAIM_CHANNEL = `${PERSIST_PREFIX}:file-edit-recovery-tab-claim:v1`;

export function generateBrowserTabId(): string {
  // `crypto.randomUUID` throws in a non-secure (plain http) context rather
  // than being merely absent, so a bare feature check is not enough - a tab
  // on such an origin would otherwise always hit the catch below and
  // collapse onto the shared "default" partition, the exact clobber this
  // exists to prevent.
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    try {
      return crypto.randomUUID();
    } catch {
      // Fall through to the non-crypto id below.
    }
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function readClaimedTabId(data: unknown): string | null {
  if (data === null || typeof data !== "object") return null;
  const id = (data as { readonly id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

let currentBrowserTabId: string | null = null;
let tabClaimChannel: BroadcastChannel | null = null;
const identityListeners = new Set<() => void>();

/**
 * Subscribe to REGENERATION of this tab's identity, for `useSyncExternalStore`.
 *
 * Collisions resolve asynchronously. Subscribe so a mounted component
 * stops using the duplicate tab's id when this tab gets a new one.
 *
 * The rule that follows: anything keying COMPONENT state by this id subscribes;
 * anything reading it at the moment of an action may still just call
 * `browserTabId()`.
 */
export function subscribeBrowserTabId(listener: () => void): () => void {
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

function ensureTabClaimChannel(): BroadcastChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  if (tabClaimChannel !== null) return tabClaimChannel;
  try {
    const channel = new globalThis.BroadcastChannel(BROWSER_TAB_CLAIM_CHANNEL);
    channel.addEventListener("message", (event: MessageEvent<unknown>) => {
      const claimedId = readClaimedTabId(event.data);
      if (claimedId !== null && claimedId === currentBrowserTabId) {
        claimBrowserTabId(generateBrowserTabId());
      }
    });
    tabClaimChannel = channel;
  } catch {
    return null;
  }
  return tabClaimChannel;
}

/** Returns `null` when `sessionStorage` itself is unavailable/denied. */
function claimBrowserTabId(id: string): string | null {
  try {
    window.sessionStorage.setItem(BROWSER_TAB_PARTITION_KEY, id);
  } catch {
    return null;
  }
  // Only a REGENERATION notifies, never the first claim of a tab's life. That
  // first claim runs inside `browserTabId()`, which a subscriber calls from
  // `getSnapshot` - i.e. DURING render, where publishing a store change is not
  // allowed. A regeneration can only originate in the channel listener above,
  // which is asynchronous and safely outside every render.
  const regenerated =
    currentBrowserTabId !== null && currentBrowserTabId !== id;
  currentBrowserTabId = id;
  const channel = ensureTabClaimChannel();
  try {
    channel?.postMessage({ id });
  } catch {
    // Best-effort - a missed claim just means a duplicate tab isn't caught
    // until its own next regeneration cycle.
  }
  if (regenerated) {
    for (const listener of identityListeners) listener();
  }
  return id;
}

/** The installed app's per-install id. See the module comment for why. */
function readOrMintMobileWindowId(): string {
  try {
    const key = mobileWindowIdKey();
    const existing = window.localStorage.getItem(key);
    if (existing !== null && existing.length > 0) {
      currentBrowserTabId = existing;
      return existing;
    }
    const minted = generateBrowserTabId();
    window.localStorage.setItem(key, minted);
    currentBrowserTabId = minted;
    return minted;
  } catch {
    return "default";
  }
}

export function browserTabId(): string {
  if (typeof window === "undefined") return "default";
  if (currentBrowserTabId !== null) return currentBrowserTabId;
  // Read here rather than at module load: the Capacitor entry sets the flag
  // after the static import graph has evaluated, and this is first called no
  // earlier than a render or an action. `lib/host/client-identity.ts` relies on
  // the same ordering.
  if (isMobileApp()) return readOrMintMobileWindowId();
  try {
    const existing = window.sessionStorage.getItem(BROWSER_TAB_PARTITION_KEY);
    const resolved =
      existing !== null && existing.length > 0
        ? existing
        : generateBrowserTabId();
    return claimBrowserTabId(resolved) ?? "default";
  } catch {
    return "default";
  }
}

/**
 * Test seam. Drops the cached id and closes the claim channel, so a suite can
 * drive a fresh tab identity - and so a suite that opened a `BroadcastChannel`
 * does not leave it listening across cases.
 */
export function resetBrowserTabIdentityForTesting(): void {
  currentBrowserTabId = null;
  tabClaimChannel?.close();
  tabClaimChannel = null;
}

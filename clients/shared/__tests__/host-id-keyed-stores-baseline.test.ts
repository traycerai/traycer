import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  dormantCallers,
  findHostIdKeyedStores,
  unexcludedClientSources,
  scanHostIdKeyedStores,
} from "./host-id-keyed-store-scan";

// A process-memory store keyed by a host id as a plain string keeps a host's
// or a mint's answer past the host process that gave it: a restarted host
// would inherit the answer of the one before it. Every such store in the
// sources a host or mint answer reaches is either keyed by the process
// instance (an owner key, or a WeakMap on the instance, which this scan does
// not match) or listed below with the reason that its life may be the host id,
// or that it lives no longer than the session that gave the answer.
//
// The scan is the AST rule of the round V inventory (section 6): a `new Map`,
// `Set`, `WeakMap` or `WeakSet` declared as a variable or a class property,
// set on a class in a constructor, or held in an object literal, whose key is
// a string (or not named) and whose name, value type or written keys mark it
// as an answer. The baseline is keyed by `path::identifier`, never a line.
// An answer store that is owner-keyed is not listed: it passes by its key, and
// listing it here would hide a regression to a string key.

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const CLIENTS_ROOT = join(THIS_DIR, "..", "..");
/** A small `clients/` tree whose files call the dormant constructor, to prove the scan finds a caller. */
const VIOLATING_CLIENTS_ROOT = join(
  THIS_DIR,
  "fixtures",
  "dormant-constructor",
  "clients",
);

type BaselineEntry =
  | {
      readonly class: "HOST-ID-LIFETIME";
      readonly reason: string;
      /** The 1.5.4 line that kept the same store per host id. */
      readonly ref: string;
    }
  | { readonly class: "NOT-AN-ANSWER"; readonly reason: string }
  | {
      /** The mints of asks that name no observed process; an owned ask joins one (hold-fixed). */
      readonly class: "NULL-OWNER-FLIGHT";
      readonly reason: string;
    }
  | { readonly class: "RULING"; readonly ruling: "G1" | "G3" | "G4" }
  | {
      /**
       * An answer whose entry lives no longer than the current session-cache
       * entry for its host and user. The reason names the clearing path
       * through the session cache (`liveRemoteSessionHostIds`) and the fence
       * that keeps an earlier connection's answer out (the session
       * generation). Never for a store that survives its session.
       *
       * A closed list, not a reason anyone can write: only the keys in
       * {@link SESSION_LIFETIME_KEYS} may carry it.
       */
      readonly class: "SESSION-LIFETIME";
      readonly reason: string;
    }
  | {
      /** No production caller of `constructor` exists; one that appears must key by owner first. */
      readonly class: "DORMANT";
      readonly constructor: string;
    };

const RULING_TEXT: Readonly<Record<"G1" | "G3" | "G4", string>> = {
  G1: "one cover per host, fed only fenced current-owner reports; cleared by any admission",
  G3: "authn's answer for the person and the host id, not a host process's",
  G4: "authn's answer for the person and the host id, not a host process's",
};

const HOST_ID_LIFETIME_REF = /^(?:desktop|cli)-v1\.5\.4:[^:]+:\d+(?:-\d+)?$/;

/** The only stores that may carry `SESSION-LIFETIME`. */
const SESSION_LIFETIME_KEYS: ReadonlySet<string> = new Set([
  "shared/host-transport/remote/pool-session-presence.ts::versionRefusals",
]);

/**
 * The `SESSION-LIFETIME` entries of `baseline` that break the class: a key
 * not on {@link SESSION_LIFETIME_KEYS}, whatever its reason says, or a listed
 * key whose reason does not name its clearing path and its fence.
 */
function sessionLifetimeViolations(
  baseline: Readonly<Record<string, BaselineEntry>>,
): string[] {
  return Object.entries(baseline)
    .filter(
      ([key, entry]) =>
        entry.class === "SESSION-LIFETIME" &&
        !(
          SESSION_LIFETIME_KEYS.has(key) &&
          entry.reason.includes("liveRemoteSessionHostIds") &&
          entry.reason.includes("session generation")
        ),
    )
    .map(([key]) => key);
}

/** The stores round V keys by owner: none may be listed, or a string key would pass. */
const OWNER_KEYED: readonly string[] = [
  "shared/auth/host-token-lease.ts::byHost",
  "shared/auth/host-token-source.ts::observedFlights",
  "desktop/src/renderer-shell/desktop-host-tokens.ts::asking",
  "desktop/src/renderer-shell/desktop-host-tokens.ts::untilOwnTurn",
];

const BASELINE: Readonly<Record<string, BaselineEntry>> = {
  "shared/host-selection/selection-authority-engine.ts::absentParks": {
    class: "NOT-AN-ANSWER",
    reason:
      "This reporter's live relay parks, identified by connection id. Park end, fleet removal, ownership or direct-route change, and attachment retirement (including sign-out) clear them before another registration can inherit them.",
  },
  "shared/host-selection/selection-evidence-kernel.ts::settlingHosts": {
    class: "NOT-AN-ANSWER",
    reason:
      "The hosts this window had a session with before its last sleep and has not heard from since the wake; the host's next session or the end of the wake settle clears it",
  },
  "desktop/src/electron-main/app/support.ts::frozenEvidenceByKey": {
    class: "NOT-AN-ANSWER",
    reason:
      "Support-bundle evidence snapshot keyed by a local file key, not a host answer",
  },
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::streamsByHost":
    {
      class: "NOT-AN-ANSWER",
      reason: "The desktop's own browser-session stream bookkeeping",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::carriers":
    {
      class: "NOT-AN-ANSWER",
      reason: "The desktop's own browser-session stream bookkeeping",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::routes":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "For one Remove all request, main groups the account's original connections by computer. Before writing it rechecks the account, owner, client and uninterrupted open period.",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::results":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Local write outcomes for one Remove all request prevent a second send to the same computer, even if ownership changes. They contain no host acknowledgement.",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::homes":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Host IDs deduplicated during one account departure from streams carrying its jar with removal acknowledgement support. The copied list routes late removals for that account.",
    },
  "desktop/src/electron-main/browser-sessions/direct-login-removals.ts::assignments":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Each Remove all request selects at most one original connection per computer across windows and tasks. The window rechecks the account used to connect and the exact open stream.",
    },
  "desktop/src/electron-main/host/host-fallback-reports.ts::reportedFailures": {
    class: "NOT-AN-ANSWER",
    reason:
      "Fallback failures already sent to Sentry, by registration status and error code. A recovery or the host's removal clears them.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::receipts": {
    class: "NOT-AN-ANSWER",
    reason:
      "Results of one desktop pin transaction. Each id gets its own decision for this directory read only.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::registrations": {
    class: "NOT-AN-ANSWER",
    reason:
      "Local pin history per host id and registry. An authorized directory read orders replacements independently of the host process and the caller.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::writes": {
    class: "NOT-AN-ANSWER",
    reason:
      "Expected pairs for one file rename. The desktop writer checks each against disk after directory sync before settling waiting offers.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::interruptedPins": {
    class: "NOT-AN-ANSWER",
    reason:
      "A local pin pair awaiting directory sync after rename. The store drops it on exact readback after sync or when the store closes. No account data or access decision carries across sign-ins.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::pendingReplacements": {
    class: "NOT-AN-ANSWER",
    reason:
      "The code confirmed before an interrupted pin save. Recovery verifies the installed pair against that code and reports success only for the matching offer.",
  },
  "shared/host-client/ordered-directory.ts::legacy": {
    class: "NOT-AN-ANSWER",
    reason:
      "Local pin decisions for one directory read. The reader discards them after applying that response.",
  },
  "gui-app/src/lib/host/phone-registrations.ts::result": {
    class: "NOT-AN-ANSWER",
    reason:
      "What one save of the phone's own registration record did with each offer. It lives for that one call.",
  },
  "gui-app/src/lib/host/phone-registrations.ts::replacements": {
    class: "NOT-AN-ANSWER",
    reason:
      "The computers whose keys one save replaced, for its log line. It lives for that one call.",
  },
  "desktop/src/electron-main/host/host-key-pins.ts::pendingStaticPins": {
    class: "NOT-AN-ANSWER",
    reason:
      "The first-sight pin write of one host id that is still in flight, shared by the reads that race it; removed as that write settles, and holds a write of this machine's own pin file, not a host answer",
  },
  "desktop/src/electron-main/browser-view/browser-session.ts::sessionsByPartition":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/browser-view-manager.ts::releasedIsolatedSessionKeys":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/remote-network/remote-networks.ts::trustAnchors":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Each machine's public certificate as the account service names it, not an answer of its host process; dropped when the machine leaves the list or changes owner",
    },
  "desktop/src/electron-main/browser-view/debug/browser-frame-routes.ts::childSessionByTargetId":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/debug/browser-frame-routes.ts::detachedChildSessionIds":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/debug/browser-debug-session.ts::claimedSessionIds":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/debug/desktop-touch-frames.ts::touchEnabledSessions":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "The embedded pages of one tab whose debugger session has touch turned on, by that session's id; not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/manager/browser-view-entry-factory.ts::sessionsByElectronRequestId":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/manager/browser-view-find.ts::sessionsByElectronRequestId":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/manager/browser-view-provisioning.ts::inFlightEnsures":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/manager/browser-view-window-attachment.ts::hostWindowResetListenersByWindowId":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Electron browser-view bookkeeping (partitions, windows, requests), not a host or mint answer",
    },
  "desktop/src/electron-main/browser-view/remote-network/remote-networks.ts::observersByHostKey":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "This desktop's own cookie observer of a remote partition, found by the person and home it writes back to so a flush can reach it; it goes when that partition's network ends, and holds no host or mint answer",
    },
  "desktop/src/electron-main/browser-view/remote-network/remote-partition-store.ts::recordedDigests":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Cookie-value digest updates for one serialized pending-removal write, keyed by partition, domain, cookie key, and capture time.",
    },
  "desktop/src/electron-main/browser-view/remote-network/remote-partition-store.ts::renamed":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "One outgoing delta's digest set per cookie key, used to trim earlier unanswered removals for the same account and host.",
    },
  "desktop/src/electron-main/desktop-state/desktop-state-service.ts::recordCutoffs":
    {
      class: "NOT-AN-ANSWER",
      reason: "Clear generations by local desktop record retirement key",
    },
  "desktop/src/electron-main/desktop-state/desktop-state-service.ts::admittedDraftEdits":
    {
      class: "NOT-AN-ANSWER",
      reason: "Latest authored edit sequence per desktop editor and draft slot",
    },
  "desktop/src/electron-main/desktop-state/desktop-state-service.ts::releasedDraftIds":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Per desktop draft slot, the draft id a window's delete released, so no edit resolves onto it before that window's cleared row lands; entries stay until the store is cleared; not a host or mint answer",
    },
  "desktop/src/electron-main/desktop-state/desktop-state-service.ts::records": {
    class: "NOT-AN-ANSWER",
    reason: "Main-owned desktop preference records keyed by their file stem",
  },
  "desktop/src/electron-main/desktop-state/landing-send-store.ts::unreadRefusals":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Refusal notices for individual chat sends waiting for their local send records to become readable",
    },
  "desktop/src/electron-main/desktop-state/landing-send-store.ts::admittedComposerIds":
    {
      class: "NOT-AN-ANSWER",
      reason: "Local composer draft IDs whose edits main has admitted",
    },
  "desktop/src/electron-main/desktop-state/landing-send-store.ts::stagedLineageInFlight":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Local draft IDs with a retirement write in progress. Each ID leaves the set when its write settles.",
    },
  "desktop/src/electron-main/desktop-state/undelivered-sends-store.ts::tombstoneWriters":
    {
      class: "NOT-AN-ANSWER",
      reason: "Per-key tombstone attribution to the deleting window ID",
    },
  "desktop/src/electron-main/host/host-controller.ts::inFlightMutations": {
    class: "NOT-AN-ANSWER",
    reason:
      "A desktop host-controller operation in flight, local to this process",
  },
  "desktop/src/electron-main/host/host-controller.ts::inFlightIntentPreflights":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "A desktop host-controller operation in flight, local to this process",
    },
  "desktop/src/electron-main/ipc/runner-ipc-bridge.ts::hostQuitListeningWindowIds":
    {
      class: "NOT-AN-ANSWER",
      reason: "Window ids of this app, not a host answer",
    },
  "desktop/src/electron-main/soundtrack/session-recordings.ts::recordings": {
    class: "NOT-AN-ANSWER",
    reason: "The app's own session recordings, local files",
  },
  "desktop/src/electron-main/windows/window-registry.ts::recordsByWindowId": {
    class: "NOT-AN-ANSWER",
    reason: "Window ids of this app, not a host answer",
  },
  "desktop/src/renderer-shell/desktop-host-tokens.ts::copy": {
    class: "RULING",
    ruling: "G3",
  },
  "desktop/src/renderer-shell/desktop-host-tokens.ts::delivered": {
    class: "RULING",
    ruling: "G3",
  },
  "desktop/src/renderer-shell/desktop-host-tokens.ts::held": {
    class: "RULING",
    ruling: "G3",
  },
  "gui-app/src/lib/host/awake-chat-sandboxes.ts::awake": {
    class: "NOT-AN-ANSWER",
    reason:
      "Worked out anew at every read from the sandbox list, the host list and the open tabs, and kept by nobody",
  },
  "gui-app/src/lib/host/awake-chat-sandboxes.ts::hostIds": {
    class: "NOT-AN-ANSWER",
    reason:
      "The hosts of the chats open in this window's tabs, collected anew at every read",
  },
  "gui-app/src/lib/host/compatibility-state.ts::compatAnchorAtFailure": {
    class: "HOST-ID-LIFETIME",
    reason: "The compatibility probe's anchor per host",
    ref: "desktop-v1.5.4:clients/gui-app/src/lib/host/compatibility-state.ts:67",
  },
  "gui-app/src/lib/host/host-directory-service.ts::byId": {
    class: "NOT-AN-ANSWER",
    reason:
      "Directory rows (registry rows and the local process row) by host id, not a host answer. It is built with the snapshot from `localEntry`, `remoteEntries` and `lastKnownLocalHostId`, and replaced when any of them is, so it never serves a row the current directory does not hold",
  },
  "gui-app/src/lib/host/host-directory-service.ts::accesses": {
    class: "NOT-AN-ANSWER",
    reason:
      "A number for this person's access to a computer, with the directory's own check of whether that access still stands; not a host's answer. An entry is used only while its check passes, and is replaced once it does not",
  },
  "gui-app/src/lib/host/host-directory-service.ts::answeredSandboxNotes": {
    class: "NOT-AN-ANSWER",
    reason:
      "The control plane's answer to this person's destroy of a sandbox, written over that host's directory row; not a host process's answer. The first refresh started after the note retires it, and a commit under another identity drops it",
  },
  "gui-app/src/lib/host/host-door-observer.ts::admissionListeners": {
    class: "NOT-AN-ANSWER",
    reason:
      "Listeners of closed chats waiting for their computer to admit them again; holds no answer. A listener leaves when its chat reopens, changes or unmounts, and the last one takes the host's entry with it. It runs only for the current process of the host, and the chat then checks the signed-in person and its lease itself",
  },
  "gui-app/src/lib/host/host-door-retry.ts::rebuildOwners": {
    class: "NOT-AN-ANSWER",
    reason: "Retry listeners; holds no answer",
  },
  "gui-app/src/lib/host/host-key-rotation-sweep.ts::lastKeyByHost": {
    class: "NOT-AN-ANSWER",
    reason: "Directory rows (registry), not a host answer",
  },
  "gui-app/src/lib/host/host-messenger.ts::belowMinimumHostIds": {
    class: "NOT-AN-ANSWER",
    reason: "Directory rows (registry), not a host answer",
  },
  "gui-app/src/lib/host/host-messenger.ts::remoteBindings": {
    class: "NOT-AN-ANSWER",
    reason: "Local binding bookkeeping of this viewer",
  },
  "gui-app/src/lib/host/host-messenger.ts::owedOrphanDetachByHost": {
    class: "NOT-AN-ANSWER",
    reason: "Local binding bookkeeping of this viewer",
  },
  "gui-app/src/lib/host/host-messenger.ts::terminalVerdictByHost": {
    class: "HOST-ID-LIFETIME",
    reason:
      "authn's grant verdict for the host id, with an expiry: the cloud's answer, not a process's",
    ref: "desktop-v1.5.4:clients/gui-app/src/lib/host/host-messenger.ts:389",
  },
  "gui-app/src/lib/host/host-stream-client-cache.ts::ready": {
    class: "NOT-AN-ANSWER",
    reason:
      "The ids of the viewer's already-connected streams, rebuilt from the stream cache on each read",
  },
  "gui-app/src/lib/host/return-watch.ts::held": {
    class: "NOT-AN-ANSWER",
    reason:
      "The remote sessions this window's return watch holds, one per computer the selection names, each with the owner identity and auth epoch it was built for: an entry is closed and dropped when its computer leaves the selection's return-watch list or the directory's dialable rows, when that identity or epoch changes, and on dispose. A session the app closed itself, with no fatal, is dropped at the next reconcile and rebuilt at once. The one fact it acts on, a held session's terminal fatal, is read from the session and is replaced when the directory moves",
  },
  "gui-app/src/lib/host/return-watch.ts::offline": {
    class: "NOT-AN-ANSWER",
    reason:
      "Host ids from dead offline leases in one selection snapshot. The return watch rebuilds this set on each reconciliation and consumes it synchronously to hold setup. No host or mint response is retained in it.",
  },
  "gui-app/src/lib/host/return-watch.ts::pending": {
    class: "NOT-AN-ANSWER",
    reason:
      "Rebuilt on every reportDemand call from connecting leases and live readers waiting for a session. It replaces reported to deduplicate local demand until the next call and is cleared on attachment, auth epoch or user change. It holds no host or mint answer.",
  },
  "gui-app/src/lib/host/return-watch.ts::wanted": {
    class: "NOT-AN-ANSWER",
    reason:
      "The computers to watch, rebuilt on every reconcile from the selection's return-watch ids and the directory rows, and never kept",
  },
  "gui-app/src/lib/host/selection-authority-bridge.ts::lostHostIds": {
    class: "NOT-AN-ANSWER",
    reason:
      "The computers a failover gave up, for the recovery event. The next ready lease or another account clears them",
  },
  "gui-app/src/lib/host/selection-authority-bridge.ts::servedVersions": {
    class: "NOT-AN-ANSWER",
    reason:
      "The directory's version of each computer while it served, kept past its process on purpose: analytics names the process that was lost. Nothing else reads it",
  },
  "gui-app/src/lib/host/selection-authority-bridge.ts::readyHostIds": {
    class: "NOT-AN-ANSWER",
    reason:
      "The ready computers of the last lease list, replaced with every list",
  },
  "gui-app/src/stores/host/host-door-state-store.ts::byHost": {
    class: "RULING",
    ruling: "G1",
  },
  "shared/auth/host-token-renewals.ts::at": {
    class: "NOT-AN-ANSWER",
    reason:
      "Each renewable host id's due time, rebuilt from the held tokens on every call and dropped when it returns",
  },
  "shared/auth/host-token-source.ts::mintedWith": {
    class: "RULING",
    ruling: "G4",
  },
  "shared/auth/host-token-source.ts::runningFlights": {
    class: "NULL-OWNER-FLIGHT",
    reason:
      "Every mint still running per person, host, sign-in and era, in start order; only an ask naming no observed process joins the newest, and it writes and is answered under its own rule with no purchase",
  },
  "shared/auth/host-token-source.ts::renewFlights": {
    class: "NULL-OWNER-FLIGHT",
    reason:
      "The renewal mint, which an owned ask joins (hold-fixed); it names no observed process",
  },
  "shared/auth/host-token-source.ts::unknownFlights": {
    class: "NULL-OWNER-FLIGHT",
    reason:
      "The mints of asks whose host process is not observed yet; they name no observed process",
  },
  "shared/auth/host-token-source.ts::mintedToken": {
    class: "NOT-AN-ANSWER",
    reason:
      "The sign-in the token held for a person and host was minted with, matched by the token itself; it labels that token for every asker and no purchase is read from it",
  },
  "shared/auth/host-token-source.ts::storedIn": {
    class: "NOT-AN-ANSWER",
    reason:
      "The in-process era of a token for a user and host id. A live slot without a saved session partition is read only in the era that accepted it.",
  },
  "shared/auth/host-token-source.ts::tokens": { class: "RULING", ruling: "G3" },
  "shared/auth/host-token-store.ts::table": { class: "RULING", ruling: "G3" },
  "shared/auth/host-token-store.ts::forUser": { class: "RULING", ruling: "G3" },
  "shared/epic-lanes/artifact-lane-adapter.ts::recordQuestions": {
    class: "NOT-AN-ANSWER",
    reason:
      "The questions one body connection is waiting on, keyed by their own request id. Each lane has its own map; an entry goes with its answer or its timer, and all of them when the connection drops or the lane closes, so none reaches another host process",
  },
  "shared/host-client/host-binding-authority-registry.ts::bindings": {
    class: "NOT-AN-ANSWER",
    reason: "Directory rows (registry), not a host answer",
  },
  "shared/host-client/host-client.ts::hostAvailabilitySweepGates": {
    class: "NOT-AN-ANSWER",
    reason: "Local sweep gating of this client",
  },
  "shared/host-client/host-client.ts::pendingHostScopeSweeps": {
    class: "NOT-AN-ANSWER",
    reason: "Local sweep gating of this client",
  },
  "shared/host-client/phone-listings.ts::seeds": {
    class: "NOT-AN-ANSWER",
    reason:
      "Saved registry entries for one login until the first live listing settles their admission",
  },
  "shared/host-client/host-key-pin.ts::pqReadsInFlight": {
    class: "NOT-AN-ANSWER",
    reason:
      "The in-flight local read of this machine's own K pin for one host id and S, and the gate the dials wait on; the last reader removes it as it settles. It is a local read, not a host answer",
  },
  "shared/host-client/host-connection-registry.ts::records": {
    class: "HOST-ID-LIFETIME",
    reason: "One connection record and reconnect engine per host id",
    ref: "desktop-v1.5.4:clients/shared/host-client/host-connection-registry.ts:127",
  },
  "shared/host-selection/selection-authority-engine.ts::evidence": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:762",
  },
  "shared/host-selection/selection-authority-engine.ts::departures": {
    class: "NOT-AN-ANSWER",
    reason:
      "Selection history tracks departed computers and their return stability, not host answers",
  },
  "shared/host-selection/selection-authority-engine.ts::departureLosses": {
    class: "NOT-AN-ANSWER",
    reason:
      "Why each departed computer was given up, for analytics only. The engine's own finding, read only while the computer is in `departures`",
  },
  "shared/host-selection/selection-authority-engine.ts::dialStalls": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:778",
  },
  "shared/host-selection/selection-authority-engine.ts::seenPoolTombstoneIds": {
    class: "NOT-AN-ANSWER",
    reason:
      "Deduplicates individual pool restart announcements by tombstone id and clears on identity change",
  },
  "shared/host-selection/selection-authority-engine.ts::seenTombstoneIds": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:792",
  },
  "shared/host-selection/selection-authority-engine.ts::stoppedHostInstanceIds":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "Deduplicates terminal notices by host process UUID inside each host's evidence",
    },
  "shared/host-selection/selection-authority-engine.ts::usableSince": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:802",
  },
  "shared/host-selection/selection-authority-engine.ts::readySince": {
    class: "NOT-AN-ANSWER",
    reason:
      "Per host, since when its lease has read ready without a break, for the return clock; dropped when the lease stops reading ready or the identity changes, and not a host answer",
  },
  "shared/host-selection/selection-authority-engine.ts::sessions": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:976",
  },
  "shared/host-selection/selection-authority-engine.ts::sessionOrdinals": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:979",
  },
  "shared/host-selection/selection-authority-engine.ts::evictedOrdinalFloor": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:980",
  },
  "shared/host-selection/selection-authority-engine.ts::hostIds": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:1408",
  },
  "shared/host-selection/selection-authority-engine.ts::usable": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:2356",
  },
  "shared/host-selection/selection-evidence-kernel.ts::sessions": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-evidence-kernel.ts:145",
  },
  "shared/host-selection/selection-evidence-kernel.ts::retainedRestartIntents":
    {
      class: "HOST-ID-LIFETIME",
      reason:
        "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
      ref: "desktop-v1.5.4:clients/shared/host-selection/selection-evidence-kernel.ts:157",
    },
  "shared/host-selection/transport-evidence.ts::liveSessions": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/transport-evidence.ts:183",
  },
  "shared/host-selection/transport-evidence.ts::currentSessionIds": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/transport-evidence.ts:212",
  },
  "shared/host-selection/transport-evidence.ts::retainedRestartIntents": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/transport-evidence.ts:229",
  },
  "shared/host-transport/local-open-auth.ts::revisions": {
    class: "DORMANT",
    constructor: "createLocalOpenAuth",
  },
  "shared/host-transport/local-open-auth.ts::reprobeFatals": {
    class: "DORMANT",
    constructor: "createLocalOpenAuth",
  },
  "shared/host-transport/local-open-auth.ts::activeBarriers": {
    class: "DORMANT",
    constructor: "createLocalOpenAuth",
  },
  "shared/host-transport/local-open-auth.ts::challengedHosts": {
    class: "DORMANT",
    constructor: "createLocalOpenAuth",
  },
  "shared/host-transport/local-unary-session.ts::inFlight": {
    class: "NOT-AN-ANSWER",
    reason: "A call of this process in flight, dropped when it settles",
  },
  "shared/host-transport/negotiated-manifest-registry.ts::methodsByHostId": {
    class: "HOST-ID-LIFETIME",
    reason:
      "The negotiated manifest per host id, written only by a current-owner open ack",
    ref: "desktop-v1.5.4:clients/shared/host-transport/negotiated-manifest-registry.ts:55",
  },
  "shared/host-transport/negotiated-manifest-registry.ts::versionsByHostId": {
    class: "HOST-ID-LIFETIME",
    reason:
      "The negotiated manifest versions per host id, written only by a current-owner open ack",
    ref: "desktop-v1.5.4:clients/shared/host-transport/negotiated-manifest-registry.ts:56",
  },
  "shared/host-transport/negotiated-stream-version-registry.ts::versionsByHostId":
    {
      class: "HOST-ID-LIFETIME",
      reason:
        "The negotiated stream versions per host id, written only by a current-owner open ack",
      ref: "desktop-v1.5.4:clients/shared/host-transport/negotiated-stream-version-registry.ts:64",
    },
  "shared/host-transport/plain-terminal-list-stream-client.ts::v1TerminalsByIdentity":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "The terminal list cache of one client, keyed by terminal identity",
    },
  "shared/host-transport/released-sign-on.ts::instances": {
    class: "NOT-AN-ANSWER",
    reason:
      "The owner registry itself: a local observation of the process, not a host answer",
  },
  "shared/host-transport/released-sign-on.ts::listeners": {
    class: "NOT-AN-ANSWER",
    reason:
      "Callbacks waiting to hear that a host id's observed process changed, so they must outlive any one process; holds no answer, and an entry goes with its last listener",
  },
  "shared/host-transport/remote/active-remote-sessions.ts::hostIds": {
    class: "NOT-AN-ANSWER",
    reason: "The host ids of the active remote sessions, derived from them",
  },
  "shared/host-transport/remote/active-remote-sessions.ts::hosts": {
    class: "NOT-AN-ANSWER",
    reason:
      "Rebuilt on every waitingRemoteSessionHostIds call from current session entries with a reader awaiting a grant or handshake for this user and auth epoch. The caller checks membership against live leases and discards the set.",
  },
  "shared/host-transport/remote/active-remote-sessions.ts::lastReadyHostIds": {
    class: "NOT-AN-ANSWER",
    reason:
      "The last set `readyRemoteSessionHostIds` returned, compared with a fresh walk over the sessions on every read and returned only when equal to it",
  },
  "shared/host-transport/remote/active-remote-sessions.ts::ready": {
    class: "NOT-AN-ANSWER",
    reason:
      "The host ids with a ready remote session, derived from the sessions on every read",
  },
  "shared/host-transport/remote/dial-initiator.ts::noted": {
    class: "NOT-AN-ANSWER",
    reason:
      "Which part of this app asked for a computer's dial, one fixed token per host id for the dial-failure line; written by this client, never a host or mint answer",
  },
  "shared/host-transport/remote/pool-session-presence.ts::holds": {
    class: "HOST-ID-LIFETIME",
    reason: "Pool presence holds per host id; a restart is an evidence event",
    ref: "desktop-v1.5.4:clients/shared/host-transport/remote/pool-session-presence.ts:26",
  },
  "shared/host-transport/remote/pool-session-presence.ts::seenTombstoneIds": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Pool presence tombstones per host id; a restart is an evidence event",
    ref: "desktop-v1.5.4:clients/shared/host-transport/remote/pool-session-presence.ts:30",
  },
  "shared/host-transport/remote/pool-session-presence.ts::versionRefusals": {
    class: "SESSION-LIFETIME",
    reason:
      "Traycer cloud's refusal of this app's version, one entry per pool host id, kept with the user its session was for. Fenced by the session generation: the protocol session drops an earlier connection's frames after decrypt, before any FATAL reaches the door, so only the current connection's refusal is kept. Cleared by any admission, and through `liveRemoteSessionHostIds(userId)` on every session-cache readiness change: sign-out, an account change and the session's teardown each leave no current session for that host and user",
  },
  "shared/host-transport/stream-method-support-registry.ts::supportByHostId": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Method support per host id, written only by a current-owner open ack",
    ref: "desktop-v1.5.4:clients/shared/host-transport/stream-method-support-registry.ts:95",
  },
  "shared/host-transport/ws-rpc-client.ts::localRevisionByHost": {
    class: "DORMANT",
    constructor: "createLocalOpenAuth",
  },
  "shared/host-transport/ws-rpc-client.ts::openSocketsByHost": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Session announcement for evidence, keyed by session within the host",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-rpc-client.ts:1135",
  },
  "shared/host-transport/ws-rpc-client.ts::announcedByHost": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Session announcement for evidence, keyed by session within the host",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-rpc-client.ts:1136",
  },
  "shared/host-transport/ws-stream-client.ts::countedStreamDialTimeoutThrough":
    {
      class: "NOT-AN-ANSWER",
      reason: "Telemetry dedupe of this client's own local dial timeouts",
    },
  "shared/host-transport/ws-stream-client.ts::provisionAttemptedHostIds": {
    class: "HOST-ID-LIFETIME",
    reason: "One credential provision attempt per host per client",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:373",
  },
  "shared/host-transport/ws-stream-client.ts::lastHostCredentialState": {
    class: "HOST-ID-LIFETIME",
    reason:
      "The host's credential-state answer per host id, re-armed on a fresh edge; only current-owner frames write it",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:386",
  },
  "shared/host-transport/ws-stream-client.ts::provisionRetryTimers": {
    class: "HOST-ID-LIFETIME",
    reason: "The provision retry timer per host",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:395",
  },
  "shared/host-transport/ws-stream-client.ts::provisionGenerations": {
    class: "NOT-AN-ANSWER",
    reason:
      "Local counters of this client's own provisions and socket barriers; neither is set from a frame",
  },
  "shared/host-transport/ws-stream-client.ts::teamCredentialSocketBarriers": {
    class: "NOT-AN-ANSWER",
    reason:
      "Local counters of this client's own provisions and socket barriers; neither is set from a frame",
  },
  "shared/host-transport/ws-stream-client.ts::handedOffHostIds": {
    class: "HOST-ID-LIFETIME",
    reason: "The credential handoff per host",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:412",
  },
  "shared/host-transport/ws-stream-client.ts::pendingProvisions": {
    class: "HOST-ID-LIFETIME",
    reason: "Provisioning in flight per host",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:424",
  },
  "shared/host-transport/ws-stream-client.ts::noProgressHostId": {
    class: "HOST-ID-LIFETIME",
    reason:
      "The no-progress unauthorized redial bound (ruling G4): 1.5.4 bounded unauthorized redials per stream across process restarts",
    ref: "desktop-v1.5.4:clients/shared/host-transport/ws-stream-client.ts:1640",
  },
  "shared/view-replica/store.ts::records": {
    class: "NOT-AN-ANSWER",
    reason: "The replica's own stored records, not a host answer",
  },
  "traycer-cli/src/commands/profile-login.ts::recorded": {
    class: "NOT-AN-ANSWER",
    reason: "Local record of what this command already wrote",
  },
  "traycer-cli/src/host/lifecycle-files.ts::latestWrittenRecordText": {
    class: "NOT-AN-ANSWER",
    reason:
      "The text this process last wrote to each supervisor record, keyed by the file's path; it holds no host answer",
  },
  "traycer-cli/src/internal/cli-host-tokens.ts::leases": {
    class: "NOT-AN-ANSWER",
    reason: "An object cache of bearer sources",
  },
  "traycer-cli/src/internal/cli-host-tokens.ts::streamBearers": {
    class: "NOT-AN-ANSWER",
    reason: "An object cache of bearer sources",
  },
  "traycer-cli/src/internal/cli-host-tokens.ts::refused": {
    class: "NOT-AN-ANSWER",
    reason:
      "Sign-ins whose mint refusal counted, keyed by the sign-in's digest: a fact about a sign-in, the same for every host and process",
  },
  "traycer-cli/src/internal/cli-host-tokens.ts::refreshRefused": {
    class: "NOT-AN-ANSWER",
    reason:
      "Sign-ins whose refresh authn refused, keyed by the sign-in's digest: a fact about a sign-in, the same for every host and process",
  },
  "traycer-cli/src/internal/cli-host-tokens.ts::mintWaiters": {
    class: "NOT-AN-ANSWER",
    reason:
      "This process's own count of asks waiting on a person's mints for one host id, and the requests running for them; no host or mint answer is stored",
  },
  "shared/host-client/host-runtime.ts::latestRenewal": {
    class: "NOT-AN-ANSWER",
    reason:
      "The latest renewal started per person and host id; a renewal is for a person and host id, and only the latest started publishes the host's access-check state, so an earlier renewal never outlives a later one",
  },
};

describe("host-id-keyed stores of host and mint answers", () => {
  const found = scanHostIdKeyedStores(CLIENTS_ROOT);

  const unlisted = (baseline: Readonly<Record<string, BaselineEntry>>) =>
    found
      .filter((store) => !(store.key in baseline))
      .map((store) => `${store.key} (line ${store.line})`);

  it("lists every string-keyed answer store, so a new one needs a reason", () => {
    expect(unlisted(BASELINE)).toEqual([]);
  });

  it("fails when the stream client's per-host-id redial counter is not listed, and passes when it is", () => {
    const COUNTER =
      "shared/host-transport/ws-stream-client.ts::noProgressHostId";
    expect(found.map((store) => store.key)).toContain(COUNTER);
    const { [COUNTER]: _listed, ...without } = BASELINE;
    expect(unlisted(without)).toHaveLength(1);
    expect(unlisted(without)[0]).toContain(COUNTER);
    expect(unlisted(BASELINE)).toEqual([]);
  });

  it("lists no store that no longer exists, or that is keyed by owner now", () => {
    const present = new Set(found.map((store) => store.key));
    expect(Object.keys(BASELINE).filter((key) => !present.has(key))).toEqual(
      [],
    );
  });

  it("never lists a store that round V keys by owner", () => {
    expect(OWNER_KEYED.filter((key) => key in BASELINE)).toEqual([]);
  });

  it("gives every host-id-lifetime entry the 1.5.4 line that kept it per host id", () => {
    const bad = Object.entries(BASELINE)
      .filter(
        ([, entry]) =>
          entry.class === "HOST-ID-LIFETIME" &&
          !HOST_ID_LIFETIME_REF.test(entry.ref),
      )
      .map(([key]) => key);
    expect(bad).toEqual([]);
  });

  it("gives session-lifetime only to the ruled keys, each naming its clearing path through the session cache and its fence", () => {
    expect(sessionLifetimeViolations(BASELINE)).toEqual([]);
  });

  it("fails a session-lifetime entry that is not on the ruled list, even with the right words, and a listed one without them", () => {
    const rightWords =
      "Cleared through `liveRemoteSessionHostIds(userId)`; fenced by the session generation";
    expect(
      sessionLifetimeViolations({
        "shared/probe.ts::unlisted": {
          class: "SESSION-LIFETIME",
          reason: rightWords,
        },
        "shared/host-transport/remote/pool-session-presence.ts::versionRefusals":
          { class: "SESSION-LIFETIME", reason: "Kept per pool host id" },
      }),
    ).toEqual([
      "shared/probe.ts::unlisted",
      "shared/host-transport/remote/pool-session-presence.ts::versionRefusals",
    ]);
  });

  it("holds the three rulings to the owner's sentence they record", () => {
    const rulings = new Set(
      Object.values(BASELINE).flatMap((entry) =>
        entry.class === "RULING" ? [entry.ruling] : [],
      ),
    );
    expect([...rulings].sort()).toEqual(["G1", "G3", "G4"]);
    expect(RULING_TEXT.G1).toBe(
      "one cover per host, fed only fenced current-owner reports; cleared by any admission",
    );
  });

  const dormantConstructors = new Set(
    Object.values(BASELINE).flatMap((entry) =>
      entry.class === "DORMANT" ? [entry.constructor] : [],
    ),
  );

  const callersUnder = (clientsRoot: string): string[] =>
    unexcludedClientSources(clientsRoot).flatMap((file) =>
      dormantCallers(
        relative(clientsRoot, file),
        readFileSync(file, "utf8"),
        dormantConstructors,
      ).map(
        (caller) =>
          `${relative(clientsRoot, file)}:${caller.line}: ${caller.name}`,
      ),
    );

  it("fails a dormant store when its constructor gains a production caller", () => {
    expect(dormantConstructors.size).toBeGreaterThan(0);
    expect(callersUnder(CLIENTS_ROOT)).toEqual([]);
  });

  it("catches a caller under gui-app providers and a caller through an alias, and no declaration, comment or uncalled alias", () => {
    expect(callersUnder(VIOLATING_CLIENTS_ROOT)).toEqual([
      "gui-app/src/providers/open-auth-provider.ts:4: createLocalOpenAuth",
      "shared/host-transport/aliased-open-auth.ts:6: createLocalOpenAuth",
    ]);
  });

  describe("the scan's rule", () => {
    const scan = (source: string): string[] =>
      findHostIdKeyedStores("probe.ts", source).map(
        (store) => store.identifier,
      );

    it("finds a string-keyed store of an answer, in a variable, a class property and a constructor", () => {
      expect(
        scan(`
          const refusalByHost = new Map<string, FatalErrorDetails>();
          class A {
            private readonly admitted = new Set<string>();
            private minted: Map<string, number>;
            constructor() { this.minted = new Map(); }
          }
        `).sort(),
      ).toEqual(["admitted", "minted", "refusalByHost"]);
    });

    it("finds a store whose name does not say host but whose keys are host ids", () => {
      expect(
        scan(`
          const table = new Map<string, number>();
          function note(hostId: string) { table.set(hostId, 1); }
        `),
      ).toEqual(["table"]);
    });

    it("finds a host id kept beside a counter that one block resets when it assigns the host id", () => {
      expect(
        scan(`
          class A {
            private noProgressHostId: string | null = null;
            private noProgressReconnects = 0;
            note(hostId: string) {
              if (this.noProgressHostId !== hostId) {
                this.noProgressReconnects = 0;
                this.noProgressHostId = hostId;
              }
            }
          }
          function monitor() {
            let refreshCount = 0;
            let countedHostId: string | null = null;
            const note = (hostId: string) => {
              refreshCount = 0;
              countedHostId = hostId;
            };
          }
        `).sort(),
      ).toEqual(["countedHostId", "noProgressHostId"]);
    });

    it("passes a host id that no block resets a counter with", () => {
      expect(
        scan(`
          class A {
            private openFrameHostId: string | null = null;
            private attempts = 0;
            open(hostId: string) { this.openFrameHostId = hostId; }
            reset() { this.attempts = 0; }
          }
        `),
      ).toEqual([]);
    });

    it("passes a store keyed by the process instance or by the owner key", () => {
      expect(
        scan(`
          const marks = new WeakMap<HostInstance, Marks>();
          const held = new Map<HostInstance, Marks>();
          const flights = new Map<string, Promise<HostTokenMintOutcome>>();
          function ask(owner: HostInstance) { flights.set(ownerKey(owner), p); }
        `),
      ).toEqual([]);
    });

    it("finds a store once any write to it is not owner-keyed", () => {
      expect(
        scan(`
          const flights = new Map<string, Promise<HostTokenMintOutcome>>();
          function a(owner: HostInstance) { flights.set(ownerKey(owner), p); }
          function b(hostId: string) { flights.set(hostId, p); }
        `),
      ).toEqual(["flights"]);
    });

    it("passes a constant table and a copy, which start from an argument", () => {
      expect(
        scan(`
          const REFUSAL_CODES = new Set(["a", "b"]);
          function f(rows: string[]) { const hosts = new Set(rows); return hosts; }
        `),
      ).toEqual([]);
    });

    describe("a dormant constructor's callers", () => {
      const callersOf = (source: string): string[] =>
        dormantCallers("probe.ts", source, ["createLocalOpenAuth"]).map(
          (caller) => `${caller.name}:${String(caller.line)}`,
        );

      it("reports a call beside the declaration, and a `new` of it", () => {
        expect(
          callersOf(`
            export function createLocalOpenAuth(options: Options): Auth { return build(options); }
            export const auth = createLocalOpenAuth({});
            export const other = new createLocalOpenAuth({});
          `),
        ).toEqual(["createLocalOpenAuth:3", "createLocalOpenAuth:4"]);
      });

      it("passes a declaration that nothing calls", () => {
        expect(
          callersOf(`
            export function createLocalOpenAuth(options: Options): Auth { return build(options); }
          `),
        ).toEqual([]);
      });

      it("passes the signature in a comment or a string", () => {
        expect(
          callersOf(`
            // createLocalOpenAuth(options) builds one
            /* new createLocalOpenAuth({}) */
            export const note = "createLocalOpenAuth(options)";
          `),
        ).toEqual([]);
      });

      it("reports a call through a renamed import, a const chain and a namespace import", () => {
        expect(
          callersOf(`
            import { createLocalOpenAuth as make } from "./create-local-open-auth";
            import * as auth from "./create-local-open-auth";
            const later = alias;
            const alias = make;
            make({});
            later({});
            auth.createLocalOpenAuth({});
            (alias as Factory)({});
          `),
        ).toEqual([
          "createLocalOpenAuth:6",
          "createLocalOpenAuth:7",
          "createLocalOpenAuth:8",
          "createLocalOpenAuth:9",
        ]);
      });

      it("passes an alias that is never called", () => {
        expect(
          callersOf(`
            import { createLocalOpenAuth as make } from "./create-local-open-auth";
            const alias = make;
            export const kept = { alias, make };
            export { make as exported };
          `),
        ).toEqual([]);
      });
    });
  });
});

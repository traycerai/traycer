import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  SCAN_IMPORT_PATHS,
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
// not match) or listed below with the reason that its life may be the host id.
//
// The scan is the AST rule of the round V inventory (section 6): a `new Map`,
// `Set`, `WeakMap` or `WeakSet` declared as a variable or a class property,
// set on a class in a constructor, or held in an object literal, whose key is
// a string (or not named, nor declared otherwise where its type is written)
// and whose name, value type or written keys mark it as an answer; one built
// with entries in place and never written after is a constant table, which
// counts only when a key reads a host id.
//
// The scanned files are read as one program with every other client source,
// since any of them can call a scanned store. A key held in a variable or a
// `this` field is read at each value it was declared, destructured or
// assigned with; a loop variable or a callback's item at the collection it
// iterates (a Map's or a Set's at the keys, values or items written to it,
// a spread's, an `Array.from`'s or a keys(), values() or entries() chain's
// at its source's); an element destructured or indexed out of an array at
// its position; and a parameter at each argument a call or `new` in any
// client source passes. A write through a local alias of a store is the store's. A
// parameter or field that code outside the program can reach keeps its own
// name too, so an owner key passed to it does not make the store
// owner-keyed.
//
// A copy (`new Map(prev)`) is not a store: it is a call's own collection, or
// the next version of a store whose own declaration the scan reads. Counting
// copies would list `refresh-connected-account-settings.ts::hosts`,
// `host-token-source.ts::hostIds`, `drawn-door-cover-store.ts::next` and
// `host-token-source.ts::forUser`, each one of those two.
//
// The baseline is keyed by `path::identifier`, never a line.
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
/** A small `clients/` tree whose store is keyed by a parameter that another file passes a host id. */
const CROSS_FILE_CLIENTS_ROOT = join(
  THIS_DIR,
  "fixtures",
  "cross-file-key",
  "clients",
);
/** A small `clients/` tree whose stores' only host-id callers are a gui-app component and a mobile source, outside the scan roots. */
const OUTSIDE_CALLER_CLIENTS_ROOT = join(
  THIS_DIR,
  "fixtures",
  "outside-caller",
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

/** The stores round V keys by owner: none may be listed, or a string key would pass. */
const OWNER_KEYED: readonly string[] = [
  "shared/auth/host-token-lease.ts::byHost",
  "shared/auth/host-token-source.ts::observedFlights",
  "desktop/src/renderer-shell/desktop-host-tokens.ts::asking",
  "desktop/src/renderer-shell/desktop-host-tokens.ts::untilOwnTurn",
];

const BASELINE: Readonly<Record<string, BaselineEntry>> = {
  "traycer-cli/src/commands/monitor.ts::countedHostId": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Ruling G4: the monitor's consecutive auth refreshes counted per host id, the 1.5.4 bound on refreshes",
    ref: "cli-v1.5.4:clients/traycer-cli/src/commands/monitor.ts:504-519",
  },
  "shared/host-selection/selection-authority-engine.ts::preferredHostId": {
    class: "NOT-AN-ANSWER",
    reason: "The person's preferred host, a selection, not a host answer",
  },
  "shared/host-selection/selection-authority-engine.ts::absentParks": {
    class: "NOT-AN-ANSWER",
    reason:
      "This reporter's live relay parks, identified by connection id. Park end, fleet removal, ownership or direct-route change, and attachment retirement (including sign-out) clear them before another registration can inherit them.",
  },
  "shared/host-selection/selection-evidence-kernel.ts::sleptSessionFailures": {
    class: "NOT-AN-ANSWER",
    reason:
      "This window's count of failures still to follow sessions that outlived its sleep; each is used by the next failure and the host's next session clears it",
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
  "desktop/src/electron-main/browser-sessions/browser-sessions-owner.ts::addressed":
    {
      class: "NOT-AN-ANSWER",
      reason: "The desktop's own browser-session stream bookkeeping",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-electron-tabs.ts::requestIdByTabKey":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "The create request each native tab of this host stream is being born from, dropped when that birth is cancelled or released; tab bookkeeping, not a host or mint answer",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-electron-tabs.ts::releaseByIncarnation":
    {
      class: "NOT-AN-ANSWER",
      reason:
        "The release still closing each native tab incarnation of this host stream, dropped when it settles; tab bookkeeping, not a host or mint answer",
    },
  "desktop/src/electron-main/browser-sessions/browser-sessions-transport.ts::next":
    {
      class: "NOT-AN-ANSWER",
      reason: "Directory rows (registry), not a host answer",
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
  "gui-app/src/lib/host/compatibility-state.ts::compatAnchorAtSuccess": {
    class: "HOST-ID-LIFETIME",
    reason:
      "The compatibility probe's anchor per host: the session a compatible verdict ran on",
    ref: "desktop-v1.5.4:clients/gui-app/src/lib/host/compatibility-state.ts:66",
  },
  "gui-app/src/lib/host/compatibility-state.ts::compatAnchorAtFailure": {
    class: "HOST-ID-LIFETIME",
    reason: "The compatibility probe's anchor per host",
    ref: "desktop-v1.5.4:clients/gui-app/src/lib/host/compatibility-state.ts:67",
  },
  "gui-app/src/lib/host/host-directory-service.ts::seenHostIds": {
    class: "NOT-AN-ANSWER",
    reason: "Directory rows (registry), not a host answer",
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
  "gui-app/src/stores/host/host-door-state-store.ts::byHost": {
    class: "RULING",
    ruling: "G1",
  },
  "shared/auth/host-token-renewals.ts::at": {
    class: "NOT-AN-ANSWER",
    reason:
      "Each renewable host id's due time, rebuilt from the held tokens on every call and dropped when it returns",
  },
  "shared/auth/host-token-renewals.ts::cooling": {
    class: "NOT-AN-ANSWER",
    reason:
      "Per person and host id, the end of the held token a renewal attempt was to replace, set before authn answers and dropped when the cooldown ends or renewals stop; it gates the next attempt on the token, which authn keys by host id",
  },
  "shared/auth/host-token-source.ts::mintedWith": {
    class: "RULING",
    ruling: "G4",
  },
  "shared/auth/host-token-source.ts::sentLatest": {
    class: "NOT-AN-ANSWER",
    reason:
      "The sign-in a person and host's latest mint was sent with, set before authn answers and cleared with the person; a late kept write must match it to move mintedWith",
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
      "The local storage era of a token for a user and host id. Retiring the user clears the mark and advances the required era, so an old token is hidden before deletion lands.",
  },
  "shared/auth/host-token-source.ts::tokens": { class: "RULING", ruling: "G3" },
  "shared/auth/host-token-store.ts::table": { class: "RULING", ruling: "G3" },
  "shared/auth/host-token-store.ts::forUser": { class: "RULING", ruling: "G3" },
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
  "shared/host-client/host-request-coordinator.ts::queues": {
    class: "NOT-AN-ANSWER",
    reason:
      "This renderer's requests waiting or running per host, person and method lane, dropped when the queue drains; no answer is kept",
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
  "shared/host-selection/selection-authority-engine.ts::dialStalls": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:778",
  },
  "shared/host-selection/selection-authority-engine.ts::seenTombstoneIds": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:792",
  },
  "shared/host-selection/selection-authority-engine.ts::usableSince": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Liveness evidence keyed by session inside the host id; a restart is itself an evidence event, so the per-host lifetime is the design",
    ref: "desktop-v1.5.4:clients/shared/host-selection/selection-authority-engine.ts:802",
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
  "shared/notifications/feed-delivery.ts::keys": {
    class: "NOT-AN-ANSWER",
    reason:
      "Bounded receipts of the notification occurrences this client already showed, so a reconnect does not show one twice; the client's own delivery record, not a host or mint answer",
  },
  "shared/host-transport/local-unary-session.ts::slots": {
    class: "NOT-AN-ANSWER",
    reason:
      "The dial in progress or the published session per host, person, URL and auth revision. A session is reused only while the host process that admitted it is current, a failure is dropped once delivered, and an ack that omitted the session leaves no slot: the client keeps that answer per host process",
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
  "shared/host-transport/negotiated-manifest-registry.ts::versions": {
    class: "HOST-ID-LIFETIME",
    reason:
      "Keyed by method name: one open ack's method versions, built afresh for each ack and held only as the host id's value in versionsByHostId, which a current-owner open ack replaces",
    ref: "desktop-v1.5.4:clients/shared/host-transport/negotiated-manifest-registry.ts:218-224",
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
  "shared/host-transport/remote/active-remote-sessions.ts::hostIds": {
    class: "NOT-AN-ANSWER",
    reason: "The host ids of the active remote sessions, derived from them",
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

  it("resolves imports by every alias a scanned package's tsconfig maps into clients/", () => {
    const tsconfig = z.object({
      compilerOptions: z.object({
        paths: z.record(z.string(), z.array(z.string())),
      }),
    });
    const projects = readdirSync(CLIENTS_ROOT).filter((project) =>
      existsSync(join(CLIENTS_ROOT, project, "tsconfig.json")),
    );
    expect(projects).toContain("mobile");
    for (const project of projects) {
      const path = join(CLIENTS_ROOT, project, "tsconfig.json");
      const { paths } = tsconfig.parse(
        ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8")).config,
      ).compilerOptions;
      for (const [alias, targets] of Object.entries(paths)) {
        for (const target of targets) {
          const underClients = relative(
            CLIENTS_ROOT,
            join(CLIENTS_ROOT, project, target),
          )
            .split(sep)
            .join("/");
          if (!underClients.startsWith("..")) {
            expect(SCAN_IMPORT_PATHS[alias]).toContain(underClients);
          }
        }
      }
    }
  });

  it("lists every string-keyed answer store, so a new one needs a reason", () => {
    expect(unlisted(BASELINE)).toEqual([]);
  });

  it("fails when the monitor's per-host-id refresh counter is not listed, and passes when it is", () => {
    const MONITOR = "traycer-cli/src/commands/monitor.ts::countedHostId";
    expect(found.map((store) => store.key)).toContain(MONITOR);
    const { [MONITOR]: _listed, ...without } = BASELINE;
    expect(unlisted(without)).toHaveLength(1);
    expect(unlisted(without)[0]).toContain(MONITOR);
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

    it("finds a store written through a const key built from a host id", () => {
      expect(
        scan(`
          const cooling = new Map<string, number>();
          function cool(userId: string, hostId: string) {
            const key = keyOf(userId, hostId);
            cooling.set(key, 1);
          }
        `),
      ).toEqual(["cooling"]);
    });

    it("finds a store written through a let, a destructured or a template key", () => {
      expect(
        scan(`
          const later = new Map<string, number>();
          function a(hostId: string) {
            let key = "";
            key = keyOf("u", hostId);
            later.set(key, 1);
          }
          const paired = new Map<string, number>();
          function b(row: Row) {
            const { hostId: id } = row;
            paired.set(id, 1);
          }
          const spread = new Set<string>();
          function c(userId: string, hostId: string) {
            const key = \`\${userId}:\${hostId}\`;
            spread.add(key);
          }
        `).sort(),
      ).toEqual(["later", "paired", "spread"]);
    });

    it("finds a store whose key reads a host-id variable inside a template, through a cast or by a compound assignment, or keeps its name", () => {
      expect(
        scan(`
          const nested = new Map<string, number>();
          function a(userId: string, hostId: string) {
            const key = keyOf(userId, hostId);
            nested.set(\`\${key}:x\`, 1);
          }
          const cast = new Map<string, number>();
          function b(row: Row) {
            const id = row.hostId;
            cast.set(id as string, 1);
          }
          const grown = new Map<string, number>();
          function c(hostId: string) {
            let key = "k:";
            key += hostId;
            grown.set(key, 1);
          }
          const picked = new Set<string>();
          function d(pair: [string, string]) {
            const [, hostId] = pair;
            picked.add(hostId);
          }
        `).sort(),
      ).toEqual(["cast", "grown", "nested", "picked"]);
    });

    it("finds a store written through a parameter that a call in the file passes a host id", () => {
      expect(
        scan(`
          const parked = new Map<string, number>();
          class A {
            park(hostId: string) { this.remember(\`\${hostId}:p\`); }
            private remember(key: string) { parked.set(key, 1); }
          }
          const kept = new Set<string>();
          function keep(id: string) { kept.add(id); }
          function note(row: Row) { keep(row.hostId); }
        `).sort(),
      ).toEqual(["kept", "parked"]);
    });

    it("finds a store whose key a function another file can reach passes, though each call here passes an owner key", () => {
      expect(
        scan(`
          const flights = new Map<string, Promise<HostTokenMintOutcome>>();
          export function remember(key: string) { flights.set(key, p); }
          function ask(owner: HostInstance) { remember(ownerKey(owner)); }
          export class Cache {
            private readonly cached = new Map<string, Promise<HostTokenMintOutcome>>();
            remember(key: string) { this.cached.set(key, p); }
            ask(owner: HostInstance) { this.remember(ownerKey(owner)); }
          }
          const handed = new Map<string, Promise<HostTokenMintOutcome>>();
          function hand(key: string) { handed.set(key, p); }
          function give(owner: HostInstance) { hand(ownerKey(owner)); }
          export const api = { hand };
        `).sort(),
      ).toEqual(["cached", "flights", "handed"]);
    });

    it("finds a store whose key is a class field, a constructor parameter or an entry it is built with, and a seeded table written after", () => {
      expect(
        scan(`
          class A {
            private readonly key: string;
            private readonly fielded = new Map<string, number>();
            constructor(hostId: string) { this.key = keyOf("u", hostId); }
            put() { this.fielded.set(this.key, 1); }
          }
          const built = new Map<string, number>();
          class B { constructor(id: string) { built.set(id, 1); } }
          function makeB(row: Row) { return new B(row.hostId); }
          function seed(hostId: string) {
            const seeded = new Map<string, number>([[hostId, 1]]);
            return seeded;
          }
          const tabled = new Map<string, HostTokenMintOutcome>([["local", x]]);
          function put(id: string) { tabled.set(id, y); }
        `).sort(),
      ).toEqual(["built", "fielded", "seeded", "tabled"]);
    });

    it("finds a store written through an alias, by a loop variable or by a callback's item", () => {
      expect(
        scan(`
          class A {
            private readonly aliased = new Map<string, number>();
            note(hostId: string) { const m = this.aliased; m.set(hostId, 1); }
          }
          const looped = new Set<string>();
          function a(hostIds: string[]) { for (const id of hostIds) looped.add(id); }
          const each = new Set<string>();
          function b(row: Row) { row.hostIds.forEach((id) => each.add(id)); }
          const folded = new Map<string, number>();
          function c(hostIds: string[]) {
            return hostIds.reduce((count, id) => { folded.set(id, 1); return count + 1; }, 0);
          }
        `).sort(),
      ).toEqual(["aliased", "each", "folded", "looped"]);
    });

    it("finds a store written from a Map's or a Set's forEach or for-of, through the keys, values or items written to it", () => {
      expect(
        scan(`
          const keyed = new Set<string>();
          const aliased = new Set<string>();
          const paired = new Set<string>();
          class K {
            private readonly counts = new Map<string, number>();
            note(hostId: string) { this.counts.set(hostId, 1); }
            copy() { this.counts.forEach((count, key) => keyed.add(key)); }
            alias() { const m = this.counts; m.forEach((count, key) => aliased.add(key)); }
            pairs() { for (const [key] of this.counts) paired.add(key); }
          }
          const valued = new Set<string>();
          class V {
            private readonly owners = new Map<number, string>();
            put(slot: number, hostId: string) { this.owners.set(slot, hostId); }
            copy() { this.owners.forEach((owner) => valued.add(owner)); }
          }
          const items = new Set<string>();
          const looped = new Set<string>();
          const seededItems = new Set<string>();
          function s(row: Row) {
            const ids = new Set<string>();
            ids.add(row.hostId);
            ids.forEach((id) => items.add(id));
            for (const id of ids) looped.add(id);
            new Set([row.hostId]).forEach((id) => seededItems.add(id));
          }
        `).sort(),
      ).toEqual([
        "aliased",
        "counts",
        "ids",
        "items",
        "keyed",
        "looped",
        "paired",
        "seededItems",
        "valued",
      ]);
    });

    it("finds a store fed from a Map's or a Set's items when only the collection's own name reads a host id", () => {
      expect(
        scan(`
          const looped = new Set<string>();
          export function a(hostIds: ReadonlySet<string>) { for (const id of hostIds) looped.add(id); }
          const each = new Set<string>();
          export function b(hostIds: Set<string>) { hostIds.forEach((id) => each.add(id)); }
          const keyed = new Set<string>();
          export function c(hostIds: Map<string, number>) { for (const [id] of hostIds) keyed.add(id); }
        `).sort(),
      ).toEqual(["each", "keyed", "looped"]);
    });

    it("finds a store keyed by an element of a destructured item, by its position", () => {
      expect(
        scan(`
          const paired = new Set<string>();
          const tagged = new Set<string>();
          const called = new Set<string>();
          const methods = new Map<string, number>();
          const mapped = new Set<string>();
          const indexed = new Set<string>();
          function p(row: Row) {
            const pairs = [[row.hostId, "tag"]];
            for (const [id] of pairs) paired.add(id);
            for (const [, tag] of pairs) tagged.add(tag);
            pairs.forEach(([id]) => called.add(id));
          }
          function d(hostId: string) { for (const [method] of Object.entries(manifestOf(hostId))) methods.set(method, 1); }
          function e(row: Row) {
            const counts = new Map<string, number>();
            counts.set(row.hostId, 1);
            for (const [id] of counts.entries()) mapped.add(id);
            const ids = [row.hostId];
            for (const [, id] of ids.entries()) indexed.add(id);
          }
        `).sort(),
      ).toEqual(["called", "counts", "indexed", "mapped", "methods", "paired"]);
    });

    it("follows a position through a parameter, a destructured initializer, a nested pattern and an index", () => {
      expect(
        scan(`
          const passed = new Set<string>();
          function f(pairs: Array<[string, number]>) { for (const [id] of pairs) passed.add(id); }
          function g(row: Row) { f([[row.hostId, 1]]); }
          const unpacked = new Set<string>();
          function h(row: Row) { const [id] = [row.hostId]; unpacked.add(id); }
          const nested = new Set<string>();
          function n(row: Row) { for (const [[id]] of [[[row.hostId]]]) nested.add(id); }
          const indexed = new Set<string>();
          const second = new Set<string>();
          function i(row: Row) {
            const pair = [row.hostId, "tag"];
            indexed.add(pair[0]);
            second.add(pair[1]);
          }
          const entryValues = new Set<string>();
          function v(row: Row) { const ids = [row.hostId]; for (const entry of ids.entries()) entryValues.add(entry[1]); }
        `).sort(),
      ).toEqual(["entryValues", "indexed", "nested", "passed", "unpacked"]);
    });

    it("follows a position through a spread or an Array.from, and a collection parameter's iterator to its callers", () => {
      expect(
        scan(`
          const viaSpread = new Set<string>();
          const viaFrom = new Set<string>();
          function s(row: Row) {
            const ids = [row.hostId];
            const [a] = [...ids];
            const [b] = Array.from(ids);
            viaSpread.add(a);
            viaFrom.add(b);
          }
          const copied = new Set<string>();
          function copy(entries: Map<string, number>) { for (const id of entries.keys()) copied.add(id); }
          function fill(row: Row) {
            const counts = new Map<string, number>();
            counts.set(row.hostId, 1);
            copy(counts);
          }
          const fieldCopied = new Set<string>();
          class F {
            private readonly entries: Map<string, number>;
            constructor(given: Map<string, number>) { this.entries = given; }
            copy() { for (const id of this.entries.keys()) fieldCopied.add(id); }
          }
          function build(row: Row) {
            const visits = new Map<string, number>();
            visits.set(row.hostId, 1);
            return new F(visits);
          }
          const inlineCopied = new Set<string>();
          function copyInline(entries: Map<string, number>) { for (const id of entries.keys()) inlineCopied.add(id); }
          function note(row: Row) { copyInline(new Map<string, number>([[row.hostId, 1]])); }
          const builtCopied = new Set<string>();
          class G {
            private readonly entries: Set<string>;
            constructor(row: Row) { this.entries = new Set([row.hostId]); }
            copy() { for (const id of this.entries.values()) builtCopied.add(id); }
          }
        `).sort(),
      ).toEqual([
        "builtCopied",
        "copied",
        "counts",
        "entries",
        "fieldCopied",
        "inlineCopied",
        "viaFrom",
        "viaSpread",
        "visits",
      ]);
    });

    it("stops at a collection whose items read the collection itself", () => {
      expect(
        scan(`
          const source = new Set<string>();
          source.add([...source][0]);
        `),
      ).toEqual([]);
    });

    it("lists a store whose owner-key position another caller gives a host id or a value the scan cannot see", () => {
      expect(
        scan(`
          const flights = new Map<string, Promise<HostTokenMintOutcome>>();
          function keep([key]: string[]) { flights.set(key, p); }
          function a(owner: HostInstance) { keep([ownerKey(owner)]); }
          function b(row: Row) { keep(Array.from([row.hostId])); }
          const mints = new Map<string, Promise<HostTokenMintOutcome>>();
          function hold([key]: string[]) { mints.set(key, p); }
          function c(owner: HostInstance) { hold([ownerKey(owner)]); }
          function d(row: Row) { hold(lookup(row)); }
          const pinned = new Map<string, Promise<HostTokenMintOutcome>>();
          function pin([, key]: string[]) { pinned.set(key, p); }
          function e(owner: HostInstance) { pin([ownerKey(owner)]); }
        `).sort(),
      ).toEqual(["flights", "mints", "pinned"]);
    });

    it("keeps an exact position through Array.from and a trailing spread, and widens only through a collection it cannot index", () => {
      expect(
        scan(`
          const kept = new Set<string>();
          const tags = new Set<string>();
          const spreadIds = new Set<string>();
          const spreadTags = new Set<string>();
          const widened = new Set<string>();
          function a(row: Row) {
            const [id] = Array.from([row.hostId, "tag"]);
            kept.add(id);
            const [, tag] = Array.from([row.hostId, "tag"]);
            tags.add(tag);
            const [, spreadId, spreadTag] = ["first", ...[row.hostId, "tag"]];
            spreadIds.add(spreadId);
            spreadTags.add(spreadTag);
            const [first] = Array.from(new Set([row.hostId]));
            widened.add(first);
          }
        `).sort(),
      ).toEqual(["kept", "spreadIds", "widened"]);
    });

    it("follows a mapper's parameter to the source's items, and the result's items to what the mapper returns", () => {
      expect(
        scan(`
          const mapped = new Set<string>();
          const fromMapper = new Set<string>();
          const viaMap = new Set<string>();
          const flat = new Set<string>();
          const owned = new Map<string, Promise<HostTokenMintOutcome>>();
          function m(row: Row, owner: HostInstance) {
            const ids = [row.hostId];
            Array.from(ids, (id) => mapped.add(id));
            for (const k of Array.from([row], (r) => r.hostId)) fromMapper.add(k);
            for (const k of [row].map((r) => r.hostId)) viaMap.add(k);
            for (const k of [row].flatMap((r) => [r.hostId])) flat.add(k);
            for (const k of [owner].map((o) => ownerKey(o))) owned.set(k, p);
          }
        `).sort(),
      ).toEqual(["flat", "fromMapper", "mapped", "viaMap"]);
    });

    it("gives an array's keys() as indexes, and follows Object.keys, values and entries and a for-in to the keys or values written", () => {
      expect(
        scan(`
          const byIndex = new Map<string, number>();
          function k(hostIds: string[]) { for (const i of hostIds.keys()) byIndex.set(String(i), 1); }
          const fromKeys = new Set<string>();
          const fromValues = new Set<string>();
          const literalKeys = new Set<string>();
          const entryKeys = new Set<string>();
          const entryValues = new Set<string>();
          const inKeys = new Set<string>();
          function o(row: Row) {
            for (const key of Object.keys({ [row.hostId]: 1 })) fromKeys.add(key);
            for (const value of Object.values({ a: row.hostId })) fromValues.add(value);
            for (const key of Object.keys({ hostId: row.hostId })) literalKeys.add(key);
            for (const [key, value] of Object.entries({ a: row.hostId })) {
              entryKeys.add(key);
              entryValues.add(value);
            }
            for (const key in { [row.hostId]: 1 }) inKeys.add(key);
          }
        `).sort(),
      ).toEqual(["entryValues", "fromKeys", "fromValues", "inKeys"]);
    });

    it("follows the item a lookup returns, find, at or a Map's get, and each side of a fallback", () => {
      expect(
        scan(`
          const found = new Set<string>();
          const atFound = new Set<string>();
          const got = new Set<string>();
          const fallback = new Set<string>();
          const owners = new Map<number, string>();
          const pinnedFallback = new Map<string, Promise<HostTokenMintOutcome>>();
          function f(row: Row, n: number, owner: HostInstance, other: HostInstance) {
            const ids = [row.hostId];
            found.add(ids.find((x) => x.length > 0));
            atFound.add(ids.at(0));
            owners.set(n, row.hostId);
            got.add(owners.get(n));
            fallback.add(ids[0] ?? "none");
            pinnedFallback.set(ownerKey(owner) ?? ownerKey(other), p);
          }
        `).sort(),
      ).toEqual(["atFound", "fallback", "found", "got"]);
    });

    it("follows what a construction is given, a rest element, Object.fromEntries and assign, Array.of, and items written by push or by index", () => {
      expect(
        scan(`
          const fromSet = new Set<string>();
          const fromEntriesMap = new Set<string>();
          const restItems = new Set<string>();
          const restAt = new Set<string>();
          const moreTags = new Set<string>();
          const fromObject = new Set<string>();
          const assigned = new Set<string>();
          const ofItems = new Set<string>();
          const pushed = new Set<string>();
          const indexed = new Set<string>();
          const objectKeys = new Set<string>();
          function c(row: Row) {
            const ids = [row.hostId];
            for (const id of new Set(ids)) fromSet.add(id);
            for (const [key] of new Map(Object.entries({ [row.hostId]: 1 }))) fromEntriesMap.add(key);
            const [, ...others] = ["first", row.hostId];
            for (const id of others) restItems.add(id);
            restAt.add(others[0]);
            const [first, ...more] = [row.hostId, "tag"];
            for (const tag of more) moreTags.add(tag);
            for (const key of Object.keys(Object.fromEntries([[row.hostId, 1]]))) fromObject.add(key);
            for (const value of Object.values(Object.assign({}, { a: row.hostId }))) assigned.add(value);
            for (const id of Array.of(row.hostId)) ofItems.add(id);
            const list: string[] = [];
            list.push(row.hostId);
            for (const id of list) pushed.add(id);
            const slots: string[] = [];
            slots[0] = row.hostId;
            for (const id of slots) indexed.add(id);
            const byHost: Record<string, number> = {};
            byHost[row.hostId] = 1;
            for (const key of Object.keys(byHost)) objectKeys.add(key);
          }
        `).sort(),
      ).toEqual([
        "assigned",
        "fromEntriesMap",
        "fromObject",
        "fromSet",
        "indexed",
        "objectKeys",
        "ofItems",
        "pushed",
        "restAt",
        "restItems",
      ]);
    });

    it("gives a comparator's parameters and a reduce's running value the items, widens keys() on a receiver it cannot type, and keeps a slice's literal start", () => {
      expect(
        scan(`
          const compared = new Set<string>();
          const reduced = new Set<string>();
          const unknownKeys = new Set<string>();
          const sliced = new Set<string>();
          const slicedTag = new Set<string>();
          const withAdded = new Set<string>();
          function s(row: Row, hostIds: () => Map<string, number>) {
            const ids = [row.hostId];
            ids.sort((a, b) => { compared.add(a); return 0; });
            const all = ids.reduce((acc, id) => acc + id, "");
            reduced.add(all);
            for (const id of hostIds().keys()) unknownKeys.add(id);
            const [first] = ids.slice(0);
            sliced.add(first);
            const [, tag] = [row.hostId, "tag"].slice(0);
            slicedTag.add(tag);
            for (const id of ["x"].with(0, row.hostId)) withAdded.add(id);
          }
        `).sort(),
      ).toEqual(["compared", "reduced", "sliced", "unknownKeys", "withAdded"]);
    });

    it("knows an array held by a name through an alias or a call, follows a mapper passed by name, an array-like's numbered properties and a reduce's first item", () => {
      expect(
        scan(`
          const indexes = new Set<string>();
          const aliasIndexes = new Set<string>();
          const copied = new Set<string>();
          const byName = new Set<string>();
          const arrayLike = new Set<string>();
          const lengthTag = new Set<string>();
          const unseeded = new Set<string>();
          function toId(row: Row) { return row.hostId; }
          function keep(id: string) { byName.add(id); return 0; }
          function s(row: Row, rows: Row[]) {
            const ids = Array.from([row.hostId]);
            for (const i of ids.keys()) indexes.add(String(i));
            const listed = [row.hostId];
            const items = listed;
            for (const i of items.keys()) aliasIndexes.add(String(i));
            for (const id of Array.from(rows, toId)) copied.add(id);
            Array.from([row.hostId], keep);
            const [id] = Array.from({ 0: row.hostId, length: 1 });
            arrayLike.add(id);
            const [tag] = Array.from({ 0: "tag", length: row.hostId.length });
            lengthTag.add(tag);
            unseeded.add(listed.reduce(() => "tag"));
          }
        `).sort(),
      ).toEqual(["arrayLike", "byName", "copied", "unseeded"]);
    });

    it("settles keys() where it reaches an array, through a lookup and a fallback, and follows a method or a wrapped callback passed as one", () => {
      expect(
        scan(`
          const fallbackIndexes = new Set<string>();
          const methodReturns = new Set<string>();
          const objectMethod = new Set<string>();
          const wrapped = new Set<string>();
          const helpers = { toId(row: Row) { return row.hostId; } };
          class C {
            private readonly lists = new Map<string, string[]>();
            private toId(row: Row) { return row.hostId; }
            s(row: Row, rows: Row[], id: string) {
              this.lists.set(id, [row.hostId]);
              const items = this.lists.get(id) ?? [];
              for (const i of items.keys()) fallbackIndexes.add(String(i));
              for (const v of rows.map(this.toId)) methodReturns.add(v);
              for (const v of rows.map(helpers.toId)) objectMethod.add(v);
              [row.hostId].forEach(((each) => { wrapped.add(each); }) as (each: string) => void);
            }
          }
        `).sort(),
      ).toEqual(["methodReturns", "objectMethod", "wrapped"]);
    });

    it("enters a callback's returns once per call and path", () => {
      expect(
        scan(`
          const recursive = new Set<string>();
          function reduceFn(acc: string, n: number): string {
            return n <= 0 ? acc : [n - 1].reduce(reduceFn, acc);
          }
          recursive.add([3].reduce(reduceFn, "start"));
        `),
      ).toEqual([]);
    });

    it("spends no step of the path on an iteration", () => {
      expect(
        scan(`
          const deep = new Set<string>();
          function note(row: Row) {
            const ids = [[[row.hostId]]];
            for (const [, [[id]]] of ids.entries()) deep.add(id);
          }
        `),
      ).toEqual(["deep"]);
    });

    it("finds a store keyed by the items of a spread, an Array.from or a keys(), values() or entries() chain", () => {
      expect(
        scan(`
          const visits = new Map<string, number>();
          const owners = new Map<number, string>();
          const ids = new Set<string>();
          function w(row: Row, n: number) { visits.set(row.hostId, 1); owners.set(n, row.hostId); ids.add(row.hostId); }
          const spread = new Set<string>();
          const copied = new Set<string>();
          const keyed = new Set<string>();
          const valued = new Set<string>();
          const chained = new Set<string>();
          const fromSet = new Set<string>();
          const counted = new Set<string>();
          function r() {
            for (const id of [...visits.keys()]) spread.add(id);
            Array.from(visits.keys()).forEach((id) => copied.add(id));
            for (const id of visits.keys()) keyed.add(id);
            for (const id of owners.values()) valued.add(id);
            [...owners.entries()].map(([, id]) => chained.add(id));
            for (const id of Array.from(ids)) fromSet.add(id);
            for (const n of visits.values()) counted.add(String(n));
          }
        `).sort(),
      ).toEqual([
        "chained",
        "copied",
        "fromSet",
        "ids",
        "keyed",
        "spread",
        "valued",
        "visits",
      ]);
    });

    it("passes a store keyed by the owner keys a Set holds, read by a for-of or a forEach", () => {
      expect(
        scan(`
          const pending = new Set<string>();
          const flights = new Map<string, number>();
          const minted = new Map<string, number>();
          function ask(owner: HostInstance) { pending.add(ownerKey(owner)); }
          function run() {
            for (const key of pending) flights.set(key, 1);
            pending.forEach((key) => minted.set(key, 1));
          }
        `),
      ).toEqual([]);
    });

    it("finds a store whose key a caller in another scanned file passes a host id", () => {
      expect(
        scanHostIdKeyedStores(CROSS_FILE_CLIENTS_ROOT).map(
          (store) => store.key,
        ),
      ).toEqual(["shared/host-transport/answer-directory.ts::answers"]);
    });

    it("finds a store whose only host-id caller is a gui-app component or a mobile source outside the scan roots", () => {
      expect(
        scanHostIdKeyedStores(OUTSIDE_CALLER_CLIENTS_ROOT).map(
          (store) => store.key,
        ),
      ).toEqual([
        "shared/host-transport/answer-book.ts::answers",
        "shared/host-transport/answer-book.ts::notes",
      ]);
    });

    it("passes an owner key held in a variable or a helper's parameter, and a key of the same name in another function", () => {
      expect(
        scan(`
          const flights = new Map<string, Promise<HostTokenMintOutcome>>();
          function ask(owner: HostInstance) {
            const key = ownerKey(owner);
            flights.set(key, p);
            remember(ownerKey(owner));
          }
          function remember(key: string) { flights.set(key, p); }
          const running = new Set();
          function start(hostId: string) {
            const started = { answer: mint(hostId) };
            running.add(started);
          }
          const counts = new Map<string, number>();
          function a(hostId: string) { const key = keyOf("u", hostId); return key; }
          function b(name: string) { const key = name; counts.set(key, 1); }
        `),
      ).toEqual([]);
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

    it("passes a store built bare whose declared key is not a string", () => {
      expect(
        scan(`
          interface State { readonly refusals: Map<number, FatalErrorDetails> }
          const state: State = { refusals: new Map() };
          class A {
            private admitted: Map<Query, number>;
            constructor() { this.admitted = new Map(); }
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

    it("passes a constant table whose entries read no host id and that is never written after, and a copy", () => {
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

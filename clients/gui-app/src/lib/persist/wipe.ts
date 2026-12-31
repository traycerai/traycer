import { v4 as uuid } from "uuid";
import { phoneDraftLifetimeKey } from "./phone-draft-journal";
import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { reloadRendererWindow } from "@/lib/windows/browser-unload-protection";
import { requireAccountStorageLock } from "./account-storage-lock";
import { resetTabRecoveryHistory } from "@/lib/tab-recovery/history";
import {
  CANVAS_BROWSER_DB_NAME,
  retireCanvasBrowserStorage,
} from "@/stores/epics/canvas/canvas-browser-storage";
// Destructive "wipe all gui-app persisted state" utility.
//
// Bridge-agnostic by design: it takes the host `clear` RPC as a parameter so it
// is unit-testable without React context. The caller (the settings panel / a
// later ticket) resolves the desktop bridge, capability-probes the host `clear`
// RPC, and passes it in. The util only orchestrates the destructive sequence:
//
//   1. Drain                   — drain any pending projection push (so the
//      unload-time flush can't resurrect the snapshot we're about to clear).
//   2. Preference files        — the desktop main process deletes the files
//      the routed preference stores keep. Absent on the web and the phone.
//      It can refuse, so it runs before anything is deleted.
//   3. Host clear              — the authoritative host `clear` RPC. On a
//      shell without the RPC the drain IS the degraded fallback; in web mode
//      the caller passes `null`.
//   4. Blanket-prefix sweep    — remove every `traycer-gui-app:`-prefixed key
//      from BOTH localStorage and sessionStorage, plus the legacy mobile
//      keys identified by retiredMobilePreferredHostKeyPrefix. Auth and
//      other unrelated keys survive. A content-free browser lifetime
//      invalidates pre-Clear writers, including a tab that missed every event.
//   5. Drop renderer dbs       — delete every per-window IndexedDB partition
//      for pasted image bytes, their measured sizes and file-edit recovery
//      drafts, the desktop main process's draft images, plus the
//      app-global legacy stash database the drafts migration reads, so wiped
//      state doesn't leak draft bytes. Enumeration is Chromium-only;
//      absent → no-op.
//   6. Reload last            — re-hydrate from the now-cleared storage / host
//      state without racing a pending write.

import {
  PERSIST_PREFIX,
  persistKey,
  retiredMobilePreferredHostKeyPrefix,
} from "@/lib/persist/keys";
import {
  applyDesktopClear,
  requestDesktopClear,
  type ProvenDesktopClear,
} from "@/lib/persist/preference-storage";
import {
  APPEARANCE_DB_NAME,
  clearAppearanceCache,
} from "@/lib/appearance/appearance-cache";
import { desktopDraftImages } from "@/lib/composer/draft-images-bridge";
import { drainActiveDesktopPerWindowProjection } from "@/lib/windows/per-window-projection-debounce";
import { drainDesktopTabsPersistence } from "@/stores/tabs/desktop-tabs-persistence";
import { appLogger, describeLogError } from "@/lib/logger";
import { FILE_EDIT_RECOVERY_DB_SUFFIX } from "@/lib/workspace/file-edit-recovery-store";
import { HELD_BODY_JOURNAL_DB_NAME } from "@/lib/persist/held-body-journal";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { STASH_DB_NAME } from "@/lib/drafts/stash-migration";
import {
  TRANSCRIPT_IMAGE_DB_SUFFIX,
  TRANSCRIPT_IMAGE_META_DB_SUFFIX,
  transcriptImageDbName,
  transcriptImageMetaDbName,
} from "@/lib/attachments/transcript-image-bytes-store";
import { isWebApp } from "@/lib/mobile-app";
import { endUnsavedDrafts } from "@/lib/persist/phone-draft-commits";
import { writeSetting } from "@/lib/persist/setting-storage";
import { clearChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SKELETON_RESUME_DB_NAME } from "@/stores/chats/skeleton-resume-durable-cache";
import { clearAllSkeletonsForResume } from "@/stores/chats/skeleton-resume-cache";
import {
  VIEW_REPLICA_DB_NAME,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";

// The `:` boundary is load-bearing: a bare `startsWith(PERSIST_PREFIX)` would
// also sweep a hypothetical `traycer-gui-appX:foo` key. Anchoring on the colon
// keeps the sweep to exactly the `traycer-gui-app:` namespace.
const PERSIST_KEY_BOUNDARY = `${PERSIST_PREFIX}:`;

// Renderer IndexedDB partitions are named
// `traycer-gui-app:<partition>:<suffix>`. The suffixes below pin the wipe to
// those stores: landing draft images and their measured sizes, file-edit
// recovery, and transcript chat/artifact image bytes. Other
// `traycer-gui-app:`-prefixed dbs survive.
const LANDING_IMAGE_DB_SUFFIX = ":landing-images";
// Sizes of the images deleted with the store above: kept, they would charge
// the image budget for bytes no longer there.
const LANDING_IMAGE_SIZES_DB_SUFFIX = ":landing-image-sizes";
const RENDERER_DB_SUFFIXES = [
  LANDING_IMAGE_DB_SUFFIX,
  LANDING_IMAGE_SIZES_DB_SUFFIX,
  FILE_EDIT_RECOVERY_DB_SUFFIX,
  TRANSCRIPT_IMAGE_DB_SUFFIX,
  TRANSCRIPT_IMAGE_META_DB_SUFFIX,
] as const;

function sweepStorage(storage: Storage): number {
  // Collect keys first, then remove: mutating during index iteration shifts the
  // remaining indices and would skip keys.
  const keysToRemove: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (
      key !== null &&
      key !== phoneDraftLifetimeKey &&
      (key.startsWith(PERSIST_KEY_BOUNDARY) ||
        key.startsWith(retiredMobilePreferredHostKeyPrefix()))
    ) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) {
    storage.removeItem(key);
  }
  return keysToRemove.length;
}

// Wrap `indexedDB.deleteDatabase` (an async `IDBOpenDBRequest`) in a promise
// A blocked request has not deleted anything. Shared databases must release
// their connections on versionchange; a remaining blocker is a wipe failure.
function deleteDatabaseAwaitable(
  factory: IDBFactory,
  name: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onblocked = () =>
      reject(new Error(`Database deletion blocked by another window: ${name}`));
    request.onerror = () =>
      reject(request.error ?? new Error(`deleteDatabase failed: ${name}`));
  });
}

// Read `indexedDB` through `globalThis` so a runtime where it is undeclared
// (e.g. a node test env) yields `undefined` instead of a `ReferenceError`. The
// annotated return type is load-bearing: the DOM lib declares `indexedDB`
// non-nullable, so without it TS would narrow the value and flag the guard's
// optional chain as unnecessary — but a non-Chromium / node runtime really can
// lack it.
function indexedDBFactory(): IDBFactory | undefined {
  try {
    return globalThis.indexedDB;
  } catch (error) {
    if (error instanceof DOMException && error.name === "SecurityError")
      return undefined;
    throw error;
  }
}

// Renderer db partition names (landing-image, file-edit-recovery) are
// per-window/runtime and only discoverable through enumeration;
// `indexedDB.databases()` is Chromium-only, so on an engine without it those
// names simply can't be found - an accepted leak (the bytes are re-pasteable
// or re-derivable from disk), not a wipe failure.
async function enumeratedRendererDatabaseNames(
  factory: IDBFactory,
): Promise<readonly string[]> {
  if (typeof factory.databases !== "function") {
    appLogger.info("[persist] renderer database enumeration unavailable", {});
    return [];
  }
  let databases: readonly IDBDatabaseInfo[];
  try {
    databases = await factory.databases();
  } catch (error: unknown) {
    appLogger.warn("[persist] renderer database enumeration failed", {
      error: describeLogError(error),
    });
    return [];
  }
  return databases
    .map((db) => db.name)
    .filter(
      (name): name is string =>
        name !== undefined &&
        name.startsWith(PERSIST_KEY_BOUNDARY) &&
        RENDERER_DB_SUFFIXES.some((suffix) => name.endsWith(suffix)),
    );
}

// Drop every landing-image and file-edit-recovery partition this run can
// enumerate, plus the legacy stash database unconditionally by its exact,
// fixed name (`STASH_DB_NAME`, owned by the drafts migration) - unlike the
// per-window partitions, it has exactly one name known ahead of time, so its
// deletion never depends on `databases()` support. `indexedDB` itself absent (e.g. a non-browser runtime) still
// no-ops the whole thing so the wipe reaches the reload.
async function deleteRendererDatabases(): Promise<void> {
  const factory = indexedDBFactory();
  if (factory === undefined) {
    appLogger.info("[persist] renderer database delete unavailable", {
      reason: "no IndexedDB in this runtime",
    });
    return;
  }
  // Emptied, not deleted: other tabs hold it open. It is typed text, so a
  // failure ends the wipe.
  if (isWebApp()) await clearChatDrafts();
  const enumerated = await enumeratedRendererDatabaseNames(factory);
  const names = new Set(enumerated);
  names.add(STASH_DB_NAME);
  names.add(persistKey("tab-recovery"));
  names.add(CANVAS_BROWSER_DB_NAME);
  names.add(APPEARANCE_DB_NAME);
  const accountId = useAuthStore.getState().contextMetadata?.userId ?? null;
  names.add(transcriptImageDbName(null));
  names.add(transcriptImageMetaDbName(null));
  names.add(transcriptImageDbName(accountId));
  names.add(transcriptImageMetaDbName(accountId));
  names.add(SKELETON_RESUME_DB_NAME);
  names.add(VIEW_REPLICA_DB_NAME);
  names.add(HELD_BODY_JOURNAL_DB_NAME);
  // The retired browser catalog store has no reader left, so only this wipe
  // reclaims the URLs and titles an earlier build saved there.
  names.add(persistKey("browser-catalog-v1"));
  // Canvas state and recovery history must be deleted before reload. Other partitions
  // remain best-effort: a single db whose delete errors must not abort
  // the rest of the wipe or - critically - the reload (step 4), which is the
  // real recovery for this renderer. The bytes are
  // re-pasteable (landing), recoverable from disk (file-edit), or already
  // gone from the user's perspective (the legacy stash, whose entries the
  // localStorage sweep never touched but whose db this same step is the only
  // thing that reclaims).
  let failedCount = 0;
  await Promise.all(
    Array.from(names).map((name) =>
      deleteDatabaseAwaitable(factory, name).catch((error: unknown) => {
        if (
          name === persistKey("tab-recovery") ||
          name === CANVAS_BROWSER_DB_NAME
        )
          throw error;
        failedCount += 1;
        appLogger.warn("[persist] renderer database delete failed", {
          error: describeLogError(error),
        });
      }),
    ),
  );
  appLogger.info("[persist] renderer database delete complete", {
    databaseCount: names.size,
    failedCount,
  });
}

/** Steps 2–5 of {@link clearAllPersistedStores}. */
async function clearSharedStores(args: {
  hostClear: (() => Promise<void>) | null;
}): Promise<void> {
  // 2. Preference files. The main process can refuse the clear before
  //    accepting it (its ledger unreadable, its folder unlistable), so it
  //    runs before every destructive step below: a refused clear deletes
  //    nothing. Main replies only once its ledger holding the clear is
  //    proven on disk, so nothing below deletes before that; the wait holds
  //    no account retirement lock, so a sign-out in another window is not
  //    held behind it. A clear it replied to has already reset every window's
  //    choices; if a later step then fails, Settings reports it and a second
  //    Clear finishes the rest. Main retries file cleanup independently of
  //    the renderer sweep.
  let cleared: ProvenDesktopClear | null;
  try {
    cleared = await requestDesktopClear();
  } catch (error) {
    appLogger.warn("[persist] preference files clear failed", {
      error: loggableDesktopStateIpcError(error),
    });
    // The main process's reason is for the log; the person is told only
    // that local app state was not cleared.
    throw new Error("", { cause: error });
  }
  // 3. The authoritative host clear when the RPC exists. On a shell
  //    without it (older preload) the drain above is the degraded
  //    fallback; in web mode `hostClear` is null.
  if (args.hostClear !== null) {
    try {
      await args.hostClear();
    } catch (error) {
      appLogger.warn("[persist] host-side state clear failed", {
        error: loggableDesktopStateIpcError(error),
      });
      throw error;
    }
  } else {
    appLogger.info("[persist] host-side state clear unavailable", {});
  }

  const { localStorageCount, sessionStorageCount } =
    await requireAccountStorageLock(async (turn) => {
      applyDesktopClear(cleared);

      await resetTabRecoveryHistory();
      await retireCanvasBrowserStorage();

      // Stop writes only after the authoritative clears succeed. A failed
      // clear leaves the mounted editors and draft writers usable. The sweep
      // below can now remove their journal without a pagehide write recreating it.
      await fileEditRuntimeRegistry.teardown();

      // 4. Sweep before writers under the new clear revision take the lock.
      const sweep = () => {
        const token = uuid();
        // A full storage has no room for this until the sweep made some. Other
        // tabs hear of the sweep only after it, when the new lifetime stands.
        if (cleared === null)
          writeSetting(phoneDraftLifetimeKey, "clearing:" + token);
        const counts = {
          localStorageCount: sweepStorage(window.localStorage),
          sessionStorageCount: sweepStorage(window.sessionStorage),
        };
        if (cleared === null) writeSetting(phoneDraftLifetimeKey, token);
        return counts;
      };
      return cleared === null ? turn("clear", sweep) : sweep();
    });
  appLogger.info("[persist] browser storage sweep complete", {
    localStorageCount,
    sessionStorageCount,
  });

  // 5. Drop every renderer-owned IndexedDB partition.
  //    The localStorage sweep above already removed the draft keys that point
  //    at some of these bytes; this reclaims the bytes themselves so nothing
  //    leaks past the wipe.
  await clearAppearanceCache().catch((error: unknown) => {
    appLogger.warn("[persist] appearance cache clear failed", {
      error: describeLogError(error),
    });
  });
  await clearAllSkeletonsForResume();
  // Fences queued replica writes before its database is deleted below.
  await viewReplicaStore.evict({ kind: "identity-retired" });
  await deleteRendererDatabases();
  // Desktop keeps draft images in the main process, which deletes them once
  // it accepts the clear (step 2) and retries until it has, at the next start
  // too. Waited for like the partitions above, and best-effort like them.
  await desktopDraftImages()
    ?.clearCompleted()
    .catch((error: unknown) => {
      appLogger.warn("[persist] draft images clear failed", {
        error: loggableDesktopStateIpcError(error),
      });
    });
}

function withDesktopClearLock(run: () => Promise<void>): Promise<void> {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks === undefined
    ? run()
    : browser.locks.request("traycer-desktop-clear", run);
}

export async function clearAllPersistedStores(args: {
  hostClear: (() => Promise<void>) | null;
}): Promise<void> {
  appLogger.info("[persist] clearing local GUI state", {
    hasHostClear: args.hostClear !== null,
  });
  // 1. Drain any pending projection push FIRST. This flushes it to the host
  //    and leaves nothing owed, so the beforeunload/pagehide flush
  //    fired during the reload below can't re-push pre-wipe state and re-create
  //    the snapshot we're about to clear. A push main applied but has not
  //    proven written does not stop the clear: nothing resends it.
  await drainActiveDesktopPerWindowProjection();
  await drainDesktopTabsPersistence().catch((error: unknown) => {
    // The wipe continues either way, but this is the only signal that the
    // pre-wipe drain failed - every other failure path here logs too.
    appLogger.warn("[persist] tabs persistence drain failed", {
      error: loggableDesktopStateIpcError(error),
    });
  });
  // 2–5 run under one Clear-wide lock, from main's Clear through the last
  //    shared deletion: a Clear another window asks meanwhile is asked only
  //    after this one's sweep, so no sweep runs under an older proof than
  //    the newest. It is not the account retirement lock, which step 4
  //    takes alone, so a sign-out never waits on a Clear's proof.
  await withDesktopClearLock(() => clearSharedStores(args));

  // 6. Reload last.
  appLogger.info("[persist] local GUI state clear complete - reloading", {});
  if (isWebApp()) endUnsavedDrafts();
  reloadRendererWindow();
}

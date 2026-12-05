import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type { LandingDraftTransfer } from "../windows/per-window-state";
import { movedTabLayout } from "../windows/moved-tab-layout";
import { dialog } from "electron";
import { config } from "../../config";
import { log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type {
  OpenDraftInNewWindowResult,
  OpenEpicInNewWindowResult,
  PerWindowEpicViewTab,
} from "../../ipc-contracts/window-types";
import {
  assertString,
  buildDraftInitialRoute,
  buildEpicInitialRoute,
  parseInitialRoute,
  parseOptionalTitle,
} from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

export function registerWindowsIpc(bridge: RunnerIpcBridge): void {
  bridge.handleInvoke(RunnerHostInvoke.workspaceFoldersPick, async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory", "multiSelections", "createDirectory"],
    });
    return result.canceled ? [] : result.filePaths;
  });

  bridge.handleInvoke(RunnerHostInvoke.windowsList, () => {
    return bridge.windowRegistry.list();
  });

  bridge.handleInvoke(
    RunnerHostInvoke.windowsRequestNew,
    async (_event, initialRoute: unknown) => {
      await bridge.windowRegistry.create({
        initialRoute: parseInitialRoute(initialRoute),
        beforeLoad: null,
      });
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.windowsRequestFocus,
    (_event, windowId: unknown) => {
      assertString(windowId, "windows.requestFocus");
      bridge.windowRegistry.focusById(windowId);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.windowsRequestClose,
    async (_event, windowId: unknown) => {
      assertString(windowId, "windows.requestClose");
      await bridge.windowRegistry.closeById(windowId);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
    async (event, epicId: unknown, title: unknown, tabId: unknown) => {
      assertString(epicId, "windows.requestOpenEpicInNewWindow");
      assertString(tabId, "windows.requestOpenEpicInNewWindow");
      const sourceWindowId = bridge.resolveSenderWindowId(event);
      if (sourceWindowId === null) {
        log.warn(
          "[runner-ipc] requestOpenEpicInNewWindow from unknown window",
          {},
        );
        return { result: "queued-discard", windowId: "" };
      }
      return openEpicInNewWindow(
        bridge,
        sourceWindowId,
        epicId,
        parseOptionalTitle(title),
        tabId,
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
    async (event, draftId: unknown) => {
      assertString(draftId, "windows.requestOpenDraftInNewWindow");
      const sourceWindowId = bridge.resolveSenderWindowId(event);
      if (sourceWindowId === null) {
        log.warn(
          "[runner-ipc] requestOpenDraftInNewWindow from unknown window",
          {},
        );
        return { result: "not-found", windowId: "" };
      }
      return openDraftInNewWindow(bridge, sourceWindowId, draftId);
    },
  );

  bridge.handleSync(
    RunnerHostSync.authnBaseUrl,
    () => bridge.options.authnBaseUrl,
  );
  // Empty string → renderer falls back to the compile-time custom-scheme
  // redirect (`DESKTOP_REDIRECT_URI`). A non-empty value is the dev loopback.
  bridge.handleSync(
    RunnerHostSync.authRedirectUri,
    () => bridge.options.authRedirectUri ?? "",
  );
  bridge.handleSync(RunnerHostSync.windowId, (event) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId !== null) {
      bridge.replayCurrentStateToWindow(windowId);
    }
    return windowId;
  });
  bridge.handleSync(
    RunnerHostSync.sentryRendererDsn,
    () => config.sentryRendererDsn,
  );

  let liveWindowIds = new Set(
    bridge.windowRegistry.records().map((record) => record.windowId),
  );
  const onWindowRegistryChange = (): void => {
    const nextLiveWindowIds = new Set(
      bridge.windowRegistry.records().map((record) => record.windowId),
    );
    // Only a deliberate mid-session close (other windows still open, not
    // quitting) prunes the durable per-window restore snapshot. A close that is
    // really a quit/leave gesture must preserve it - see
    // `shouldPreserveClosedWindowSnapshot`.
    const preserveClosedSnapshots = shouldPreserveClosedWindowSnapshot({
      quitting: bridge.quitState.isQuitting(),
      remainingWindowCount: nextLiveWindowIds.size,
    });
    for (const windowId of liveWindowIds) {
      if (nextLiveWindowIds.has(windowId)) {
        continue;
      }
      // Ownership is regenerated from the restored window snapshots at startup
      // (`reconcileRestoredWindows`), so releasing it here is safe for restore
      // and keeps live-session ownership consistent with the closed window.
      bridge.ownership.releaseWindow(windowId);
      if (!preserveClosedSnapshots) {
        const remainingWindowId =
          bridge.windowRegistry.getMruRecord()?.windowId ??
          nextLiveWindowIds.values().next().value ??
          null;
        bridge.perWindowState.closeWindow(windowId, remainingWindowId);
      }
    }
    liveWindowIds = nextLiveWindowIds;
    bridge.pruneClosedWindowState();
    bridge.fanOut(RunnerHostEvent.windowsChange, bridge.windowRegistry.list());
    bridge.flushPendingAuthReturnSignal();
  };
  bridge.windowRegistry.on("change", onWindowRegistryChange);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", onWindowRegistryChange);
  });

  bridge.fanOut(RunnerHostEvent.windowsChange, bridge.windowRegistry.list());
}

/**
 * Decides whether a window that just vanished from the registry should KEEP its
 * durable per-window restore snapshot (open epic tabs, pane layout, drafts).
 *
 * Preserve when the close is really a quit/leave gesture:
 *  - `quitting` - the shell has begun quitting (Cmd+Q / "Quit Traycer" / the
 *    auto-update install re-quit). During quit no close should destroy state,
 *    so ALL closing windows are preserved regardless of how many remain.
 *  - `remainingWindowCount === 0` - this was the last remaining window. On
 *    Win/Linux the native `closed` event (and this listener) fire BEFORE
 *    `window-all-closed` -> `app.quit()` -> `before-quit`, so the `quitting`
 *    flag is not yet set on that path; the last-window check covers the race.
 *    On macOS a red-light close of the last window keeps the app alive, and the
 *    snapshot must survive so a later quit -> relaunch, or a dock `activate`,
 *    restores it.
 *
 * Prune only a deliberate mid-session close: another window is still open and
 * the shell is not quitting, so relaunch must not resurrect the closed window.
 */
export function shouldPreserveClosedWindowSnapshot(input: {
  readonly quitting: boolean;
  readonly remainingWindowCount: number;
}): boolean {
  return input.quitting || input.remainingWindowCount === 0;
}

async function openEpicInNewWindow(
  bridge: RunnerIpcBridge,
  sourceWindowId: string,
  epicId: string,
  title: string,
  tabId: string,
): Promise<OpenEpicInNewWindowResult> {
  const currentOwner = bridge.ownership.getOwner(tabId);
  if (currentOwner !== null && currentOwner !== sourceWindowId) {
    if (bridge.windowRegistry.focusById(currentOwner)) {
      return { result: "focused", windowId: currentOwner };
    }
    bridge.ownership.release(tabId, currentOwner);
  }

  const sourceSnapshot = bridge.perWindowState.get(sourceWindowId);
  const sourceTab = sourceSnapshot.epicTabs.find((tab) => tab.id === tabId);
  const movedTabId = sourceTab?.id ?? tabId;
  const destinationTab: PerWindowEpicViewTab = {
    id: movedTabId,
    epicId,
    name: sourceTab?.name ?? title,
    // A tab keeps the surface it was moved on. Dropping `surfaceMode` here
    // restored a pending phase-migration tab as the normal Epic surface in the
    // destination window. Older snapshots legitimately omit the field, so it is
    // carried only when the source actually had one.
    ...(sourceTab?.surfaceMode === undefined
      ? {}
      : { surfaceMode: sourceTab.surfaceMode }),
  };
  const destinationCanvas = sourceSnapshot.canvasByTabId[movedTabId];
  const remainingTabs = sourceSnapshot.epicTabs.filter(
    (tab) => tab.id !== movedTabId,
  );
  const sourceActiveTabId = sourceSnapshot.activeTabId;
  const nextSourceActiveTabId =
    sourceActiveTabId === movedTabId
      ? (remainingTabs[remainingTabs.length - 1]?.id ?? null)
      : sourceActiveTabId;

  const destination = { windowId: null as string | null };
  let destinationWindowId: string;
  try {
    destinationWindowId = await bridge.windowRegistry.create({
      initialRoute: buildEpicInitialRoute(epicId, movedTabId),
      beforeLoad: (windowId) => {
        destination.windowId = windowId;
        if (currentOwner === sourceWindowId) {
          bridge.ownership.transfer(movedTabId, sourceWindowId, windowId);
        } else {
          bridge.ownership.claim(movedTabId, epicId, windowId);
        }
        // `IpcPerWindowState.update` is allowed to be synchronous, so it is
        // invoked inside the `then` callback. Passed directly as the
        // `Promise.resolve(...)` argument it runs before `.catch` is attached,
        // and a synchronous throw would escape this handler and abort
        // `beforeLoad` - failing the whole move over a persistence warning.
        void Promise.resolve()
          .then(() =>
            bridge.perWindowState.update(windowId, {
              epicTabs: [destinationTab],
              activeTabId: movedTabId,
              tabStripLayout: movedTabLayout(
                sourceSnapshot.tabStripLayout,
                "epic",
                movedTabId,
              ),
              canvasByTabId:
                destinationCanvas === undefined
                  ? {}
                  : { [movedTabId]: destinationCanvas },
              landingDrafts: [],
              activeLandingDraftId: null,
            }),
          )
          .catch((error: unknown) => {
            log.warn(
              "[windows-ipc] destination move state persistence failed",
              {
                windowId,
                error: loggableError(error),
              },
            );
          });
      },
    });
  } catch (err) {
    await rollbackFailedEpicMove(
      bridge,
      movedTabId,
      sourceWindowId,
      currentOwner,
      destination.windowId,
    );
    throw err;
  }

  // Deferred for the same reason as the destination write above: the move has
  // already succeeded here, so a synchronous throw from a synchronous `update`
  // implementation must not reject the completed move.
  void Promise.resolve()
    .then(() =>
      bridge.perWindowState.update(sourceWindowId, {
        epicTabs: remainingTabs,
        activeTabId: nextSourceActiveTabId,
        canvasByTabId: { [movedTabId]: null },
      }),
    )
    .catch((error: unknown) => {
      log.warn("[windows-ipc] source move state persistence failed", {
        windowId: sourceWindowId,
        error: loggableError(error),
      });
    });
  bridge.windowRegistry.focusById(destinationWindowId);
  return { result: "moved", windowId: destinationWindowId };
}

/**
 * Move a landing DRAFT into its own window. Structurally the epic move minus
 * ownership: a draft's whole substance is its per-window record (content is
 * hash-only editor JSON), so the move IS the relocation of that record - the
 * destination is seeded with it in `beforeLoad`, before its renderer loads.
 * The draft's image BYTES do not travel here: they live in a per-window
 * IndexedDB partition the main process cannot reach, so the renderer stages
 * them in a handoff DB before invoking this (see `landing-image-move.ts`).
 *
 * The source snapshot is trusted as current because the renderer flushes its
 * per-window projection before invoking this - the same barrier the epic move
 * uses. A draft absent from the flushed snapshot is a refused move, never a
 * guess.
 */
async function openDraftInNewWindow(
  bridge: RunnerIpcBridge,
  sourceWindowId: string,
  draftId: string,
): Promise<OpenDraftInNewWindowResult> {
  const refused = { result: "not-found", windowId: "" } as const;
  if (
    bridge.perWindowState.landingDraftMoveAdmission(sourceWindowId, draftId) ===
    "retired"
  )
    return refused;
  const move: {
    windowId: string | null;
    transfer: LandingDraftTransfer | null;
    pending: Promise<LandingDraftTransfer | null> | null;
    refused: boolean;
  } = {
    windowId: null,
    transfer: null,
    pending: null,
    refused: false,
  };
  const lifetime = new AbortController();
  const windowChanged = (): void => {
    if (move.windowId === null) return;
    const records = bridge.windowRegistry.records();
    if (
      !records.some(({ windowId }) => windowId === move.windowId) ||
      (move.pending !== null &&
        !records.some(({ windowId }) => windowId === sourceWindowId))
    )
      lifetime.abort();
  };
  bridge.windowRegistry.on("change", windowChanged);
  try {
    const destinationWindowId = await bridge.windowRegistry.create({
      initialRoute: buildDraftInitialRoute(draftId),
      beforeLoad: async (windowId) => {
        move.windowId = windowId;
        if (
          bridge.perWindowState.landingDraftMoveAdmission(
            sourceWindowId,
            draftId,
          ) === "unknown"
        ) {
          move.pending = bridge.perWindowState.waitForLandingDraftMove(
            sourceWindowId,
            windowId,
            draftId,
            lifetime.signal,
          );
          return;
        }
        const transfer = bridge.perWindowState.moveLandingDraft(
          sourceWindowId,
          windowId,
          draftId,
        );
        if (transfer === null) {
          move.refused = true;
          throw new Error("The source draft is no longer open");
        }
        move.transfer = transfer;
        await transfer.accepted;
      },
    });
    bridge.windowRegistry.focusById(destinationWindowId);
    if (move.pending !== null) {
      move.transfer = await move.pending;
      if (move.transfer === null) {
        await closeWindowHoldingNoTabs(bridge, destinationWindowId);
        return refused;
      }
      await move.transfer.accepted;
    }
    return { result: "moved", windowId: destinationWindowId };
  } catch (error) {
    lifetime.abort();
    if (move.pending !== null && move.transfer === null)
      move.transfer = await move.pending;
    if (move.windowId !== null) {
      const rollback =
        move.transfer === null
          ? Promise.resolve()
          : bridge.perWindowState.rollbackLandingDraftMove(move.transfer);
      if (rollback !== null) {
        try {
          await rollback;
        } finally {
          // Main has accepted the rollback even if its first write failed.
          // Queue the removal with the owed snapshot and recheck the live
          // destination, which could have received work during that write.
          await closeWindowHoldingNoTabs(bridge, move.windowId);
        }
      }
    }
    if (move.refused) return refused;
    throw error;
  } finally {
    lifetime.abort();
    bridge.windowRegistry.off("change", windowChanged);
  }
}

/**
 * Closes the window and drops its snapshot only while it holds no tab. Its
 * close can wait on a question or a last snapshot, and work saved meanwhile
 * keeps the window open.
 */
async function closeWindowHoldingNoTabs(
  bridge: RunnerIpcBridge,
  windowId: string,
): Promise<void> {
  const { perWindowState, windowRegistry } = bridge;
  if (!perWindowState.holdsNoTabs(windowId)) return;
  if (
    !windowRegistry.records().some((record) => record.windowId === windowId)
  ) {
    perWindowState.clear(windowId);
    return;
  }
  await windowRegistry.forceCloseById(windowId, () => {
    if (!perWindowState.holdsNoTabs(windowId)) return false;
    perWindowState.clear(windowId);
    return true;
  });
}

async function rollbackFailedEpicMove(
  bridge: RunnerIpcBridge,
  tabId: string,
  sourceWindowId: string,
  previousOwner: string | null,
  destinationWindowId: string | null,
): Promise<void> {
  if (destinationWindowId === null) return;
  await bridge.windowRegistry.forceCloseById(destinationWindowId, () => {
    if (bridge.ownership.getOwner(tabId) === destinationWindowId) {
      if (previousOwner === sourceWindowId) {
        bridge.ownership.transfer(tabId, destinationWindowId, sourceWindowId);
      } else {
        bridge.ownership.release(tabId, destinationWindowId);
      }
    }
    bridge.perWindowState.clear(destinationWindowId);
    return true;
  });
}

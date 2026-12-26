import { parseLaunchPanel } from "../../ipc-contracts/launch-panel";
import { showOpenDialog } from "../app/open-dialog";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import type { LandingDraftTransfer } from "../windows/per-window-state";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { config } from "../../config";
import { log } from "../app/logger";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type {
  MarkedDraftMove,
  MarkedDraftMoveRequest,
  OpenDraftInNewWindowResult,
  OpenEpicInNewWindowResult,
  PerWindowEpicViewTab,
  PerWindowStatePatch,
} from "../../ipc-contracts/window-types";
import {
  assertString,
  buildDraftInitialRoute,
  buildEpicInitialRoute,
  parseInitialRoute,
  parseOptionalTitle,
} from "./ipc-parsers";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

const markedMoveRequest = z.object({
  attemptId: z.string().min(1),
  recoveryDraftId: z.string().min(1),
  ownershipEpoch: z.string().min(1).nullable(),
  clearRevision: z.number().int().nonnegative(),
});

export function registerWindowsIpc(bridge: RunnerIpcBridge): void {
  bridge.handleInvoke(RunnerHostInvoke.workspaceFoldersPick, async () => {
    const result = await showOpenDialog("workspace", undefined, {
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
    async (event, draftId: unknown, admissionId: unknown, marked: unknown) => {
      assertString(draftId, "windows.requestOpenDraftInNewWindow");
      const sourceWindowId = bridge.resolveSenderWindowId(event);
      if (sourceWindowId === null) {
        log.warn(
          "[runner-ipc] requestOpenDraftInNewWindow from unknown window",
          {},
        );
        return { result: "not-found", windowId: "" };
      }
      const parsed = markedMoveRequest.optional().safeParse(marked);
      if (!parsed.success) return { result: "not-found", windowId: "" };
      return openDraftInNewWindow(
        bridge,
        event,
        sourceWindowId,
        draftId,
        typeof admissionId === "number" && Number.isSafeInteger(admissionId)
          ? admissionId
          : undefined,
        parsed.data,
      );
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
  bridge.handleInvoke(
    RunnerHostInvoke.windowsReportLaunchPanel,
    (event, admission, raw) => {
      const id = bridge.resolveSenderWindowId(event);
      if (
        id === null ||
        event.senderFrame !== event.sender.mainFrame ||
        typeof admission !== "number" ||
        !Number.isSafeInteger(admission)
      )
        return;
      const panel = parseLaunchPanel(raw);
      if (raw !== null && !panel) return;
      bridge.perWindowState.reportLaunchPanel?.(id, admission, panel);
    },
  );

  bridge.handleSync(RunnerHostSync.initialRoute, (event, withPanel) => {
    const windowId = bridge.resolveSenderWindowId(event);
    if (windowId === null) return null;
    const route =
      bridge.windowRegistry.getRecordById(windowId)?.initialRoute ?? null;
    if (withPanel !== true) return route;
    return {
      route,
      panel:
        route === null
          ? null
          : (bridge.perWindowState.launchPanel?.(windowId) ?? null),
    };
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
    const focused = bridge.windowRegistry.mostRecentlyFocusedId();
    const survivors = [
      ...(focused !== null && nextLiveWindowIds.has(focused) ? [focused] : []),
      ...nextLiveWindowIds,
    ];
    for (const windowId of liveWindowIds) {
      if (nextLiveWindowIds.has(windowId)) {
        continue;
      }
      // Ownership is regenerated from the restored window snapshots at startup
      // (`reconcileRestoredWindows`), so releasing it here is safe for restore
      // and keeps live-session ownership consistent with the closed window.
      bridge.ownership.releaseWindow(windowId);
      if (!preserveClosedSnapshots) {
        bridge.perWindowState.closeWindow(windowId, survivors);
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
  const sourceSnapshot =
    bridge.perWindowState.landingProjection(sourceWindowId);
  const { landingAdmissionId } = sourceSnapshot;
  const current = bridge.perWindowState.landingMoveLifetime(
    sourceWindowId,
    landingAdmissionId,
  );
  const sourceTab = sourceSnapshot.epicTabs.find((tab) => tab.id === tabId);
  if (
    !current() ||
    (bridge.perWindowState.requiresLandingAdmission() &&
      sourceTab?.epicId !== epicId)
  )
    return { result: "queued-discard", windowId: "" };
  const currentOwner = bridge.ownership.getOwner(tabId);
  if (currentOwner !== null && currentOwner !== sourceWindowId) {
    if (bridge.windowRegistry.focusById(currentOwner)) {
      return { result: "focused", windowId: currentOwner };
    }
    bridge.ownership.release(tabId, currentOwner);
  }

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
  // Both updates apply synchronously before their durability promises settle.
  // A save failure is a warning, including a synchronous throw from a bridge.
  const save = async (
    windowId: string,
    patch: PerWindowStatePatch,
  ): Promise<void> => {
    try {
      await bridge.perWindowState.update(windowId, {
        ...patch,
        landingAdmissionId,
        ...(windowId === sourceWindowId ? {} : { seedFrom: sourceWindowId }),
      });
    } catch (error) {
      log.warn("[windows-ipc] tab move state persistence failed", {
        windowId,
        error: loggableError(error),
      });
    }
  };
  const canvasByTabId =
    destinationCanvas === undefined ? {} : { [movedTabId]: destinationCanvas };
  const route = buildEpicInitialRoute(epicId, movedTabId);
  const removeSource = () =>
    save(sourceWindowId, {
      ...(sourceSnapshot.activeRoute?.split(/[?#]/u, 1)[0] === route
        ? { activeRoute: null }
        : {}),
      epicTabs: remainingTabs,
      activeTabId: nextSourceActiveTabId,
      canvasByTabId: { [movedTabId]: null },
    });
  const restoreSource = () => {
    if (landingAdmissionId === undefined || sourceTab === undefined) return;
    const live = bridge.perWindowState.get(sourceWindowId);
    if (live.epicTabs.some((tab) => tab.id === movedTabId)) return;
    const tabs = [...live.epicTabs];
    tabs.splice(sourceSnapshot.epicTabs.indexOf(sourceTab), 0, sourceTab);
    void save(sourceWindowId, {
      epicTabs: tabs,
      canvasByTabId,
      // Restore the old selection and layout only if no edit followed removal.
      ...(live.revision === (sourceSnapshot.revision ?? 0) + 1
        ? {
            activeTabId: sourceActiveTabId,
            activeRoute: sourceSnapshot.activeRoute,
            // The projected strip alone cannot reconstruct draft placements.
            ...((sourceSnapshot.landingPlacements?.length ?? 0) === 0
              ? { tabStripLayout: sourceSnapshot.tabStripLayout }
              : {}),
          }
        : {}),
    });
  };
  let seeded = false;
  let destinationWindowId: string;
  try {
    destinationWindowId = await bridge.windowRegistry.create({
      initialRoute: landingAdmissionId === undefined ? route : null,
      beforeLoad: (windowId) => {
        destination.windowId = windowId;
        if (!current()) return;
        if (currentOwner === sourceWindowId) {
          bridge.ownership.transfer(movedTabId, sourceWindowId, windowId);
        } else {
          bridge.ownership.claim(movedTabId, epicId, windowId);
        }
        void save(windowId, {
          activeRoute: landingAdmissionId === undefined ? null : route,
          epicTabs: [destinationTab],
          activeTabId: movedTabId,
          tabStripLayout: null,
          canvasByTabId,
          landingDrafts: [],
          activeLandingDraftId: null,
        });
        seeded = true;
        if (landingAdmissionId !== undefined) void removeSource();
      },
    });
  } catch (err) {
    const failed = destination.windowId;
    if (failed !== null && current()) {
      let rolledBack = false;
      await bridge.windowRegistry.forceCloseById(failed, () => {
        if (!current()) return false;
        if (bridge.ownership.getOwner(movedTabId) === failed) {
          rolledBack = true;
          restoreSource();
          if (currentOwner === sourceWindowId) {
            bridge.ownership.transfer(movedTabId, failed, sourceWindowId);
          } else {
            bridge.ownership.release(movedTabId, failed);
          }
        }
        bridge.perWindowState.clear(failed);
        return true;
      });
      // A native close during load can leave forceCloseById no window to close.
      if (
        !rolledBack &&
        landingAdmissionId !== undefined &&
        current() &&
        bridge.windowRegistry.getRecordById(failed) === null &&
        bridge.ownership.getOwner(movedTabId) === null
      ) {
        bridge.perWindowState.clear(failed);
        restoreSource();
        if (currentOwner === sourceWindowId && current())
          bridge.ownership.claim(movedTabId, epicId, sourceWindowId);
      }
    } else if (failed !== null && !seeded) {
      await bridge.windowRegistry.forceCloseById(failed, () => true);
    }
    throw err;
  }

  if (!current()) {
    if (!seeded)
      await bridge.windowRegistry.forceCloseById(
        destinationWindowId,
        () => true,
      );
    return { result: "queued-discard", windowId: "" };
  }
  if (landingAdmissionId === undefined) void removeSource();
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
 * The renderer flushes before requesting a move. Edits can still reach main
 * before acceptance, so only the actual transfer can identify what moved.
 */
async function openDraftInNewWindow(
  bridge: RunnerIpcBridge,
  event: IpcMainInvokeEvent,
  sourceWindowId: string,
  draftId: string,
  admissionId: number | undefined,
  marked: MarkedDraftMoveRequest | undefined,
): Promise<OpenDraftInNewWindowResult> {
  const refused = { result: "not-found", windowId: "" } as const;
  const bound = bridge.perWindowState.landingMoveLifetime(
    sourceWindowId,
    admissionId,
  );
  // A marked request reaches its attempt first: a refusal before any
  // transfer is attested only once no outstanding attempt shares its IDs.
  if (marked === undefined && !bound()) return refused;
  const sourceRetired =
    bridge.perWindowState.landingDraftMoveAdmission(sourceWindowId, draftId) ===
    "retired";
  if (sourceRetired && marked === undefined) return refused;
  const notTransferred =
    marked === undefined
      ? refused
      : { ...refused, notTransferredAttemptId: marked.attemptId };
  const lifetime = new AbortController();
  const attempt =
    marked === undefined
      ? null
      : (bridge.beginMarkedDraftMove?.(
          event,
          sourceWindowId,
          marked,
          bound,
          lifetime,
          sourceRetired,
        ) ?? null);
  if (attempt === "declined") return notTransferred;
  if (marked !== undefined && attempt === null) return refused;
  const current = (): boolean =>
    attempt === null ? bound() : !lifetime.signal.aborted && attempt.current();
  const request = {
    draftId,
    current,
    marked:
      attempt !== null && marked !== undefined
        ? { ...marked, witness: attempt.witness }
        : undefined,
  };
  const move: {
    windowId: string | null;
    // Set before main is asked to transfer. Until then no exit can have
    // moved the draft, so a marked attempt can attest that it did not.
    started: boolean;
    transfer: LandingDraftTransfer | null;
    pending: Promise<LandingDraftTransfer | null> | null;
    refusal: OpenDraftInNewWindowResult | null;
  } = {
    windowId: null,
    started: false,
    transfer: null,
    pending: null,
    refusal: null,
  };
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
  const afterDestinationClose =
    async (): Promise<OpenDraftInNewWindowResult | null> => {
      const transfer = move.transfer;
      if (
        transfer?.readAfterClose === undefined ||
        bridge.windowRegistry
          .records()
          .some(({ windowId }) => windowId === transfer.destinationWindowId)
      )
        return null;
      // A close can reject the window load while a deferred transfer is writing.
      // Only an accepted transfer can be attested to its original document.
      try {
        await transfer.accepted;
      } catch {
        return null;
      }
      if (!attempt?.current()) return null;
      const holder = transfer.readAfterClose();
      if (holder === null) return null;
      return holder.windowId === sourceWindowId
        ? { result: "returned", ...holder }
        : {
            result: "moved",
            windowId: holder.windowId,
            landingDraftMove: holder.landingDraftMove,
          };
    };
  try {
    if (!current()) return notTransferred;
    bridge.windowRegistry.on("change", windowChanged);
    const destinationWindowId = await bridge.windowRegistry.create({
      initialRoute: bridge.perWindowState.requiresLandingAdmission()
        ? "/"
        : buildDraftInitialRoute(draftId),
      beforeLoad: async (windowId) => {
        move.windowId = windowId;
        if (!current()) {
          move.refusal = notTransferred;
          throw new Error("The source draft account changed");
        }
        if (
          bridge.perWindowState.landingDraftMoveAdmission(
            sourceWindowId,
            draftId,
          ) === "unknown"
        ) {
          move.started = true;
          move.pending = bridge.perWindowState.waitForLandingDraftMove(
            sourceWindowId,
            windowId,
            request,
            lifetime.signal,
          );
          return;
        }
        move.started = true;
        const transfer = await bridge.perWindowState.moveLandingDraftWhenReady(
          sourceWindowId,
          windowId,
          request,
        );
        if (transfer === null) {
          // Only an explicit null establishes that main declined the move.
          // An exception can follow publication before the transfer returns.
          move.refusal = notTransferred;
          throw new Error("The source draft is no longer open");
        }
        move.transfer = transfer;
        await transfer.accepted;
      },
    });
    if (move.pending !== null) {
      move.transfer = await move.pending;
      if (move.transfer === null) {
        // The wait resolves null only when it moved nothing.
        await closeWindowHoldingNoTabs(bridge, destinationWindowId);
        return notTransferred;
      }
      await move.transfer.accepted;
    }
    if (!current()) return (await afterDestinationClose()) ?? refused;
    bridge.windowRegistry.focusById(destinationWindowId);
    const landingDraftMove = move.transfer?.readSourceMove?.(
      sourceWindowId,
      "reply",
    );
    return {
      result: "moved",
      windowId: destinationWindowId,
      ...(landingDraftMove === undefined ? {} : { landingDraftMove }),
    };
  } catch (error) {
    // Only an issued forward notice can be repeated. Aborting the pending
    // move ends that read, and undoing the transfer replaces its owner.
    let forward: MarkedDraftMove | undefined;
    try {
      forward = move.transfer?.readSourceMove?.(sourceWindowId, "reply");
    } catch {
      // Losing the frame must not prevent the original rollback.
    }
    lifetime.abort();
    if (move.pending !== null && move.transfer === null)
      move.transfer = await move.pending;
    if (forward === undefined && move.transfer !== null) {
      const returned = await afterDestinationClose();
      if (returned !== null) return returned;
    }
    if (move.windowId !== null) {
      const state = bridge.perWindowState;
      const witnessed =
        move.transfer !== null && forward !== undefined
          ? state.beginLandingDraftRollback(move.transfer)
          : null;
      const rollback =
        move.transfer === null
          ? Promise.resolve()
          : forward === undefined
            ? state.rollbackLandingDraftMove(move.transfer)
            : (witnessed?.accepted ?? null);
      if (rollback !== null) {
        // A witnessed rollback stays applied when its first write fails, and
        // the store retries that write, so it still answers `rolled-back`.
        const failure: { error: unknown } | null = await rollback.then(
          () => null,
          (rollbackError: unknown) => ({ error: rollbackError }),
        );
        // Main has accepted the rollback even if its first write failed.
        // Queue the removal with the owed snapshot and recheck the live
        // destination, which could have received work during that write.
        await closeWindowHoldingNoTabs(bridge, move.windowId);
        if (
          witnessed !== null &&
          marked !== undefined &&
          forward !== undefined &&
          attempt?.current()
        ) {
          const ownershipEpoch = witnessed.currentEpoch(marked.clearRevision);
          if (ownershipEpoch !== null)
            return {
              result: "rolled-back",
              windowId: sourceWindowId,
              landingDraftMove: forward,
              ownershipEpoch,
            };
        }
        if (failure !== null) throw failure.error;
      }
    }
    if (move.refusal !== null) return move.refusal;
    if (marked !== undefined && !move.started) return notTransferred;
    throw error;
  } finally {
    lifetime.abort();
    bridge.windowRegistry.off("change", windowChanged);
    attempt?.returned();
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

import { randomUUID } from "node:crypto";
import {
  browserViewportGeometrySchema,
  type BrowserViewportGeometry,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserViewElectronViewport,
  BrowserViewGuestViewportResult,
  BrowserViewGuestViewportRequested,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import type { BrowserViewEntry, BrowserViewSend } from "./browser-view-entry";
import type { BrowserViewEntryRegistry } from "./browser-view-entry-registry";
import type { BrowserViewAnnotationHost } from "./browser-view-annotation-host";
import { applyEntryZoom } from "./browser-view-entry-factory";

interface ViewportEntry {
  latest: BrowserViewElectronViewport;
  confirmed: BrowserViewElectronViewport | null;
  confirmedZoom: number | null;
  work: Promise<void>;
}

class UnrepresentableViewportError extends Error {}

/** The window drew no frame, so the guest has not laid out the new size. */
class ViewportNotDrawnError extends Error {}

interface PendingPresentation {
  readonly entry: BrowserViewEntry;
  readonly revision: number;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/** Orders native metrics with the persistent renderer guest's intrinsic size. */
export class BrowserViewViewport {
  private readonly states = new Map<BrowserViewEntry, ViewportEntry>();
  private readonly pending = new Map<string, PendingPresentation>();

  constructor(
    private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>,
    private readonly annotations: BrowserViewAnnotationHost,
    private readonly send: BrowserViewSend,
    private readonly isScreenLocked: () => boolean,
    private readonly isWindowHeldDrawing: (windowId: string) => boolean,
    private readonly holdWindowDrawing: (windowId: string) => {
      release(): void;
    },
  ) {}

  apply(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    const state = this.states.get(entry) ?? {
      latest: input,
      confirmed: null,
      confirmedZoom: null,
      work: Promise.resolve(),
    };
    if (
      input.connectionId === state.latest.connectionId &&
      input.revision < state.latest.revision
    ) {
      return Promise.reject(
        new Error("A newer viewport request already exists."),
      );
    }
    state.latest = input;
    this.states.set(entry, state);
    const applied = state.work.then(async () => {
      this.requireCurrent(entry, state, input);
      await this.annotations.preserveBeforeViewportChange(entry);
      this.requireCurrent(entry, state, input);
      const before = state.confirmed ?? {
        ...input,
        intent: { mode: "fit" as const },
        geometry: await this.readGeometry(entry),
        touch: false,
        remoteHolder: false,
      };
      try {
        const geometry = await this.land(entry, input);
        this.requireCurrent(entry, state, input);
        if (input.touch === true || state.confirmed?.touch === true)
          await entry.debugSession?.setTouchEmulation(input.touch === true);
        this.requireCurrent(entry, state, input);
        state.confirmed = { ...input, geometry };
        state.confirmedZoom = entry.webContents.getZoomFactor();
        return geometry;
      } catch (error) {
        // A Fit the guest was sent but the window did not draw is not rolled
        // back: Fit is where a failed change falls back to, the guest lays it
        // out on its next frame, and the host keeps it unconfirmed (an older
        // host rolls the setting back itself). After any other failure the
        // guest may still be at its previous size, so that size is restored.
        if (
          input.intent.mode === "fit" &&
          !input.remoteHolder &&
          error instanceof ViewportNotDrawnError
        ) {
          state.confirmed = null;
          throw error;
        }
        if (this.entries.isCurrent(entry)) {
          try {
            await this.land(entry, { ...before, revision: input.revision });
            if (input.touch || before.touch)
              await entry.debugSession?.setTouchEmulation(before.touch);
          } catch (rollbackError) {
            state.confirmed = null;
            // The guest holds the rollback request and lays it out once the
            // window draws, so the reason worth reporting is the first one.
            if (rollbackError instanceof ViewportNotDrawnError) throw error;
            throw new Error(
              "The previous viewport could not be restored. Reset to Fit to recover.",
            );
          }
        }
        throw error;
      }
    });
    state.work = applied.then(
      () => undefined,
      () => undefined,
    );
    return applied;
  }

  holdZoomForNavigation(entry: BrowserViewEntry): void {
    const state = this.states.get(entry);
    if (state?.confirmed?.remoteHolder !== true || state.confirmedZoom === null)
      return;
    if (entry.webContents.getZoomFactor() !== state.confirmedZoom)
      entry.webContents.setZoomFactor(state.confirmedZoom);
  }

  setZoom(entry: BrowserViewEntry, factor: number): Promise<void> {
    const state = this.states.get(entry);
    if (state === undefined) {
      applyEntryZoom(entry, factor);
      return Promise.resolve();
    }
    const work = state.work.then(async () => {
      if (!this.entries.isCurrent(entry) || this.states.get(entry) !== state) {
        throw new Error("The browser tab is no longer available.");
      }
      const previous = entry.webContents.getZoomFactor();
      if (!applyEntryZoom(entry, factor)) return;
      try {
        await this.refreshConfirmed(entry, state);
      } catch (error) {
        applyEntryZoom(entry, previous);
        await this.refreshConfirmed(entry, state);
        throw error;
      }
    });
    state.work = work.catch(() => undefined);
    return work;
  }

  /** Whether recovery changed page zoom after navigation published status. */
  refreshAfterNavigation(entry: BrowserViewEntry): Promise<boolean> {
    const state = this.states.get(entry);
    if (state === undefined) return Promise.resolve(false);
    const work = state.work.then(async () => {
      const previousZoom = state.confirmedZoom;
      if (
        state.confirmed?.remoteHolder === true &&
        previousZoom !== null &&
        entry.webContents.getZoomFactor() !== previousZoom
      ) {
        entry.webContents.setZoomFactor(previousZoom);
        await this.refreshConfirmed(entry, state);
        return true;
      }
      try {
        await this.refreshConfirmed(entry, state);
        return false;
      } catch (error) {
        if (
          !(error instanceof UnrepresentableViewportError) ||
          previousZoom === null
        ) {
          throw error;
        }
        // Electron can choose a saved origin zoom on navigation. Keep the
        // tab's last working zoom if that origin cannot represent its size.
        const originZoom = entry.webContents.getZoomFactor();
        entry.webContents.setZoomFactor(previousZoom);
        await this.refreshConfirmed(entry, state);
        return entry.webContents.getZoomFactor() !== originZoom;
      }
    });
    state.work = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async refreshConfirmed(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<void> {
    const confirmed = state.confirmed;
    if (
      confirmed === null ||
      !this.entries.isCurrent(entry) ||
      this.states.get(entry) !== state
    )
      return;
    const current = confirmed.remoteHolder
      ? await this.readGeometry(entry)
      : null;
    const geometry =
      current !== null &&
      current.width === confirmed.geometry.width &&
      current.height === confirmed.geometry.height
        ? current
        : confirmed.intent.mode === "fixed" || confirmed.remoteHolder
          ? await this.land(entry, {
              ...confirmed,
              revision: state.latest.revision,
            })
          : await this.readGeometry(entry);
    state.confirmed = { ...confirmed, geometry };
    state.confirmedZoom = entry.webContents.getZoomFactor();
  }

  reportPresentation(
    windowId: string,
    result: BrowserViewGuestViewportResult,
  ): void {
    const pending = this.pending.get(result.requestId);
    if (
      pending === undefined ||
      pending.entry.identity.lifecycleWindowId !== windowId ||
      pending.entry.identity.registrationId !== result.registrationId ||
      pending.revision !== result.revision
    )
      return;
    this.pending.delete(result.requestId);
    clearTimeout(pending.timer);
    if (result.applied && this.entries.isCurrent(pending.entry))
      pending.resolve();
    else
      pending.reject(
        new Error("The browser guest could not apply its viewport."),
      );
  }

  forget(entry: BrowserViewEntry): void {
    this.states.delete(entry);
    for (const [requestId, pending] of this.pending) {
      if (pending.entry !== entry) continue;
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.reject(
        new Error("The browser guest closed during viewport resize."),
      );
    }
  }

  private requireCurrent(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
  ): void {
    if (!this.entries.isCurrent(entry) || this.states.get(entry) !== state) {
      throw new Error("The browser tab is no longer available.");
    }
    if (state.latest !== input) {
      throw new Error("A newer viewport request superseded this resize.");
    }
  }

  private land(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    return withinViewportDeadline(
      (signal) => this.applyNativeGeometry(entry, input, signal),
      () =>
        new ViewportNotDrawnError(
          "The browser did not apply its viewport in time.",
        ),
    );
  }

  private async applyNativeGeometry(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    const zoom = entry.webContents.getZoomFactor();
    let width = Math.max(1, Math.round(input.geometry.width * zoom));
    let height = Math.max(1, Math.round(input.geometry.height * zoom));
    // The guest's intrinsic CSS size is the native viewport authority. Clear
    // stale agent/device metrics before changing that size, so Chromium never
    // paints an old emulated layout into a differently scaled new surface.
    // Only a curated agent command can set that override, and it holds a
    // debugger lease for the tab's life - so an unattached tab has no override
    // to clear, and must not attach a debugger to find that out. A debugger
    // not ready yet still forgets it, so its next enable does not put it back.
    const debug = entry.debugSession;
    if (debug !== null && (await debug.clearDeviceMetricsOverride())) {
      signal.throwIfAborted();
    }
    if (!this.entries.isCurrent(entry))
      throw new Error("The browser tab closed during resize.");
    // Chromium takes whole native pixels. Try the adjacent pixel if rounding
    // misses; below 100% some CSS widths have no exact native representation.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.present(entry, {
        revision: input.revision,
        intent: input.intent,
        zoom,
        width,
        height,
        remoteHolder: input.remoteHolder,
      });
      signal.throwIfAborted();
      const applied = input.remoteHolder
        ? await this.readRemoteGeometry(entry, input, zoom, signal)
        : await this.readGeometry(entry);
      signal.throwIfAborted();
      if (input.intent.mode === "fit" && !input.remoteHolder) return applied;
      const target = input.remoteHolder ? input.geometry : input.intent;
      if (
        "width" in target &&
        applied.width === target.width &&
        applied.height === target.height
      ) {
        return applied;
      }
      if ("width" in target) {
        width += Math.sign(target.width - applied.width);
        height += Math.sign(target.height - applied.height);
      }
    }
    throw new UnrepresentableViewportError(
      "This viewport cannot be represented exactly at the current page zoom. Change page zoom and try again.",
    );
  }

  private async readRemoteGeometry(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
    zoom: number,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    for (;;) {
      const geometry = await this.readGeometry(entry);
      signal.throwIfAborted();
      // Once the guest is within a native pixel of the request, the caller
      // can try its adjacent-pixel correction. A larger difference can be a
      // stale guest read while its renderer is still processing the resize.
      const tolerance = Math.ceil(1 / zoom);
      if (
        Math.abs(geometry.width - input.geometry.width) <= tolerance &&
        Math.abs(geometry.height - input.geometry.height) <= tolerance
      )
        return geometry;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      signal.throwIfAborted();
    }
  }

  private readGeometry(
    entry: BrowserViewEntry,
  ): Promise<BrowserViewportGeometry> {
    return withinViewportDeadline(
      async (signal) => {
        const value = await entry.webContents.executeJavaScript(
          "({width:innerWidth,height:innerHeight,dpr:Math.round(devicePixelRatio*1000000)/1000000})",
          false,
        );
        signal.throwIfAborted();
        const parsed = browserViewportGeometrySchema.safeParse(value);
        if (!parsed.success)
          throw new Error("The browser did not report a valid viewport.");
        return parsed.data;
      },
      () => new Error("The browser did not apply its viewport in time."),
    );
  }

  private present(
    entry: BrowserViewEntry,
    presentation: Omit<
      BrowserViewGuestViewportRequested,
      "requestId" | "registrationId"
    >,
  ): Promise<void> {
    const requestId = randomUUID();
    const { revision } = presentation;
    const windowId = entry.identity.lifecycleWindowId;
    // Local placement waits for a frame; a remote holder checks the guest's
    // own geometry after the renderer applies its intrinsic size instead.
    const drawing = presentation.remoteHolder
      ? null
      : this.holdWindowDrawing(windowId);
    const acknowledged = new Promise<void>((resolve, reject) => {
      // A window the hold cannot reach still stops drawing behind a lock, so
      // then the request is still sent (the guest lays it out once the screen
      // is unlocked) but not waited for. A window can also stop drawing with
      // no signal this process can read, such as a display asleep without a
      // lock; this deadline ends that wait.
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(
          new ViewportNotDrawnError(
            "The browser did not confirm its viewport in time.",
          ),
        );
      }, 4_000);
      this.pending.set(requestId, { entry, revision, resolve, reject, timer });
      const sent = this.send(
        windowId,
        RunnerHostEvent.browserViewGuestViewportRequested,
        {
          requestId,
          registrationId: entry.identity.registrationId,
          ...presentation,
        },
      );
      if (
        !sent ||
        (!presentation.remoteHolder &&
          this.isScreenLocked() &&
          !this.isWindowHeldDrawing(windowId))
      ) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        reject(
          sent
            ? new ViewportNotDrawnError(
                "The screen is locked, so the browser cannot show a new viewport until it is unlocked.",
              )
            : new Error(
                "The browser window is unavailable for viewport resize.",
              ),
        );
      }
    });
    return acknowledged.finally(() => drawing?.release());
  }
}

function withinViewportDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timedOut: () => Error,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = timedOut();
      controller.abort(error);
      reject(error);
    }, 4_000);
  });
  return Promise.race([work(controller.signal), timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

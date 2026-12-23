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
import { describeLogError, log } from "../../app/logger";
import type { BrowserViewZoomLockTarget } from "../browser-view-port";
import type {
  BrowserDebugLease,
  BrowserDebugSession,
} from "../debug/browser-debug-session";
import type { BrowserViewEntry, BrowserViewSend } from "./browser-view-entry";
import type { BrowserViewEntryRegistry } from "./browser-view-entry-registry";
import type { BrowserViewAnnotationHost } from "./browser-view-annotation-host";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import { applyEntryZoom } from "./browser-view-entry-factory";
import type { BrowserViewDebugSessions } from "./debug-session-for";

const DENSITY_EPSILON = 1e-6;
const DPR_READBACK_TOLERANCE = 1e-3;

export interface BrowserViewPhoneDensityOptions {
  readonly ensureDebugSession: (entry: BrowserViewEntry) => BrowserDebugSession;
  readonly displayScaleFactor: (windowId: string) => number;
}

interface ViewportEntry {
  latest: BrowserViewElectronViewport;
  confirmed: BrowserViewElectronViewport | null;
  unconfirmedAfterFailure: boolean;
  confirmedZoom: number | null;
  /**
   * The dpr `confirmed` was asked for. Its geometry holds the dpr that
   * landed, which is the monitor's own when that is the higher one.
   */
  requestedDpr: number | null;
  densityScale: number;
  densityDpr: number | null;
  densityLease: BrowserDebugLease | null;
  touchLease: BrowserDebugLease | null;
  guestZoomLimitsUnlocked: boolean;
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
  private phoneDensity: BrowserViewPhoneDensityOptions | null = null;
  private debugSessions: BrowserViewDebugSessions | null = null;
  private embedderZoomLockTarget:
    | ((windowId: string) => BrowserViewZoomLockTarget | null)
    | null = null;

  constructor(
    private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>,
    private readonly annotations: BrowserViewAnnotationHost,
    private readonly drawHolds: BrowserViewDrawHolds,
    private readonly send: BrowserViewSend,
    private readonly isScreenLocked: () => boolean,
    private readonly isWindowHeldDrawing: (windowId: string) => boolean,
    private readonly holdWindowDrawing: (windowId: string) => {
      release(): void;
    },
  ) {}

  configurePhoneDensity(options: BrowserViewPhoneDensityOptions): void {
    this.phoneDensity = options;
  }

  attachDebugSessions(debugSessions: BrowserViewDebugSessions): void {
    this.debugSessions = debugSessions;
  }

  configureEmbedderZoomLock(
    resolveTarget: (windowId: string) => BrowserViewZoomLockTarget | null,
  ): void {
    this.embedderZoomLockTarget = resolveTarget;
  }

  isTouchConfirmed(entry: BrowserViewEntry): boolean {
    const state = this.states.get(entry);
    return (
      state?.confirmed?.touch === true &&
      entry.debugSession?.isTouchApplied() === true
    );
  }

  private resolveDebugSession(
    entry: BrowserViewEntry,
    create: boolean,
  ): BrowserDebugSession | null {
    if (entry.debugSession !== null) return entry.debugSession;
    if (!create) return null;
    if (this.debugSessions !== null) return this.debugSessions.ensure(entry);
    if (this.phoneDensity !== null)
      return this.phoneDensity.ensureDebugSession(entry);
    return null;
  }

  private async relockEmbedderZoomLimits(
    entry: BrowserViewEntry,
  ): Promise<void> {
    try {
      const windowId =
        entry.surface?.windowId ?? entry.identity.lifecycleWindowId;
      const target = this.embedderZoomLockTarget?.(windowId) ?? null;
      if (target === null) return;
      await target.setVisualZoomLevelLimits(1, 1);
    } catch (error) {
      log.warn("[browser-view] failed to lock embedder visual zoom limits", {
        error: describeLogError(error),
      });
    }
  }

  private async syncGuestTouchZoomLimits(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    touchEnabled: boolean,
  ): Promise<void> {
    const densityActive = state.densityScale > 1 + DENSITY_EPSILON;
    if (touchEnabled) {
      if (densityActive) {
        // Under k > 1, mobile device-metrics emulation already enables 0.25..5
        // page scale in Chromium without unlocking the embedder window or
        // forcing SetInitialPageScaleOverride(1) on non-viewport pages.
        if (state.guestZoomLimitsUnlocked) {
          await this.relockEmbedderZoomLimits(entry);
        }
        return;
      }
      state.guestZoomLimitsUnlocked = true;
      if (!entry.webContents.isDestroyed()) {
        await entry.webContents
          .setVisualZoomLevelLimits(1, 5)
          .catch((error: unknown) => {
            log.warn(
              "[browser-view] failed to unlock guest visual zoom limits",
              { error: describeLogError(error) },
            );
          });
      }
      await this.relockEmbedderZoomLimits(entry);
      return;
    }
    if (!state.guestZoomLimitsUnlocked) return;
    state.guestZoomLimitsUnlocked = false;
    if (!entry.webContents.isDestroyed()) {
      await entry.webContents
        .setVisualZoomLevelLimits(1, 1)
        .catch((error: unknown) => {
          log.warn("[browser-view] failed to reset guest visual zoom limits", {
            error: describeLogError(error),
          });
        });
    }
    await this.relockEmbedderZoomLimits(entry);
  }

  private async applyTouchMode(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
    enabled: boolean,
    checkCurrent: boolean,
  ): Promise<boolean> {
    if (enabled) {
      const debug = this.resolveDebugSession(entry, true);
      if (debug === null) return false;
      state.touchLease ??= debug.acquireBare();
      await state.touchLease.ready();
      if (checkCurrent) this.requireCurrent(entry, state, input);
      await debug.setTouchEmulation(true);
      if (checkCurrent) this.requireCurrent(entry, state, input);
      await this.syncGuestTouchZoomLimits(entry, state, true);
      if (checkCurrent) this.requireCurrent(entry, state, input);
      return debug.isTouchApplied();
    }
    const debug = this.resolveDebugSession(entry, false);
    if (debug !== null) {
      await debug.resetTouchViewport();
      if (checkCurrent) this.requireCurrent(entry, state, input);
    }
    await this.syncGuestTouchZoomLimits(entry, state, false);
    state.touchLease?.release();
    state.touchLease = null;
    return false;
  }

  /** Effective guest surface scale: k while phone-density held, else user zoom. */
  effectiveSurfaceScale(entry: BrowserViewEntry): number {
    const state = this.states.get(entry);
    if (state !== undefined && state.densityScale > 1 + DENSITY_EPSILON) {
      return state.densityScale;
    }
    return entry.webContents.isDestroyed()
      ? 1
      : entry.webContents.getZoomFactor();
  }

  /** Effective backing DPR: target DPR while phone-density held, else monitor * user zoom. */
  effectiveDevicePixelRatio(
    entry: BrowserViewEntry,
    embedderScaleFactor: number,
  ): number {
    const state = this.states.get(entry);
    if (state !== undefined && state.densityDpr !== null) {
      return state.densityDpr;
    }
    const zoom = entry.webContents.isDestroyed()
      ? 1
      : entry.webContents.getZoomFactor();
    return embedderScaleFactor * zoom;
  }

  /** Re-lands phone-density tabs whose monitor scale factor changed. */
  refreshDisplayScale(): void {
    for (const [entry, state] of this.states) {
      const confirmed = state.confirmed;
      if (
        confirmed === null ||
        confirmed.phoneDensity !== true ||
        !confirmed.remoteHolder ||
        !this.entries.isCurrent(entry)
      ) {
        continue;
      }
      const nextScale = this.phoneDensityScaleFor(
        entry,
        this.asRequested(state) ?? confirmed,
      );
      if (Math.abs(nextScale - state.densityScale) <= DENSITY_EPSILON) {
        continue;
      }
      const expectedLatest = state.latest;
      const refreshWork = state.work.then(async () => {
        if (
          !this.entries.isCurrent(entry) ||
          this.states.get(entry) !== state ||
          state.latest !== expectedLatest ||
          state.confirmed === null ||
          state.confirmed.phoneDensity !== true ||
          !state.confirmed.remoteHolder
        ) {
          return;
        }
        const requested = this.asRequested(state) ?? state.confirmed;
        const currentScale = this.phoneDensityScaleFor(entry, requested);
        if (Math.abs(currentScale - state.densityScale) <= DENSITY_EPSILON) {
          return;
        }
        try {
          const geometry = await this.land(entry, state, {
            ...requested,
            revision: state.latest.revision,
          });
          if (state.confirmed.touch === true) {
            await this.syncGuestTouchZoomLimits(entry, state, true);
          }
          this.releaseUnusedDensityLease(state);
          state.confirmed = { ...state.confirmed, geometry };
        } catch (error) {
          // `land` moved the density before it failed, and there is no earlier
          // scale to go back to on this display. Left as after a failed
          // rollback: no density, and the next request lands in full.
          log.warn("[browser-view] phone density refresh failed", {
            error: describeLogError(error),
          });
          await this.teardownDensityState(entry, state);
          state.confirmed = null;
          state.unconfirmedAfterFailure = true;
        }
      });
      state.work = refreshWork.then(
        () => undefined,
        () => undefined,
      );
    }
  }

  apply(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    const state = this.states.get(entry) ?? {
      latest: input,
      confirmed: null,
      unconfirmedAfterFailure: false,
      confirmedZoom: null,
      requestedDpr: null,
      densityScale: 1,
      densityDpr: null,
      densityLease: null,
      touchLease: null,
      guestZoomLimitsUnlocked: false,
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
      if (
        isLocalFitResize(state.confirmed, state.unconfirmedAfterFailure, input)
      ) {
        await this.annotations.awaitInFlightCapture(entry);
      } else {
        await this.annotations.preserveBeforeViewportChange(entry);
      }
      this.requireCurrent(entry, state, input);
      const before = this.asRequested(state) ?? {
        ...input,
        intent: { mode: "fit" as const },
        geometry: await this.readCurrentGeometry(entry, state),
        touch: false,
        remoteHolder: false,
        phoneDensity: false,
      };
      try {
        const geometry = await this.land(entry, state, input);
        this.requireCurrent(entry, state, input);
        let appliedTouch = false;
        if (
          input.touch === true ||
          state.confirmed?.touch === true ||
          state.touchLease !== null
        ) {
          appliedTouch = await this.applyTouchMode(
            entry,
            state,
            input,
            input.touch === true,
            true,
          );
        }
        this.releaseUnusedDensityLease(state);
        this.requireCurrent(entry, state, input);
        state.confirmed = { ...input, geometry, touch: appliedTouch };
        state.requestedDpr = input.geometry.dpr;
        state.unconfirmedAfterFailure = false;
        state.confirmedZoom = entry.webContents.getZoomFactor();
        return geometry;
      } catch (error) {
        if (
          input.intent.mode === "fit" &&
          !input.remoteHolder &&
          error instanceof ViewportNotDrawnError
        ) {
          await this.teardownDensityState(entry, state);
          state.confirmed = null;
          state.unconfirmedAfterFailure = true;
          throw error;
        }
        if (this.entries.isCurrent(entry) && this.states.get(entry) === state) {
          try {
            await this.land(entry, state, {
              ...before,
              revision: input.revision,
            });
            if (input.touch || before.touch || state.touchLease !== null) {
              await this.applyTouchMode(
                entry,
                state,
                input,
                before.touch,
                false,
              );
            }
            this.releaseUnusedDensityLease(state);
          } catch (rollbackError) {
            await this.teardownDensityState(entry, state);
            state.confirmed = null;
            state.unconfirmedAfterFailure = true;
            if (rollbackError instanceof ViewportNotDrawnError) throw error;
            throw new Error(
              "The previous viewport could not be restored. Reset to Fit to recover.",
            );
          }
        } else {
          await this.teardownDensityState(entry, state);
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
      try {
        await this.refreshConfirmed(entry, state);
        return false;
      } catch (error) {
        if (
          !(error instanceof UnrepresentableViewportError) ||
          previousZoom === null ||
          state.confirmed?.phoneDensity === true
        ) {
          throw error;
        }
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
    const current = await this.readCurrentGeometry(entry, state);
    const densityActive = state.densityScale > 1 + DENSITY_EPSILON;
    const needsResize =
      confirmed.intent.mode === "fixed"
        ? current.width !== confirmed.intent.width ||
          current.height !== confirmed.intent.height
        : confirmed.remoteHolder &&
          (!withinNativePixel(
            current,
            confirmed.geometry,
            densityActive
              ? state.densityScale
              : entry.webContents.getZoomFactor(),
          ) ||
            (densityActive &&
              state.densityDpr !== null &&
              Math.abs(current.dpr - state.densityDpr) >
                DPR_READBACK_TOLERANCE));
    const geometry = needsResize
      ? await this.land(entry, state, {
          ...(this.asRequested(state) ?? confirmed),
          revision: state.latest.revision,
        })
      : current;
    if (confirmed.touch === true) {
      await this.syncGuestTouchZoomLimits(entry, state, true);
    }
    this.releaseUnusedDensityLease(state);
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
    const state = this.states.get(entry);
    this.states.delete(entry);
    if (state !== undefined) {
      state.densityScale = 1;
      state.densityDpr = null;
      const lease = state.densityLease;
      state.densityLease = null;
      if (lease !== null) {
        void entry.debugSession
          ?.setViewportDensityOverride(null)
          .catch(() => undefined);
        lease.release();
      }
      if (state.guestZoomLimitsUnlocked) {
        state.guestZoomLimitsUnlocked = false;
        void this.relockEmbedderZoomLimits(entry);
      }
      state.touchLease?.release();
      state.touchLease = null;
    }
    for (const [requestId, pending] of this.pending) {
      if (pending.entry !== entry) continue;
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.reject(
        new Error("The browser guest closed during viewport resize."),
      );
    }
  }

  private releaseUnusedDensityLease(state: ViewportEntry): void {
    if (state.densityScale > 1 + DENSITY_EPSILON || state.densityLease === null)
      return;
    const lease = state.densityLease;
    state.densityLease = null;
    lease.release();
  }

  private async teardownDensityState(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<void> {
    const hadDensity =
      state.densityScale > 1 + DENSITY_EPSILON || state.densityLease !== null;
    state.densityScale = 1;
    state.densityDpr = null;
    if (hadDensity && entry.debugSession !== null) {
      await entry.debugSession
        .setViewportDensityOverride(null)
        .catch(() => undefined);
    }
    const lease = state.densityLease;
    state.densityLease = null;
    lease?.release();
  }

  /** `confirmed` with the dpr it was asked for, not the one that landed. */
  private asRequested(
    state: ViewportEntry,
  ): BrowserViewElectronViewport | null {
    const confirmed = state.confirmed;
    if (confirmed === null || state.requestedDpr === null) return confirmed;
    return {
      ...confirmed,
      geometry: { ...confirmed.geometry, dpr: state.requestedDpr },
    };
  }

  private readDisplayScale(entry: BrowserViewEntry): number {
    if (this.phoneDensity === null) return 1;
    const raw = this.phoneDensity.displayScaleFactor(
      entry.surface?.windowId ?? entry.identity.lifecycleWindowId,
    );
    return Number.isFinite(raw) && raw > 0 ? Math.max(1, raw) : 1;
  }

  private phoneDensityScaleFor(
    entry: BrowserViewEntry,
    input: BrowserViewElectronViewport,
  ): number {
    if (
      input.phoneDensity !== true ||
      !input.remoteHolder ||
      input.intent.mode !== "fit" ||
      this.phoneDensity === null
    ) {
      return 1;
    }
    const embedderDpr = this.readDisplayScale(entry);
    const k = input.geometry.dpr / embedderDpr;
    return Number.isFinite(k) && k > 1 + DENSITY_EPSILON ? k : 1;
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
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
  ): Promise<BrowserViewportGeometry> {
    return withinViewportDeadline(
      (signal) => this.applyNativeGeometry(entry, state, input, signal),
      () =>
        new ViewportNotDrawnError(
          "The browser did not apply its viewport in time.",
        ),
    );
  }

  private async applyNativeGeometry(
    entry: BrowserViewEntry,
    state: ViewportEntry,
    input: BrowserViewElectronViewport,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    const zoom = entry.webContents.getZoomFactor();
    const target =
      input.intent.mode === "fixed" ? input.intent : input.geometry;
    const densityScale = this.phoneDensityScaleFor(entry, input);
    if (densityScale > 1 + DENSITY_EPSILON && this.phoneDensity !== null) {
      const embedderDpr = this.readDisplayScale(entry);
      const targetDpr = embedderDpr * densityScale;
      const debug = this.phoneDensity.ensureDebugSession(entry);
      if (state.densityLease === null) {
        state.densityLease = debug.acquireBare();
      }
      await state.densityLease.ready();
      signal.throwIfAborted();
      if (!this.entries.isCurrent(entry))
        throw new Error("The browser tab closed during resize.");
      state.densityScale = densityScale;
      state.densityDpr = targetDpr;
      await debug.setViewportDensityOverride({
        width: target.width,
        height: target.height,
        deviceScaleFactor: targetDpr,
        scale: densityScale,
      });
      signal.throwIfAborted();
      if (!this.entries.isCurrent(entry))
        throw new Error("The browser tab closed during resize.");
      // Held drawn like the plain path below: a phone can open a tab that the
      // desktop does not show.
      const guestDrawing = this.drawHolds.hold(entry);
      try {
        await this.present(
          entry,
          {
            revision: input.revision,
            intent: input.intent,
            zoom,
            width: Math.max(1, Math.round(target.width * densityScale)),
            height: Math.max(1, Math.round(target.height * densityScale)),
            remoteHolder: input.remoteHolder,
            densityScale,
          },
          signal,
        );
        signal.throwIfAborted();
        return await this.readLaidOutDensityGeometry(
          entry,
          target,
          densityScale,
          targetDpr,
          signal,
        );
      } finally {
        guestDrawing.release();
      }
    }

    const hadDensity =
      state.densityScale > 1 + DENSITY_EPSILON || state.densityLease !== null;
    state.densityScale = 1;
    state.densityDpr = null;
    const debug = entry.debugSession;
    if (!hadDensity && debug !== null) {
      if (await debug.clearDeviceMetricsOverride()) signal.throwIfAborted();
    }
    if (!this.entries.isCurrent(entry))
      throw new Error("The browser tab closed during resize.");
    // The override pins the page's layout at the phone's width, so it goes
    // only once the box has shrunk: cleared first, the page would be laid out
    // across the enlarged box until the window next drew.
    let densityToClear = hadDensity ? debug : null;

    let width = Math.max(1, Math.round(target.width * zoom));
    let height = Math.max(1, Math.round(target.height * zoom));
    const windowId = entry.identity.lifecycleWindowId;
    // Local placement waits for a frame; a remote holder checks the guest's
    // own geometry after the renderer applies its intrinsic size instead.
    // An unshown guest is parked off-viewport where Chromium suppresses layout
    // synchronization to the guest process, so hold the guest drawn across
    // presentation and readback just as pixel reads do.
    const windowDrawing = input.remoteHolder
      ? null
      : this.holdWindowDrawing(windowId);
    const screenLockedWithoutHold =
      !input.remoteHolder &&
      this.isScreenLocked() &&
      !this.isWindowHeldDrawing(windowId);
    const guestDrawing = screenLockedWithoutHold
      ? null
      : this.drawHolds.hold(entry);
    try {
      // Chromium takes whole native pixels. Try the adjacent pixel if rounding
      // misses; below 100% some CSS widths have no exact native representation.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await this.present(
          entry,
          {
            revision: input.revision,
            intent: input.intent,
            zoom,
            width,
            height,
            remoteHolder: input.remoteHolder,
          },
          signal,
        );
        signal.throwIfAborted();
        if (densityToClear !== null) {
          const held = densityToClear;
          densityToClear = null;
          await held.setViewportDensityOverride(null);
          signal.throwIfAborted();
        }
        const applied = await this.readLaidOutGeometry(
          entry,
          target,
          zoom,
          signal,
        );
        signal.throwIfAborted();
        if (input.intent.mode === "fit") return applied;
        if (
          applied.width === input.intent.width &&
          applied.height === input.intent.height
        )
          return applied;
        width += Math.sign(input.intent.width - applied.width);
        height += Math.sign(input.intent.height - applied.height);
      }
      throw new UnrepresentableViewportError(
        "This viewport cannot be represented exactly at the current page zoom. Change page zoom and try again.",
      );
    } finally {
      guestDrawing?.release();
      windowDrawing?.release();
    }
  }

  private async readLaidOutGeometry(
    entry: BrowserViewEntry,
    target: Pick<BrowserViewportGeometry, "width" | "height">,
    zoom: number,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    for (;;) {
      const geometry = await this.readGeometry(entry);
      signal.throwIfAborted();
      if (withinNativePixel(geometry, target, zoom)) return geometry;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      signal.throwIfAborted();
    }
  }

  private async readLaidOutDensityGeometry(
    entry: BrowserViewEntry,
    target: Pick<BrowserViewportGeometry, "width" | "height">,
    densityScale: number,
    targetDpr: number,
    signal: AbortSignal,
  ): Promise<BrowserViewportGeometry> {
    for (;;) {
      const geometry = await this.readDensityGeometry(entry);
      signal.throwIfAborted();
      if (
        withinNativePixel(geometry, target, densityScale) &&
        Math.abs(geometry.dpr - targetDpr) <= DPR_READBACK_TOLERANCE
      ) {
        return geometry;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      signal.throwIfAborted();
    }
  }

  private readCurrentGeometry(
    entry: BrowserViewEntry,
    state: ViewportEntry,
  ): Promise<BrowserViewportGeometry> {
    return state.densityScale > 1 + DENSITY_EPSILON
      ? this.readDensityGeometry(entry)
      : this.readGeometry(entry);
  }

  private readGeometry(
    entry: BrowserViewEntry,
  ): Promise<BrowserViewportGeometry> {
    return this.evaluateGeometry(
      entry,
      "({width:innerWidth,height:innerHeight,dpr:Math.round(devicePixelRatio*1000000)/1000000})",
    );
  }

  /**
   * Under `mobile: true`, a page without `<meta name="viewport">` lays out at
   * ~980 CSS px while scaling its visual viewport down to fit the 390 px phone
   * surface, and pinch-zoom changes `visualViewport.width` inversely to
   * `visualViewport.scale`. `visualViewport.width * visualViewport.scale`
   * recovers the visual device geometry in both cases without conflating pinch.
   */
  private readDensityGeometry(
    entry: BrowserViewEntry,
  ): Promise<BrowserViewportGeometry> {
    return this.evaluateGeometry(
      entry,
      "({width:Math.round(typeof visualViewport==='object'&&visualViewport!==null?visualViewport.width*visualViewport.scale:innerWidth),height:Math.round(typeof visualViewport==='object'&&visualViewport!==null?visualViewport.height*visualViewport.scale:innerHeight),dpr:Math.round(devicePixelRatio*1000000)/1000000})",
    );
  }

  private evaluateGeometry(
    entry: BrowserViewEntry,
    expression: string,
  ): Promise<BrowserViewportGeometry> {
    return withinViewportDeadline(
      async (signal) => {
        const value = await entry.webContents.executeJavaScript(
          expression,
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
    signal: AbortSignal,
  ): Promise<void> {
    const requestId = randomUUID();
    const { revision } = presentation;
    const windowId = entry.identity.lifecycleWindowId;
    let onAbort: (() => void) | null = null;
    const acknowledged = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(
          new ViewportNotDrawnError(
            "The browser did not confirm its viewport in time.",
          ),
        );
      }, 4_000);
      onAbort = (): void => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new ViewportNotDrawnError(
                "The browser did not confirm its viewport in time.",
              ),
        );
      };
      if (signal.aborted) {
        clearTimeout(timer);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new ViewportNotDrawnError(
                "The browser did not confirm its viewport in time.",
              ),
        );
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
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
    return acknowledged.finally(() => {
      if (onAbort !== null) signal.removeEventListener("abort", onAbort);
    });
  }
}

function isLocalFitResize(
  confirmed: BrowserViewElectronViewport | null,
  unconfirmedAfterFailure: boolean,
  next: BrowserViewElectronViewport,
): boolean {
  if (next.intent.mode !== "fit" || next.remoteHolder) return false;
  if (unconfirmedAfterFailure) return false;
  if (confirmed === null) return !next.touch;
  return (
    confirmed.intent.mode === "fit" &&
    !confirmed.remoteHolder &&
    confirmed.touch === next.touch
  );
}

function withinNativePixel(
  geometry: BrowserViewportGeometry,
  target: Pick<BrowserViewportGeometry, "width" | "height">,
  zoom: number,
): boolean {
  const tolerance = Math.ceil(1 / zoom);
  return (
    Math.abs(geometry.width - target.width) <= tolerance &&
    Math.abs(geometry.height - target.height) <= tolerance
  );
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

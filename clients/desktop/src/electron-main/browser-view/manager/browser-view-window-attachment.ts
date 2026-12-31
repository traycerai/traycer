import type { Event, RenderProcessGoneDetails } from "electron";
import { log } from "../../app/logger";
import type {
  BrowserViewHostWebContents,
  BrowserViewWindow,
} from "../browser-view-port";
import type { BrowserViewAnnotationHost } from "./browser-view-annotation-host";
import type { BrowserViewEntry } from "./browser-view-entry";
import {
  browserViewSurfaceKey as entryKeyId,
  type BrowserViewEntryRegistry,
} from "./browser-view-entry-registry";

interface HostWindowResetListeners {
  readonly webContents: BrowserViewHostWebContents;
  readonly onNavigate: (
    event: Event,
    url: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ) => void;
  readonly onGone: (event: Event, details: RenderProcessGoneDetails) => void;
}

interface BrowserViewWindowAttachmentOptions {
  readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  readonly getWindow: (windowId: string) => BrowserViewWindow | null;
  readonly annotations: BrowserViewAnnotationHost;
  readonly notifyHostWindowRendererReset: (windowId: string) => void;
  readonly emitStatus: (entry: BrowserViewEntry) => void;
  /** A guest whose owning renderer vanished before accepting it is orphaned. */
  readonly closeEntry: (entry: BrowserViewEntry) => void;
}

/**
 * Owns which host window a guest is bound to, and the per-window listeners
 * that notice that window's own renderer reloading or crashing.
 */
export class BrowserViewWindowAttachment {
  private readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  private readonly getWindow: (windowId: string) => BrowserViewWindow | null;
  private readonly annotations: BrowserViewAnnotationHost;
  private readonly notifyHostWindowRendererReset: (windowId: string) => void;
  private readonly emitStatus: (entry: BrowserViewEntry) => void;
  private readonly closeEntry: (entry: BrowserViewEntry) => void;
  private readonly hostWindowResetListenersByWindowId = new Map<
    string,
    HostWindowResetListeners
  >();

  constructor(options: BrowserViewWindowAttachmentOptions) {
    this.entries = options.entries;
    this.getWindow = options.getWindow;
    this.annotations = options.annotations;
    this.notifyHostWindowRendererReset = options.notifyHostWindowRendererReset;
    this.emitStatus = options.emitStatus;
    this.closeEntry = options.closeEntry;
  }

  /**
   * Watch for host reloads and crashes. Main keeps desiredVisible on
   * surviving entries until the renderer updates them. Even a window without
   * tiles can own streams. Keep one listener set per window until close or
   * disposal.
   */
  ensureResetListener(windowId: string): void {
    if (this.hostWindowResetListenersByWindowId.has(windowId)) return;
    const window = this.getWindow(windowId);
    if (window === null) return;
    const webContents = window.webContents;
    if (webContents === null) return;
    const onNavigate = (
      _event: Event,
      _url: string,
      isInPlace: boolean,
      isMainFrame: boolean,
    ): void => {
      if (!isMainFrame || isInPlace) return;
      this.handleHostWindowRendererReset(windowId, "navigation", null);
    };
    const onGone = (_event: Event, details: RenderProcessGoneDetails): void => {
      this.handleHostWindowRendererReset(windowId, "crash", details.reason);
    };
    webContents.on("did-start-navigation", onNavigate);
    webContents.on("render-process-gone", onGone);
    this.hostWindowResetListenersByWindowId.set(windowId, {
      webContents,
      onNavigate,
      onGone,
    });
  }

  private detachResetListener(windowId: string): void {
    const listeners = this.hostWindowResetListenersByWindowId.get(windowId);
    if (listeners === undefined) return;
    listeners.webContents.off("did-start-navigation", listeners.onNavigate);
    listeners.webContents.off("render-process-gone", listeners.onGone);
    this.hostWindowResetListenersByWindowId.delete(windowId);
  }

  dispose(): void {
    for (const windowId of this.hostWindowResetListenersByWindowId.keys()) {
      this.detachResetListener(windowId);
    }
  }

  /**
   * Re-runs window binding for every guest after the set of host windows
   * changed. A capturing unbound tab does not need a compositor lease: the
   * renderer guest stays in the persistent DOM host.
   */
  reconcileBoundWindows(): void {
    for (const windowId of this.hostWindowResetListenersByWindowId.keys()) {
      const window = this.getWindow(windowId);
      if (window === null || window.isDestroyed()) {
        this.detachResetListener(windowId);
      }
    }
    for (const entry of Array.from(this.entries.guestValues())) {
      const surface = entry.surface;
      if (
        surface === null ||
        this.entries.getSurfaceByKey(entryKeyId(surface)) !== entry
      ) {
        this.markDetached(entry);
        continue;
      }
      const window = this.getWindow(surface.windowId);
      if (window === null || window.isDestroyed()) {
        this.markDetached(entry);
        continue;
      }
      this.ensureResetListener(surface.windowId);
    }
  }

  /**
   * Viewed requires both a surface and desiredVisible. Reconciliation visits
   * every entry, so report only the transition to hidden.
   */
  private markDetached(entry: BrowserViewEntry): void {
    const wasVisible = entry.desiredVisible;
    entry.desiredVisible = false;
    if (wasVisible) this.emitStatus(entry);
  }

  private handleHostWindowRendererReset(
    windowId: string,
    reason: "navigation" | "crash",
    detail: string | null,
  ): void {
    this.notifyHostWindowRendererReset(windowId);
    let affectedCount = 0;
    for (const entry of this.entries.guestValues()) {
      if (
        entry.identity.lifecycleWindowId !== windowId ||
        entry.identity.lifecycle.accepted
      ) {
        continue;
      }
      affectedCount += 1;
      this.closeEntry(entry);
    }
    for (const entry of this.entries.surfaceValues()) {
      if (entry.surface?.windowId !== windowId) continue;
      if (entry.rendererResetPending) continue;
      this.annotations.end(entry, reason === "crash" ? "crash" : "reload");
      entry.rendererResetPending = true;
      affectedCount += 1;
    }
    if (affectedCount === 0) return;
    log.info("[browser-view] host window renderer reset: hiding entries", {
      windowId,
      reason,
      detail,
      affectedCount,
    });
  }
}

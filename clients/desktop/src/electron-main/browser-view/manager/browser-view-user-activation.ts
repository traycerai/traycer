import type { Input } from "electron";
import type { BrowserCdpCommand } from "@traycer/protocol/host/browser/cdp-contracts";
import { isBareModifierKey } from "./browser-view-chords";
import type { BrowserViewEntry } from "./browser-view-entry";
import { BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS } from "./browser-view-popup-gesture";

/**
 * Attribute electronTabState.userActivated to a trusted local press, an
 * eligible local key-down or the tile's address and navigation controls. Only
 * mark the commit of the first main-frame cross-document navigation started
 * within the gesture window.
 *
 * Remote debugging disables attribution. Viewport changes and relayed CDP
 * commands that can drive the guest clear activation and suppress it while
 * in flight. Read-only commands leave activation intact.
 */
export class BrowserViewUserActivation {
  private readonly now: () => number;
  private readonly isRemoteDebuggingOn: () => boolean;
  private readonly tileGestures = new WeakMap<
    BrowserViewEntry,
    { at: number; held: boolean }
  >();
  private readonly activatedAt = new WeakMap<BrowserViewEntry, number>();
  /** The activation of an address that waits to load ({@link hold}). */
  private readonly heldActivations = new WeakSet<BrowserViewEntry>();
  private readonly activatedNavigations = new WeakSet<BrowserViewEntry>();
  private readonly inFlight = new WeakMap<
    BrowserViewEntry,
    { command: number; viewport: number }
  >();
  private reportingCommitOf: BrowserViewEntry | null = null;

  constructor(now: () => number, isRemoteDebuggingOn: () => boolean) {
    this.now = now;
    this.isRemoteDebuggingOn = isRemoteDebuggingOn;
  }

  // Opening a tile spends its own gesture. A click can resize the
  // opener before the link opens, even when it never navigates the opener.
  tileInput(entry: BrowserViewEntry, kind: "press" | "key"): void {
    if (
      this.isRemoteDebuggingOn() ||
      (this.inFlight.get(entry)?.command ?? 0) > 0
    )
      return;
    this.tileGestures.set(entry, { at: this.now(), held: kind === "press" });
  }

  endTilePress(entry: BrowserViewEntry, released: boolean): void {
    // A long press activates on release too, unless its down was already
    // spent or superseded by another input.
    const gesture = this.tileGestures.get(entry);
    if (!gesture?.held) return;
    if (released) {
      gesture.at = this.now();
      gesture.held = false;
    } else this.clearTileGesture(entry);
  }

  clearTileGesture(entry: BrowserViewEntry): void {
    this.tileGestures.delete(entry);
  }

  takeTileActivation(entry: BrowserViewEntry): boolean {
    const gesture = this.tileGestures.get(entry);
    this.clearTileGesture(entry);
    return (
      gesture !== undefined &&
      this.now() - gesture.at <= BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS
    );
  }

  /**
   * The person's own activation input on `entry`'s guest, just now. Counted
   * for nothing while a remote debugging port or pipe is on: a client of it
   * can navigate the guest without passing through the relay, so no input,
   * however sure its source, says who started the next navigation.
   */
  activated(entry: BrowserViewEntry): void {
    if (this.isRemoteDebuggingOn()) return;
    if (this.isDriven(entry)) return;
    this.activatedAt.set(entry, this.now());
  }

  /**
   * The person's address waits before it loads. Its activation is kept for
   * it, so a navigation of the page still shown neither takes nor bears it.
   */
  hold(entry: BrowserViewEntry): void {
    if (this.activatedAt.delete(entry)) this.heldActivations.add(entry);
    else this.heldActivations.delete(entry);
  }

  /** The held address loads now: its activation counts from here. */
  release(entry: BrowserViewEntry): void {
    if (this.heldActivations.delete(entry)) {
      this.activatedAt.set(entry, this.now());
    }
  }

  /**
   * A dialog answer, unattributed press or control outside the tile breaks
   * local attribution.
   */
  driven(entry: BrowserViewEntry): void {
    this.clearTileGesture(entry);
    this.clearActivation(entry);
  }

  async whileDriven<T>(
    entry: BrowserViewEntry,
    cause: "viewport" | "command",
    run: () => Promise<T>,
  ): Promise<T> {
    this.clearActivation(entry);
    if (cause === "command") this.clearTileGesture(entry);
    const active = this.inFlight.get(entry) ?? { command: 0, viewport: 0 };
    active[cause]++;
    this.inFlight.set(entry, active);
    try {
      return await run();
    } finally {
      active[cause]--;
      if (active.command === 0 && active.viewport === 0)
        this.inFlight.delete(entry);
      this.clearActivation(entry);
    }
  }

  /**
   * A main-frame, cross-document navigation started in `entry`'s guest. It
   * takes the activation: one input marks at most one navigation, so a
   * second start behind it (a redirect hop, a scheduled navigation) is not.
   */
  navigationStarted(entry: BrowserViewEntry): void {
    this.clearTileGesture(entry);
    const at = this.activatedAt.get(entry);
    this.activatedAt.delete(entry);
    if (
      !this.isDriven(entry) &&
      at !== undefined &&
      this.now() - at <= BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS
    ) {
      this.activatedNavigations.add(entry);
    } else {
      this.activatedNavigations.delete(entry);
    }
  }

  /**
   * Runs `report` as the report of `entry`'s main-frame commit: while it
   * runs, {@link isReportingActivatedCommit} says whether the committed
   * navigation was activated. Each started navigation is reported once.
   */
  reportCommit(entry: BrowserViewEntry, report: () => void): void {
    this.reportingCommitOf = this.activatedNavigations.delete(entry)
      ? entry
      : null;
    try {
      report();
    } finally {
      this.reportingCommitOf = null;
    }
  }

  isReportingActivatedCommit(entry: BrowserViewEntry): boolean {
    return this.reportingCommitOf === entry;
  }

  private clearActivation(entry: BrowserViewEntry): void {
    this.activatedAt.delete(entry);
    this.heldActivations.delete(entry);
  }

  private isDriven(entry: BrowserViewEntry): boolean {
    return this.inFlight.has(entry);
  }
}

/**
 * Whether a host-relayed command can act on the page. Only a command known
 * to read and nothing else leaves the person's activation in place; any
 * other, a new kind included, can drive the guest.
 */
export function cdpCommandDrivesGuest(command: BrowserCdpCommand): boolean {
  switch (command.kind) {
    case "cdpApplyTextEdit":
      return command.operation.kind !== "read";
    case "cdpTouchMenuAction":
      return (
        command.action === "cut" ||
        command.action === "paste" ||
        command.action === "selectAll" ||
        command.action === "clearSelection" ||
        command.action === "openLink"
      );
    case "cdpDropTouchSelectionHandle":
    case "cdpRefreshTouchSelection":
    case "cdpCaptureScreenshot":
    case "cdpGetFrameTree":
    case "cdpGetNavigationHistory":
    case "cdpDescribeNode":
    case "cdpResolveClosedRoot":
    case "cdpReleaseObject":
      return false;
    default:
      return true;
  }
}

export function isActivationKey(input: Input): boolean {
  return (
    input.type === "keyDown" &&
    input.key !== "Escape" &&
    !isBareModifierKey(input.key)
  );
}

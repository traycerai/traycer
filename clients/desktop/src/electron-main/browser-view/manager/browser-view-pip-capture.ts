import type { PipCaptureStartInput } from "@traycer-clients/shared/platform/browser-view";
import type { PipCaptureIpcPayload } from "../../../ipc-contracts/pip-capture-types";
import { BrowserPipCapture } from "../debug/browser-pip-capture";
import type { BrowserViewEntry } from "./browser-view-entry";
import type {
  BrowserViewDrawHold,
  BrowserViewDrawHolds,
} from "./browser-view-draw-holds";
import type { BrowserViewGuestRest } from "./browser-view-guest-rest";
import type {
  BrowserViewGuestThrottling,
  BrowserViewGuestThrottlingHold,
} from "./browser-view-guest-throttling";

const PIP_STOPPED = "PiP capture stopped before the frame was read.";

/**
 * At most one tab streams PiP frames at a time; starting a second stops the
 * first. Frames come from `webContents.capturePage()`, so this owns the poller
 * itself and never reaches the tab's CDP session - PiP needs no debugger and
 * takes no lease. It holds the guest drawn for as long as it streams: PiP is
 * how a person watches a tab no tile shows, and a parked guest draws nothing.
 */
export class BrowserViewPipCapture {
  private capturingEntry: BrowserViewEntry | null = null;
  private capture: BrowserPipCapture | null = null;
  private drawHold: BrowserViewDrawHold | null = null;
  private throttlingHold: {
    readonly entry: BrowserViewEntry;
    readonly hold: BrowserViewGuestThrottlingHold;
  } | null = null;

  constructor(
    private readonly drawHolds: BrowserViewDrawHolds,
    private readonly throttling: BrowserViewGuestThrottling,
    private readonly rest: BrowserViewGuestRest,
  ) {}

  isCapturing(entry: BrowserViewEntry): boolean {
    return this.capturingEntry === entry;
  }

  /** The tile is gone: its owner is told the stream died mid-flight. */
  forget(entry: BrowserViewEntry): void {
    if (this.capturingEntry !== entry) return;
    this.capturingEntry = null;
    this.capture?.stall();
    this.capture = null;
    this.releaseDrawHold(this.drawHold);
    this.throttlingHold = null;
  }

  start(
    entry: BrowserViewEntry,
    input: PipCaptureStartInput,
    onFrame: (payload: PipCaptureIpcPayload) => void,
  ): boolean {
    this.stop();
    this.throttlingHold = { entry, hold: this.throttling.hold(entry) };
    const drawHold = this.drawHolds.hold(entry);
    this.drawHold = drawHold;
    const guest = entry.webContents;
    const streaming = (): boolean => this.drawHold === drawHold;
    const capture = new BrowserPipCapture({
      // Each frame holds the guest drawn until its own read completes, so a
      // stop mid-read cannot park the guest under a pending capture, and a
      // frame still waiting for the guest to draw never reads after a stop.
      capturePage: () => {
        if (!streaming()) return Promise.reject(new Error(PIP_STOPPED));
        return this.drawHolds.withHold(entry, () =>
          streaming()
            ? guest.capturePage(undefined, { stayHidden: false })
            : Promise.reject(new Error(PIP_STOPPED)),
        );
      },
    });
    this.capturingEntry = entry;
    this.capture = capture;
    try {
      capture.start({
        maxWidth: input.maxWidth,
        maxHeight: input.maxHeight,
        quality: input.quality,
        onFrame,
      });
    } catch (err) {
      if (this.capturingEntry === entry) {
        this.capturingEntry = null;
        this.capture = null;
      }
      capture.stop();
      this.releaseDrawHold(drawHold);
      this.restoreEntry();
      throw err;
    }
    if (!capture.isCapturing() && this.capturingEntry === entry) {
      this.capturingEntry = null;
      this.capture = null;
      this.releaseDrawHold(drawHold);
      this.restoreEntry();
    }
    return capture.isCapturing();
  }

  stop(): void {
    this.capturingEntry = null;
    this.capture?.stop();
    this.capture = null;
    this.releaseDrawHold(this.drawHold);
    this.restoreEntry();
  }

  /**
   * Called once the draw hold is back. When PiP was the guest's last reader,
   * the guest is put back to sleep, as after any reader.
   */
  private restoreEntry(): void {
    const throttled = this.throttlingHold;
    this.throttlingHold = null;
    if (throttled?.hold.release() === true) {
      this.rest.afterHandBack(throttled.entry);
    }
  }

  private releaseDrawHold(drawHold: BrowserViewDrawHold | null): void {
    drawHold?.release();
    if (this.drawHold === drawHold) this.drawHold = null;
  }
}

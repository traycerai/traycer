import type {
  BrowserViewAgentFocusReport,
  BrowserViewAgentFocusSignal,
  BrowserSessionsStreamEventEnvelope,
  BrowserSessionsStreamKey,
  BrowserSessionsStreamSend,
  BrowserViewBridge,
  BrowserViewCapturePageResult,
  BrowserViewCertificateErrorChange,
  BrowserViewCertificateTrust,
  BrowserViewDownloadCancel,
  BrowserViewDownloadChange,
  BrowserViewFindChange,
  BrowserViewFindRequest,
  BrowserViewFindStop,
  BrowserViewOpenTileRequest,
  BrowserViewAttachSurface,
  BrowserViewDetachSurface,
  BrowserViewGuestDrawHoldApplied,
  BrowserViewGuestDrawHoldReleased,
  BrowserViewGuestFrameRehideRequested,
  BrowserViewGuestFrameRehideResult,
  BrowserViewGuestDrawHoldRequested,
  BrowserViewGuestHeldInputReport,
  BrowserViewGuestInputHeld,
  BrowserViewPagePromptAnswer,
  BrowserViewPagePromptChange,
  BrowserViewPasskeyPickerAnswer,
  BrowserViewPasskeyPickerChange,
  BrowserViewGuestMountRequested,
  BrowserViewGuestReleaseRequested,
  BrowserViewGuestViewportEvent,
  BrowserViewGuestViewportResult,
  BrowserViewReservedChord,
  BrowserViewSnapshotInvalidatedChange,
  BrowserViewTileCommandEvent,
  BrowserViewTileKey,
  LoginImportRequest,
  LoginImportResult,
  LoginImportScan,
  LoginImportSource,
} from "@traycer-clients/shared/platform/browser-view";

/**
 * Shared test double for `BrowserViewBridge`. It lives outside any one suite
 * because several need it now, and duplicating ~40 stubbed members is how two
 * copies drift into disagreeing about the same bridge. Not named `*.test.ts`,
 * so the runner does not collect it.
 */
export class FakeBrowserViewBridge implements BrowserViewBridge {
  private saveLoginsValue: boolean;
  /**
   * A FACTORY, not a promise: a rejected promise handed in at arrange time is
   * already rejected while the test renders and waits, which surfaces as an
   * unhandled rejection well before the code under test ever attaches a
   * handler. Built inside `setSaveLogins`, it is rejected only once someone is
   * there to catch it.
   */
  private nextSetSaveLoginsResult: (() => Promise<boolean>) | null = null;

  readonly reservedChordsCalls: BrowserViewReservedChord[][] = [];
  readonly openSessionsStreamCalls: BrowserSessionsStreamKey[] = [];
  readonly closeSessionsStreamCalls: BrowserSessionsStreamKey[] = [];
  readonly sendSessionsFrameCalls: BrowserSessionsStreamSend[] = [];
  readonly guestViewportResultCalls: BrowserViewGuestViewportResult[] = [];
  readonly guestDrawHoldAppliedCalls: BrowserViewGuestDrawHoldApplied[] = [];
  readonly guestFrameRehideCalls: BrowserViewGuestFrameRehideResult[] = [];
  private readonly guestFrameRehideHandlers = new Set<
    (request: BrowserViewGuestFrameRehideRequested) => void
  >();
  readonly pagePromptAnswers: BrowserViewPagePromptAnswer[] = [];
  readonly passkeyPickerAnswers: BrowserViewPasskeyPickerAnswer[] = [];
  private readonly passkeyPickerHandlers = new Set<
    (change: BrowserViewPasskeyPickerChange) => void
  >();
  private readonly pagePromptHandlers = new Set<
    (change: BrowserViewPagePromptChange) => void
  >();
  readonly guestHeldInputReports: BrowserViewGuestHeldInputReport[] = [];
  private readonly guestInputHeldHandlers = new Set<
    (change: BrowserViewGuestInputHeld) => void
  >();
  private readonly guestDrawHoldRequestedHandlers = new Set<
    (request: BrowserViewGuestDrawHoldRequested) => void
  >();
  private readonly guestDrawHoldReleasedHandlers = new Set<
    (request: BrowserViewGuestDrawHoldReleased) => void
  >();
  readonly agentFocusReports: BrowserViewAgentFocusReport[] = [];
  private readonly agentFocusSignalHandlers = new Set<
    (signal: BrowserViewAgentFocusSignal) => void
  >();
  private readonly sessionsStreamEventHandlers = new Set<
    (envelope: BrowserSessionsStreamEventEnvelope) => void
  >();
  private readonly guestMountHandlers = new Set<
    (request: BrowserViewGuestMountRequested) => void
  >();
  private readonly guestReleaseHandlers = new Set<
    (request: BrowserViewGuestReleaseRequested) => void
  >();
  private readonly guestViewportHandlers = new Set<
    (request: BrowserViewGuestViewportEvent) => void
  >();
  private readonly snapshotInvalidationHandlers = new Set<
    (change: BrowserViewSnapshotInvalidatedChange) => void
  >();

  constructor(input: { readonly saveLogins?: boolean } | undefined) {
    this.saveLoginsValue = input?.saveLogins ?? true;
  }

  setReservedChords(
    chords: readonly BrowserViewReservedChord[],
  ): Promise<void> {
    this.reservedChordsCalls.push([...chords]);
    return Promise.resolve();
  }

  findInPage(_input: BrowserViewFindRequest): Promise<void> {
    return Promise.resolve();
  }

  stopFindInPage(_input: BrowserViewFindStop): Promise<void> {
    return Promise.resolve();
  }

  cancelDownload(_input: BrowserViewDownloadCancel): Promise<void> {
    return Promise.resolve();
  }

  trustCertificate(_input: BrowserViewCertificateTrust): Promise<void> {
    return Promise.resolve();
  }

  capturePage(
    input: BrowserViewTileKey,
  ): Promise<BrowserViewCapturePageResult> {
    return Promise.resolve({
      ...input,
      mediaType: "image/png",
      base64: "",
      byteLength: 0,
      sha256: "",
      capturedAt: 0,
    });
  }

  startAnnotation(): Promise<{ readonly ok: true }> {
    return Promise.resolve({ ok: true });
  }

  cancelAnnotation(): Promise<void> {
    return Promise.resolve();
  }

  setAnnotationTargetChatLabel(): Promise<void> {
    return Promise.resolve();
  }

  reportAnnotationAttachResult(): Promise<void> {
    return Promise.resolve();
  }

  getSaveLogins(): Promise<boolean> {
    return Promise.resolve(this.saveLoginsValue);
  }

  setSaveLogins(enabled: boolean): Promise<boolean> {
    const forced = this.nextSetSaveLoginsResult;
    if (forced !== null) {
      this.nextSetSaveLoginsResult = null;
      // A forced RESOLUTION is a settled write like any other, so the fake's
      // own state has to follow it - otherwise a later `getSaveLogins()`
      // answers with a value this bridge never settled on, and a remount or
      // refetch reads a state that never existed. A rejection settles nothing
      // and is left alone.
      return forced().then((settled) => {
        this.saveLoginsValue = settled;
        return settled;
      });
    }
    this.saveLoginsValue = enabled;
    return Promise.resolve(enabled);
  }

  /** Forces the NEXT `setSaveLogins` call to settle with what this returns
   * instead - a rejection, or a resolution that disagrees with what was
   * requested. Called at that moment, not now. */
  setNextSetSaveLoginsResult(result: () => Promise<boolean>): void {
    this.nextSetSaveLoginsResult = result;
  }

  registerDirectLoginRemoval(
    _userId: string,
    _hostId: string,
    _send: () => boolean,
  ) {
    return { dispose: () => undefined };
  }

  forgetLogins(): Promise<boolean> {
    return Promise.resolve(true);
  }

  closeRealTabsOfTask(): Promise<void> {
    return Promise.resolve();
  }

  clearSite(): Promise<void> {
    return Promise.resolve();
  }

  openSessionsStream(input: BrowserSessionsStreamKey): Promise<void> {
    this.openSessionsStreamCalls.push(input);
    return Promise.resolve();
  }

  closeSessionsStream(key: BrowserSessionsStreamKey): Promise<void> {
    this.closeSessionsStreamCalls.push(key);
    return Promise.resolve();
  }

  sendSessionsFrame(input: BrowserSessionsStreamSend): Promise<void> {
    this.sendSessionsFrameCalls.push(input);
    return Promise.resolve();
  }

  onSessionsStreamEvent(
    handler: (envelope: BrowserSessionsStreamEventEnvelope) => void,
  ): { dispose: () => void } {
    this.sessionsStreamEventHandlers.add(handler);
    return {
      dispose: () => {
        this.sessionsStreamEventHandlers.delete(handler);
      },
    };
  }

  /** Drives every subscription the suite's coordinators hold. */
  emitSessionsStreamEvent(envelope: BrowserSessionsStreamEventEnvelope): void {
    for (const handler of [...this.sessionsStreamEventHandlers]) {
      handler(envelope);
    }
  }

  clearSavedLoginSite(): Promise<boolean> {
    return Promise.resolve(true);
  }

  listLoginImportSources(): Promise<readonly LoginImportSource[]> {
    return Promise.resolve([]);
  }

  pickLoginImportFile(): Promise<LoginImportSource | null> {
    return Promise.resolve(null);
  }

  scanLoginImportSource(sourceId: string): Promise<LoginImportScan> {
    return Promise.resolve({
      sourceId,
      scanId: `scan-${sourceId}`,
      sites: [],
      excluded: [],
      protectedCookieCount: 0,
      partitionedCookieCount: 0,
      unreadableCookieCount: 0,
      unlock: null,
      blocked: null,
    });
  }

  importLogins(_input: LoginImportRequest): Promise<LoginImportResult> {
    return Promise.resolve({
      status: "imported",
      importedSites: 0,
      importedCookies: 0,
      replacedSites: 0,
      skippedInvalid: 0,
      notifiedHosts: 0,
    });
  }

  onFindChange(_handler: (change: BrowserViewFindChange) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onDownloadChange(_handler: (change: BrowserViewDownloadChange) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onCertificateError(
    _handler: (change: BrowserViewCertificateErrorChange) => void,
  ): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onOpenTileRequest(_handler: (change: BrowserViewOpenTileRequest) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  /** Captured so a suite can fire a browser-scoped chord at a tile. */
  tileCommandHandlers: Array<(event: BrowserViewTileCommandEvent) => void> = [];

  onTileCommand(handler: (event: BrowserViewTileCommandEvent) => void): {
    dispose: () => void;
  } {
    this.tileCommandHandlers.push(handler);
    return {
      dispose: () => {
        this.tileCommandHandlers = this.tileCommandHandlers.filter(
          (entry) => entry !== handler,
        );
      },
    };
  }

  onTileFocused(_handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onTileInteracted(_handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onSnapshotInvalidated(
    handler: (change: BrowserViewSnapshotInvalidatedChange) => void,
  ): {
    dispose: () => void;
  } {
    this.snapshotInvalidationHandlers.add(handler);
    return {
      dispose: () => {
        this.snapshotInvalidationHandlers.delete(handler);
      },
    };
  }

  /** Drives whatever suite is holding the overlay coordinator's subscription. */
  emitSnapshotInvalidated(change: BrowserViewSnapshotInvalidatedChange): void {
    this.snapshotInvalidationHandlers.forEach((handler) => {
      handler(change);
    });
  }

  onOverlayTileRestored(_handler: (tile: BrowserViewTileKey) => void): {
    dispose: () => void;
  } {
    return { dispose: () => undefined };
  }

  onAnnotationEvent() {
    return { dispose: () => undefined };
  }

  onAnnotationAttached() {
    return { dispose: () => undefined };
  }

  /** Attaches and detaches in ONE list: their ORDER is what main enforces. */
  readonly surfaceCalls: string[] = [];

  attachSurface(input: BrowserViewAttachSurface): Promise<void> {
    this.surfaceCalls.push(`attach:${input.bindingId}`);
    return Promise.resolve();
  }

  detachSurface(input: BrowserViewDetachSurface): Promise<void> {
    this.surfaceCalls.push(`detach:${input.bindingId}`);
    return Promise.resolve();
  }

  controlElectronTab(): Promise<void> {
    return Promise.resolve();
  }

  startPipCapture(): Promise<void> {
    return Promise.resolve();
  }

  stopPipCapture(): Promise<void> {
    return Promise.resolve();
  }

  onPipCaptureFrame() {
    return { dispose: () => undefined };
  }

  onNativeTabStatusChange() {
    return { dispose: () => undefined };
  }

  onGuestMountRequested(
    handler: (request: BrowserViewGuestMountRequested) => void,
  ): { dispose: () => void } {
    this.guestMountHandlers.add(handler);
    return {
      dispose: () => {
        this.guestMountHandlers.delete(handler);
      },
    };
  }

  onGuestReleaseRequested(
    handler: (request: BrowserViewGuestReleaseRequested) => void,
  ): { dispose: () => void } {
    this.guestReleaseHandlers.add(handler);
    return {
      dispose: () => {
        this.guestReleaseHandlers.delete(handler);
      },
    };
  }

  onGuestViewportRequested(
    handler: (request: BrowserViewGuestViewportEvent) => void,
  ): { dispose: () => void } {
    this.guestViewportHandlers.add(handler);
    return {
      dispose: () => {
        this.guestViewportHandlers.delete(handler);
      },
    };
  }

  reportGuestViewportResult(
    input: BrowserViewGuestViewportResult,
  ): Promise<void> {
    this.guestViewportResultCalls.push(input);
    return Promise.resolve();
  }

  onGuestDrawHoldRequested(
    handler: (request: BrowserViewGuestDrawHoldRequested) => void,
  ): { dispose: () => void } {
    this.guestDrawHoldRequestedHandlers.add(handler);
    return {
      dispose: () => {
        this.guestDrawHoldRequestedHandlers.delete(handler);
      },
    };
  }

  onGuestDrawHoldReleased(
    handler: (request: BrowserViewGuestDrawHoldReleased) => void,
  ): { dispose: () => void } {
    this.guestDrawHoldReleasedHandlers.add(handler);
    return {
      dispose: () => {
        this.guestDrawHoldReleasedHandlers.delete(handler);
      },
    };
  }

  onGuestFrameRehideRequested(
    handler: (request: BrowserViewGuestFrameRehideRequested) => void,
  ): { dispose: () => void } {
    this.guestFrameRehideHandlers.add(handler);
    return {
      dispose: () => {
        this.guestFrameRehideHandlers.delete(handler);
      },
    };
  }

  reportGuestFrameRehide(
    input: BrowserViewGuestFrameRehideResult,
  ): Promise<void> {
    this.guestFrameRehideCalls.push(input);
    return Promise.resolve();
  }

  reportGuestDrawHoldApplied(
    input: BrowserViewGuestDrawHoldApplied,
  ): Promise<void> {
    this.guestDrawHoldAppliedCalls.push(input);
    return Promise.resolve();
  }

  onPagePromptChange(handler: (change: BrowserViewPagePromptChange) => void): {
    dispose: () => void;
  } {
    this.pagePromptHandlers.add(handler);
    return {
      dispose: () => {
        this.pagePromptHandlers.delete(handler);
      },
    };
  }

  answerPagePrompt(input: BrowserViewPagePromptAnswer): Promise<void> {
    this.pagePromptAnswers.push(input);
    return Promise.resolve();
  }

  emitPagePromptChange(change: BrowserViewPagePromptChange): void {
    for (const handler of this.pagePromptHandlers) handler(change);
  }

  onPasskeyPickerChange(
    handler: (change: BrowserViewPasskeyPickerChange) => void,
  ): { dispose: () => void } {
    this.passkeyPickerHandlers.add(handler);
    return {
      dispose: () => {
        this.passkeyPickerHandlers.delete(handler);
      },
    };
  }

  answerPasskeyPicker(input: BrowserViewPasskeyPickerAnswer): Promise<void> {
    this.passkeyPickerAnswers.push(input);
    return Promise.resolve();
  }

  emitPasskeyPickerChange(change: BrowserViewPasskeyPickerChange): void {
    for (const handler of this.passkeyPickerHandlers) handler(change);
  }

  onGuestInputHeld(handler: (change: BrowserViewGuestInputHeld) => void): {
    dispose: () => void;
  } {
    this.guestInputHeldHandlers.add(handler);
    return {
      dispose: () => {
        this.guestInputHeldHandlers.delete(handler);
      },
    };
  }

  reportGuestHeldInput(input: BrowserViewGuestHeldInputReport): Promise<void> {
    this.guestHeldInputReports.push(input);
    return Promise.resolve();
  }

  emitGuestInputHeld(change: BrowserViewGuestInputHeld): void {
    for (const handler of this.guestInputHeldHandlers) handler(change);
  }

  onAgentFocusSignal(handler: (signal: BrowserViewAgentFocusSignal) => void): {
    dispose: () => void;
  } {
    this.agentFocusSignalHandlers.add(handler);
    return {
      dispose: () => {
        this.agentFocusSignalHandlers.delete(handler);
      },
    };
  }

  reportAgentFocus(input: BrowserViewAgentFocusReport): Promise<void> {
    this.agentFocusReports.push(input);
    return Promise.resolve();
  }

  emitAgentFocusSignal(signal: BrowserViewAgentFocusSignal): void {
    for (const handler of this.agentFocusSignalHandlers) handler(signal);
  }

  emitGuestDrawHoldRequested(request: BrowserViewGuestDrawHoldRequested): void {
    for (const handler of this.guestDrawHoldRequestedHandlers) handler(request);
  }

  emitGuestFrameRehideRequested(
    request: BrowserViewGuestFrameRehideRequested,
  ): void {
    for (const handler of this.guestFrameRehideHandlers) handler(request);
  }

  emitGuestDrawHoldReleased(request: BrowserViewGuestDrawHoldReleased): void {
    for (const handler of this.guestDrawHoldReleasedHandlers) handler(request);
  }

  emitGuestMountRequested(request: BrowserViewGuestMountRequested): void {
    for (const handler of this.guestMountHandlers) handler(request);
  }

  emitGuestReleaseRequested(request: BrowserViewGuestReleaseRequested): void {
    for (const handler of this.guestReleaseHandlers) handler(request);
  }

  emitGuestViewportRequested(request: BrowserViewGuestViewportEvent): void {
    for (const handler of this.guestViewportHandlers) handler(request);
  }
}

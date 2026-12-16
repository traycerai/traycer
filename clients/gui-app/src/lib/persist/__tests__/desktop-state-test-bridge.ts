import { LegacyLandingPickMigration } from "../../../../../desktop/src/electron-main/windows/legacy-landing-picks";
import type { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";
import type { DesktopStateStore } from "../../../../../desktop/src/electron-main/windows/desktop-state-store";
import { drainQuitState } from "../../../../../desktop/src/electron-main/desktop-state/quit-state-drain";
import { landingStagingShown } from "../../../../../desktop/src/electron-main/windows/landing-staging-shown";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type {
  LegacyFamily,
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import { stashLegacyApplier } from "../../../../../desktop/src/electron-main/desktop-state/legacy-appliers";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import {
  DesktopStateAdmissions,
  type DesktopStateAdmissionSession,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import type {
  DesktopStateChange,
  DesktopStateRecord,
  DesktopStateRecordValue,
  DesktopStateSnapshot,
  DesktopStateSetItemRequest,
  DesktopStateSetPinsRequest,
  DesktopStateSetClearTimeRequest,
  DesktopStateMarkSeenRequest,
  DesktopStateRemoveItemRequest,
  JsonValue,
} from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  DesktopPreferenceBridge,
  PreferenceAdmission,
  PreferenceChange,
  PreferenceImportReport,
  PreferenceJson,
  PreferenceRecord,
  PreferenceRecordValue,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";

const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

class ManualClock implements DesktopStateClock {
  private time = 1_735_689_600_000;

  now(): number {
    return this.time;
  }

  schedule(): { cancel(): void } {
    return { cancel: () => undefined };
  }
}

export class DesktopStateTestAuthSession implements DesktopStateAdmissionSession {
  private snapshot: DesktopAuthSessionSnapshot = {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
  private readonly listeners = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();

  get(): DesktopAuthSessionSnapshot {
    return this.snapshot;
  }

  on(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void {
    void event;
    this.listeners.add(listener);
  }

  off(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void {
    void event;
    this.listeners.delete(listener);
  }

  set(snapshot: DesktopAuthSessionSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of [...this.listeners]) listener(snapshot);
  }
}

interface DesktopStateTestableAuthSession extends DesktopStateAdmissionSession {
  set(snapshot: DesktopAuthSessionSnapshot): void;
}

interface DeferredLoad {
  readonly requestId: string;
  readonly result: PreferenceAccountLoad;
  readonly resolve: (result: PreferenceAccountLoad) => void;
}

interface ConfirmedSaveAnswer {
  readonly requestId: string;
  readonly saved: boolean;
  readonly record: PreferenceRecord;
  readonly held?: true;
  readonly refusal?: string;
}

type PreferenceAccountLoad =
  | {
      readonly kind: "loaded";
      readonly requestId: string;
      readonly admissionId: number;
      readonly accountId: string;
      readonly revision: number;
      readonly records: Readonly<Record<string, PreferenceRecord>>;
      readonly retiredKeys: readonly string[];
      readonly retiredEmailKeys: readonly string[];
    }
  | {
      readonly kind: "stale";
      readonly requestId: string;
      readonly admission: PreferenceAdmission;
    };

export class DesktopStateTestMain {
  readonly directory: string;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly bridge: DesktopStateTestBridge;
  private readonly session: DesktopStateTestableAuthSession;
  private readonly clock: ManualClock;
  private readonly stopChanges: () => void;
  private stopLandingLineage: (() => void) | null = null;
  private landingWindows: PerWindowState | null = null;
  private readonly windows = new Set<DesktopStateTestBridge>();
  /** The windows main's registry holds; `closeWindow` takes one out. */
  private readonly openWindowIds = new Set<string>();
  private readonly retirementFanOut = new Set<(accountId: string) => void>();
  /** Every window file and picks copy this main opened: a replaced one can still write. */
  private readonly windowFiles = new Set<DesktopStateStore>();
  private readonly picksCopies = new Set<LegacyLandingPickMigration>();
  private readonly reopened: DesktopStateService[] = [];

  private constructor(args: {
    readonly directory: string;
    readonly service: DesktopStateService;
    readonly session: DesktopStateTestableAuthSession;
    readonly admissions: DesktopStateAdmissions;
    readonly clock: ManualClock;
  }) {
    this.directory = args.directory;
    this.service = args.service;
    this.session = args.session;
    this.admissions = args.admissions;
    this.clock = args.clock;
    this.stopChanges = this.service.onChange((change) => {
      if (change.kind === "cleared") {
        this.admissions.renew(change.revision);
        void this.landingWindows?.clearLandingDrafts(change.revision);
      }
      for (const window of this.windows) window.receive(change);
    });
    this.bridge = this.openWindow("window-1");
  }

  /** `file` is where `windows` is saved, or `null` when it is only in memory. */
  attachSavedLandingWindows(
    windows: PerWindowState,
    file: DesktopStateStore | null,
  ): void {
    this.landingWindows = windows;
    if (file !== null) this.windowFiles.add(file);
    // As desktop startup registers it, over the same window state.
    this.service.registerLegacyFamily("stash", stashLegacyApplier(windows));
    for (const window of this.windows) window.landingWindows = windows;
    void this.bridge.landingMigration?.dispose();
    this.stopLandingLineage?.();
    this.service.setLandingStagingPlacement(
      landingStagingShown(
        windows,
        (id) => this.openWindowIds.has(id),
        () => this.bridge.selection,
      ),
    );
    const stopMirroredDraftRetirements =
      this.service.trackMirroredDraftRetirements({
        retiredState: () => "live",
        retirementReady: () => true,
        onRetirementChange: () => () => undefined,
      });
    const stopLineage = windows.onDurableLandingLineage(() => {
      this.service.pruneRetiredLandingPicks((owner, accountId) =>
        !windows.requiresLandingAdmission() && accountId !== null
          ? windows.retiredLandingPickKeys(accountId)
          : windows.retiredLandingPickKeysForOwner(owner),
      );
    });
    const stopClaim = windows.onDurableLandingClaim((accountId, isEligible) => {
      const admitted = (): boolean =>
        [...this.openWindowIds].some((id) => isEligible(id));
      if (admitted())
        this.bridge.landingMigration?.accountBound(accountId, admitted);
    });
    this.stopLandingLineage = () => {
      stopMirroredDraftRetirements();
      stopLineage();
      stopClaim();
    };
    this.bridge.savedLandingWindows = windows;
    this.bridge.landingMigration = new LegacyLandingPickMigration(
      windows,
      this.service,
    );
    this.picksCopies.add(this.bridge.landingMigration);
  }

  onAccountRetired(handler: (accountId: string) => void): () => void {
    this.retirementFanOut.add(handler);
    return () => {
      this.retirementFanOut.delete(handler);
    };
  }

  deliverAccountRetired(accountId: string): void {
    for (const handler of this.retirementFanOut) handler(accountId);
  }

  static async create(): Promise<DesktopStateTestMain> {
    return DesktopStateTestMain.createWithSession(
      new DesktopStateTestAuthSession(),
    );
  }

  static async createWithSession(
    session: DesktopStateTestableAuthSession,
  ): Promise<DesktopStateTestMain> {
    return DesktopStateTestMain.createWithSessionAndFs(
      session,
      nodeDesktopStateFs,
    );
  }

  static async createWithSessionAndFs(
    session: DesktopStateTestableAuthSession,
    fs: DesktopStateFs,
  ): Promise<DesktopStateTestMain> {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-desktop-state-test-"),
    );
    return DesktopStateTestMain.createIn(directory, session, fs);
  }

  /** A main process over `directory` as an earlier one left it: the next launch. */
  static async createIn(
    directory: string,
    session: DesktopStateTestableAuthSession,
    fs: DesktopStateFs,
  ): Promise<DesktopStateTestMain> {
    const admissions = new DesktopStateAdmissions(session);
    const clock = new ManualClock();
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs,
      clock,
      logger: quietLogger,
    });
    await service.load();
    return new DesktopStateTestMain({
      directory,
      service,
      session,
      admissions,
      clock,
    });
  }

  openWindow(windowId: string): DesktopStateTestBridge {
    const bridge = new DesktopStateTestBridge(
      this.service,
      this.admissions,
      windowId,
      true,
    );
    bridge.landingWindows = this.landingWindows;
    bridge.openWindowIds = this.openWindowIds;
    this.windows.add(bridge);
    this.openWindowIds.add(windowId);
    return bridge;
  }

  setLandingSelection(snapshot: SelectionAuthoritySnapshot): void {
    for (const window of this.windows) window.selection = snapshot;
  }

  /** The window leaves main's registry; its saved landing snapshot stays. */
  closeWindow(windowId: string): void {
    this.openWindowIds.delete(windowId);
  }

  setSignedIn(accountId: string, email: string): void {
    this.session.set({
      status: "signed-in",
      token: "test-token",
      profile: { userId: accountId, userName: email, email },
      credentialVersion: 0,
    });
  }

  setUnverified(accountId: string, email: string): void {
    this.session.set({
      status: "unverified",
      token: null,
      profile: { userId: accountId, userName: email, email },
      credentialVersion: 0,
    });
  }

  setSigningIn(): void {
    this.session.set({
      status: "signing-in",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
  }

  setSignedOut(): void {
    this.session.set({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
  }

  async writeRecord(
    accountId: string,
    key: string,
    value: PreferenceRecordValue,
  ): Promise<void> {
    const request: DesktopStateSetItemRequest = {
      requestId: "seed-account-record",
      id: { key, accountId },
      value: preferenceToRecord(value),
    };
    await this.service.setItem(request);
    await this.service.flush();
  }

  async flush(): Promise<void> {
    await this.service.flush();
  }

  async reopen(): Promise<DesktopStateService> {
    const service = new DesktopStateService({
      directory: this.directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: this.clock,
      logger: quietLogger,
    });
    await service.load();
    this.reopened.push(service);
    return service;
  }

  /** Quits as the app does, and leaves its folder for the next launch. */
  async quit(): Promise<void> {
    const files = [...this.windowFiles];
    await drainQuitState({
      endPicksCopy: async () => {
        await Promise.all([...this.picksCopies].map((copy) => copy.dispose()));
      },
      windows: {
        flush: async () => {
          // Every file's write ends before the first failure is thrown.
          const saves = await Promise.allSettled(
            files.map((file) => file.flush()),
          );
          for (const save of saves)
            if (save.status === "rejected") throw save.reason;
        },
        isDrained: () => files.every((file) => file.isDrained()),
        changeCount: () =>
          files.reduce((total, file) => total + file.changeCount(), 0),
      },
      service: this.service,
    });
    this.stopLandingLineage?.();
    this.stopChanges();
    this.admissions.dispose();
  }

  /** Quits, then launches the next main process over the same folder. */
  async relaunch(): Promise<DesktopStateTestMain> {
    await this.quit();
    return DesktopStateTestMain.createIn(
      this.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
  }

  async close(): Promise<void> {
    await this.quit();
    for (const service of this.reopened) await service.flush();
    await rm(this.directory, { recursive: true, force: true });
  }
}

export class DesktopStateTestBridge implements DesktopPreferenceBridge {
  landingMigration: LegacyLandingPickMigration | null = null;
  savedLandingWindows: PerWindowState | null = null;
  holdNextLoad = false;
  holdNextAdmission = false;
  holdReplies = false;
  holdCleared = false;
  clearedEventRevision = 0;
  readonly confirmedSaves: ConfirmedSaveAnswer[] = [];
  readonly heldLoads: DeferredLoad[] = [];
  private readonly parkedReplies: Array<() => void> = [];
  private readonly parkedReplyWaiters: Array<() => void> = [];
  private readonly heldCleared: PreferenceChange[] = [];
  private readonly heldAdmissions: Array<{
    readonly admission: PreferenceAdmission;
    readonly resolve: (admission: PreferenceAdmission) => void;
  }> = [];
  private readonly admissionWaiters: Array<() => void> = [];
  private readonly service: DesktopStateService;
  private readonly admissions: DesktopStateAdmissions;
  readonly windowId: string;
  private readonly enforceAdmissions: boolean;
  /** Main's window state, which judges a staging release as the IPC layer does. */
  landingWindows: PerWindowState | null = null;
  /** The selection authority's snapshot as main reads it for that judgment. */
  selection: SelectionAuthoritySnapshot | null = null;
  openWindowIds: ReadonlySet<string> = new Set();

  private readonly changeHandlers = new Set<
    (change: PreferenceChange) => void
  >();
  private readonly loadWaiters = new Map<string, Array<() => void>>();
  private readonly loadCountWaiters: Array<() => void> = [];

  constructor(
    service: DesktopStateService,
    admissions: DesktopStateAdmissions,
    windowId: string,
    enforceAdmissions: boolean,
  ) {
    this.service = service;
    this.admissions = admissions;
    this.windowId = windowId;
    this.enforceAdmissions = enforceAdmissions;
  }

  /**
   * Main's accepted clear as the window reads it once, when its preferences
   * open: in these tests, where each window is a fresh module graph, that is
   * when its document begins.
   */
  get noticeFrom(): number {
    return this.currentClearRevision();
  }

  currentClearRevision(): number {
    return this.service.publishedClearRevision();
  }

  /** As the IPC layer answers it: a stash batch names only its own window. */
  importLegacy(request: LegacyImportRequest): Promise<LegacyImportAnswer> {
    if (
      request.family === "stash" &&
      request.scan.kind === "complete" &&
      request.scan.batch.windowId !== this.windowId
    ) {
      return Promise.reject(new Error("a stash import names another window"));
    }
    return this.service.importLegacy(request);
  }

  open(request: {
    readonly requestId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceSnapshot> {
    return this.deliver(
      this.service
        .open(request)
        .then((snapshot) => toPreferenceSnapshot(snapshot)),
    );
  }

  setItem: DesktopPreferenceBridge["setItem"] = (request) => {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    return this.deliver(
      this.service
        .admitting(
          () => undefined,
          () => false,
        )
        .setItem({
          requestId: request.requestId,
          id: request.id,
          ...(request.value === undefined
            ? {}
            : { value: preferenceToRecord(request.value) }),
          ...(request.edit === undefined ? {} : { edit: request.edit }),
          ...(request.clearRevision === undefined
            ? {}
            : { clearRevision: request.clearRevision }),
        })
        .then((result) => ({
          requestId: result.requestId,
          record: toPreferenceRecord(result.record),
          outcome: result.outcome,
          ...(result.refusal === undefined ? {} : { refusal: result.refusal }),
        })),
    );
  };

  async awaitDurable(request: { readonly requestId: string }) {
    const answer = await this.service.awaitDurable(request);
    return answer.outcome === "durable"
      ? { outcome: answer.outcome, record: toPreferenceRecord(answer.record) }
      : { outcome: answer.outcome };
  }

  removeItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly admissionId: number | null;
    readonly clearRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    const serviceRequest: DesktopStateRemoveItemRequest = {
      requestId: request.requestId,
      id: request.id,
      clearRevision: request.clearRevision,
    };
    return this.deliver(
      this.service.removeItem(serviceRequest).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
        removeLocalStorage: true,
      })),
    );
  }

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = (request) => {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    return this.service
      .saveConfirmed({
        requestId: request.requestId,
        id: request.id,
        operation: request.operation,
        version: request.version,
        clearRevision: request.clearRevision,
      })
      .then((result) => {
        const answer: ConfirmedSaveAnswer = {
          requestId: result.requestId,
          record: toPreferenceRecord(result.record),
          saved: result.saved,
          ...(result.held === undefined ? {} : { held: result.held }),
          ...(result.refusal === undefined ? {} : { refusal: result.refusal }),
        };
        this.confirmedSaves.push(answer);
        return this.deliver(Promise.resolve(answer));
      });
  };

  setClearTime(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly admissionId: number | null;
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
    readonly clearRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    const serviceRequest: DesktopStateSetClearTimeRequest = {
      requestId: request.requestId,
      id: request.id,
      version: request.version,
      scopeKey: request.scopeKey,
      clearedAt: request.clearedAt,
      clearRevision: request.clearRevision,
    };
    return this.deliver(
      this.service.setClearTime(serviceRequest).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      })),
    );
  }

  markSeen(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly admissionId: number | null;
    readonly version: number;
    readonly markKey: string;
    readonly seenAt: number;
    readonly clearRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    const serviceRequest: DesktopStateMarkSeenRequest = {
      requestId: request.requestId,
      id: request.id,
      version: request.version,
      markKey: request.markKey,
      seenAt: request.seenAt,
      clearRevision: request.clearRevision,
    };
    return this.deliver(
      this.service.markSeen(serviceRequest).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      })),
    );
  }

  setPins(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly admissionId: number | null;
    readonly version: number;
    readonly changes: readonly {
      readonly surfaceKey: string;
      readonly hostId: string | null;
    }[];
    readonly clearRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    const serviceRequest: DesktopStateSetPinsRequest = {
      requestId: request.requestId,
      id: request.id,
      version: request.version,
      changes: request.changes,
      clearRevision: request.clearRevision,
    };
    return this.deliver(
      this.service.setPins(serviceRequest).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      })),
    );
  }

  admission(): Promise<PreferenceAdmission> {
    const admission = this.admissions.current();
    if (!this.holdNextAdmission) return Promise.resolve(admission);
    this.holdNextAdmission = false;
    return new Promise((resolve) => {
      this.heldAdmissions.push({ admission, resolve });
      for (const waiter of this.admissionWaiters.splice(0)) waiter();
    });
  }

  waitForHeldAdmission(): Promise<void> {
    if (this.heldAdmissions.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.admissionWaiters.push(resolve));
  }

  releaseAdmission(): void {
    const held = this.heldAdmissions.shift();
    if (held === undefined) throw new Error("no held admission reply");
    held.resolve(held.admission);
  }

  async loadAccount(request: {
    readonly appliedClearRevision?: number;
    readonly requestId: string;
    readonly admissionId: number;
    readonly accountId: string;
    readonly importReport: PreferenceImportReport;
    readonly emailImport: {
      readonly email: string;
      readonly values: Readonly<Record<string, string>>;
    } | null;
  }): Promise<PreferenceAccountLoad> {
    const result = await this.service.loadAccount({
      ...request,
      ...(this.savedLandingWindows === null
        ? {}
        : {
            landingDraftKeysToPrune: () =>
              this.savedLandingWindows?.retiredLandingPickKeys(
                request.accountId,
              ) ?? new Set<string>(),
          }),
      admit: () =>
        this.enforceAdmissions
          ? this.admissions.bind(
              this.windowId,
              request.admissionId,
              request.accountId,
              request.appliedClearRevision ?? 0,
            )
          : true,
      stillAdmitted: () =>
        !this.enforceAdmissions ||
        this.admissions.isCurrent(request.admissionId, request.accountId),
    });
    if (result !== null) {
      this.landingMigration?.accountBound(request.accountId, () =>
        this.admissions.canWrite(
          this.windowId,
          request.accountId,
          request.admissionId,
        ),
      );
    }
    const answer: PreferenceAccountLoad =
      result === null
        ? {
            kind: "stale",
            requestId: request.requestId,
            admission: this.admissions.current(),
          }
        : {
            kind: "loaded",
            requestId: request.requestId,
            admissionId: request.admissionId,
            accountId: request.accountId,
            revision: result.revision,
            records: Object.fromEntries(
              Object.entries(result.records).map(([key, record]) => [
                key,
                toPreferenceRecord(record),
              ]),
            ),
            retiredKeys: result.retiredKeys,
            retiredEmailKeys: result.retiredEmailKeys,
            ...(result.held === undefined ? {} : { held: result.held }),
          };
    let pending = Promise.resolve(answer);
    if (this.holdNextLoad) {
      this.holdNextLoad = false;
      pending = new Promise((resolve) => {
        this.heldLoads.push({
          requestId: request.requestId,
          result: answer,
          resolve,
        });
        for (const waiter of this.loadWaiters.get(request.requestId) ?? [])
          waiter();
        for (const waiter of this.loadCountWaiters.splice(0)) waiter();
        this.loadWaiters.delete(request.requestId);
      });
    }
    return this.deliver(pending);
  }

  waitForHeldLoadCount(count: number): Promise<void> {
    if (this.heldLoads.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (this.heldLoads.length >= count) resolve();
        else this.loadCountWaiters.push(check);
      };
      this.loadCountWaiters.push(check);
    });
  }

  waitForHeldLoad(requestId: string): Promise<void> {
    if (this.heldLoads.some((load) => load.requestId === requestId)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const waiters = this.loadWaiters.get(requestId) ?? [];
      waiters.push(resolve);
      this.loadWaiters.set(requestId, waiters);
    });
  }

  releaseLoad(requestId: string): void {
    const index = this.heldLoads.findIndex(
      (load) => load.requestId === requestId,
    );
    if (index < 0) throw new Error("no held load reply");
    const held = this.heldLoads.at(index);
    if (held === undefined) throw new Error("no held load reply");
    this.heldLoads.splice(index, 1);
    held.resolve(held.result);
  }

  clear(request: { readonly requestId: string }): Promise<{
    readonly requestId: string;
    readonly revision: number;
    readonly admission: PreferenceAdmission;
  }> {
    return this.deliver(
      this.service.clear(request).then((result) => ({
        requestId: result.requestId,
        revision: result.revision,
        admission: this.admissions.current(),
      })),
    );
  }

  onChange(handler: (change: PreferenceChange) => void): { dispose(): void } {
    this.changeHandlers.add(handler);
    return { dispose: () => this.changeHandlers.delete(handler) };
  }

  onAdmission(handler: (admission: PreferenceAdmission) => void): {
    dispose(): void;
  } {
    const stop = this.admissions.onAdmission(handler);
    return { dispose: stop };
  }

  close(): void {
    this.changeHandlers.clear();
  }

  receive(change: DesktopStateChange): void {
    const converted = toPreferenceChange(change);
    if (converted.kind === "cleared") {
      this.clearedEventRevision = converted.revision;
      if (this.holdCleared) {
        this.heldCleared.push(converted);
        return;
      }
    }
    this.emit(converted);
  }

  replyParked(): Promise<void> {
    return new Promise((resolve) => this.parkedReplyWaiters.push(resolve));
  }

  releaseReplies(): void {
    for (const deliver of this.parkedReplies.splice(0)) deliver();
  }

  releaseCleared(): void {
    for (const change of this.heldCleared.splice(0)) this.emit(change);
  }

  private deliver<T>(pending: Promise<T>): Promise<T> {
    if (!this.holdReplies) return pending;
    return new Promise((resolve, reject) => {
      this.parkedReplies.push(() => {
        pending.then(resolve, reject);
      });
      for (const waiter of this.parkedReplyWaiters.splice(0)) waiter();
    });
  }

  private emit(change: PreferenceChange): void {
    for (const handler of this.changeHandlers) handler(change);
  }

  private canWrite(
    accountId: string | null,
    admissionId: number | null,
  ): boolean {
    if (accountId === null || !this.enforceAdmissions) return true;
    return (
      admissionId !== null &&
      this.admissions.canWrite(this.windowId, accountId, admissionId)
    );
  }
}

function toPreferenceChange(change: DesktopStateChange): PreferenceChange {
  if (change.kind === "ledger-ready") return change;
  if (change.kind === "retired") return { kind: "retired", keys: change.keys };
  if (change.kind === "cleared") {
    return {
      kind: "cleared",
      requestId: change.requestId,
      revision: change.revision,
    };
  }
  return {
    kind: "record",
    requestId: change.requestId,
    ...(change.applied === undefined ? {} : { applied: change.applied }),
    id: { key: change.id.key, accountId: change.id.accountId },
    record: toPreferenceRecord(change.record),
  };
}

function toPreferenceSnapshot(
  snapshot: DesktopStateSnapshot,
): PreferenceSnapshot {
  const records: { [key: string]: PreferenceRecord } = {};
  for (const [key, record] of Object.entries(snapshot.records)) {
    records[key] = toPreferenceRecord(record);
  }
  return {
    ...snapshot,
    requestId: snapshot.requestId,
    revision: snapshot.revision,
    records,
    localStorageKeys: snapshot.localStorageKeys,
    retiredKeys: snapshot.retiredKeys,
  };
}

function toPreferenceRecord(record: DesktopStateRecord): PreferenceRecord {
  return {
    value: record.value === null ? null : jsonToPreference(record.value),
    revision: record.revision,
    ...(record.draftProjection === true ? { draftProjection: true } : {}),
    ...(record.reconciling === true ? { reconciling: true } : {}),
  };
}

function jsonToPreference(value: JsonValue): PreferenceJson {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  )
    return value;
  if (Array.isArray(value)) return value.map(jsonToPreference);
  const record: { [key: string]: PreferenceJson } = {};
  for (const [key, item] of Object.entries(value))
    record[key] = jsonToPreference(item);
  return record;
}

function preferenceToRecord(
  value: PreferenceRecordValue,
): DesktopStateRecordValue {
  const record: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value))
    record[key] = preferenceToJson(item);
  return record;
}

function preferenceToJson(value: PreferenceJson): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  )
    return value;
  if (Array.isArray(value)) return value.map(preferenceToJson);
  const record: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value))
    record[key] = preferenceToJson(item);
  return record;
}

const ledgerMarksSchema = z.object({
  legacyMarks: z
    .record(z.string(), z.object({ generation: z.number() }))
    .optional(),
});

/** A family's legacy import mark as `directory`'s ledger holds it, if any. */
export async function readLegacyMark(
  directory: string,
  family: LegacyFamily,
): Promise<{ generation: number } | undefined> {
  const text = await readFile(join(directory, "import.json"), "utf8").catch(
    () => "{}",
  );
  return ledgerMarksSchema.parse(JSON.parse(text)).legacyMarks?.[family];
}

export async function seedAllAccountRoutes(
  main: DesktopStateTestMain,
  accountId: string,
  label: string,
): Promise<void> {
  for (const route of DESKTOP_STATE_ROUTES) {
    if (route.scope !== "account") continue;
    const value: PreferenceRecordValue =
      route.key === "traycer-gui-app:surface-host-selection"
        ? { version: 1, state: { selections: { surface: label } } }
        : { version: 1, state: {} };
    await main.writeRecord(accountId, route.key, value);
  }
}

export async function freshAccountRecords(
  main: DesktopStateTestMain,
  accountId: string,
) {
  const service = await main.reopen();
  return service.loadAccount({
    requestId: "fresh-service-account-load",
    accountId,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
}

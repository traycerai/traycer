import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateClock,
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
  JsonValue,
} from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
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

interface TestCredentialSession {
  retireCredential(accountId: string, credentialVersion: number): boolean;
  endRemovedToken(accountId: string, token: string): boolean;
  fencePendingToken(token: string): void;
  liveToken(): string | null;
  liveAccount(): string | null;
}

function namedSessionMember(
  session: object,
  name: "retireCredential" | "endRemovedToken",
): unknown {
  if (name === "retireCredential") {
    if (!("retireCredential" in session)) return undefined;
    return session.retireCredential;
  }
  if (!("endRemovedToken" in session)) return undefined;
  return session.endRemovedToken;
}

function callBoolean(
  session: object,
  name: "retireCredential" | "endRemovedToken",
  accountId: string,
  second: number | string,
): boolean {
  const value = namedSessionMember(session, name);
  if (typeof value !== "function") return false;
  return value.call(session, accountId, second) === true;
}

function liveSnapshot(session: object): {
  readonly token: string | null;
  readonly account: string | null;
} {
  if (!("get" in session)) return { token: null, account: null };
  const get: unknown = session.get;
  if (typeof get !== "function") return { token: null, account: null };
  const snapshot: unknown = get.call(session);
  if (typeof snapshot !== "object" || snapshot === null) {
    return { token: null, account: null };
  }
  const token =
    "token" in snapshot && typeof snapshot.token === "string"
      ? snapshot.token
      : null;
  const profile =
    "profile" in snapshot &&
    typeof snapshot.profile === "object" &&
    snapshot.profile !== null
      ? snapshot.profile
      : null;
  const account =
    profile !== null &&
    "userId" in profile &&
    typeof profile.userId === "string"
      ? profile.userId
      : null;
  return { token, account };
}

function credentialSessionOf(session: object): TestCredentialSession | null {
  if (!("retireCredential" in session)) return null;
  const value: unknown = session.retireCredential;
  if (typeof value !== "function") return null;
  return {
    retireCredential: (accountId: string, credentialVersion: number): boolean =>
      callBoolean(session, "retireCredential", accountId, credentialVersion),
    endRemovedToken: (accountId: string, token: string): boolean =>
      callBoolean(session, "endRemovedToken", accountId, token),
    fencePendingToken: (token: string): void => {
      if (!("fencePendingToken" in session)) return;
      const fence: unknown = session.fencePendingToken;
      if (typeof fence !== "function") return;
      fence.call(session, token);
    },
    liveToken: (): string | null => liveSnapshot(session).token,
    liveAccount: (): string | null => liveSnapshot(session).account,
  };
}

export class DesktopStateTestMain {
  readonly directory: string;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly bridge: DesktopStateTestBridge;
  private readonly session: DesktopStateTestableAuthSession;
  private readonly clock: ManualClock;
  private readonly stopChanges: () => void;
  private readonly windows = new Set<DesktopStateTestBridge>();
  private readonly retirementFanOut = new Set<(accountId: string) => void>();
  /** One set for every window. A second observation of a removed token deletes nothing. */
  readonly removedTokens = new Set<string>();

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
      if (change.kind === "cleared") this.admissions.renew();
      for (const window of this.windows) window.receive(change);
    });
    this.bridge = this.openWindow("window-1");
  }

  onAccountRetired(handler: (accountId: string) => void): () => void {
    this.retirementFanOut.add(handler);
    return () => {
      this.retirementFanOut.delete(handler);
    };
  }

  static async create(): Promise<DesktopStateTestMain> {
    return DesktopStateTestMain.createWithSession(
      new DesktopStateTestAuthSession(),
    );
  }

  static async createWithSession(
    session: DesktopStateTestableAuthSession,
  ): Promise<DesktopStateTestMain> {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-desktop-state-test-"),
    );
    const admissions = new DesktopStateAdmissions(session);
    const clock = new ManualClock();
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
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
    bridge.retirementFanOut = this.retirementFanOut;
    bridge.removedTokens = this.removedTokens;
    bridge.credentialSession = credentialSessionOf(this.session);
    this.windows.add(bridge);
    return bridge;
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
    return service;
  }

  async close(): Promise<void> {
    this.stopChanges();
    this.admissions.dispose();
    await this.service.flush();
    await rm(this.directory, { recursive: true, force: true });
  }
}

export class DesktopStateTestBridge implements DesktopPreferenceBridge {
  holdNextLoad = false;
  holdNextAdmission = false;
  holdReplies = false;
  holdCleared = false;
  clearedEventRevision = 0;
  readonly confirmedSaves: ConfirmedSaveAnswer[] = [];
  readonly heldLoads: DeferredLoad[] = [];
  readonly retireCalls: string[] = [];
  removedTokens: Set<string> = new Set();
  credentialSession: {
    retireCredential(accountId: string, credentialVersion: number): boolean;
    endRemovedToken(accountId: string, token: string): boolean;
    fencePendingToken(token: string): void;
    liveToken(): string | null;
    liveAccount(): string | null;
  } | null = null;
  retirementFanOut: Set<(accountId: string) => void> = new Set();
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
  private readonly windowId: string;
  private readonly enforceAdmissions: boolean;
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

  setItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceRecordValue;
    readonly admissionId: number | null;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    return this.deliver(
      this.service
        .setItem({
          requestId: request.requestId,
          id: request.id,
          value: preferenceToRecord(request.value),
        })
        .then((result) => ({
          requestId: result.requestId,
          record: toPreferenceRecord(result.record),
        })),
    );
  }

  removeItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }> {
    return this.deliver(
      this.service.removeItem(request).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
        removeLocalStorage: true,
      })),
    );
  }

  saveConfirmed(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly value: PreferenceRecordValue;
    readonly admissionId: number | null;
    readonly baseRevision: number;
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly saved: boolean;
  }> {
    if (!this.canWrite(request.id.accountId, request.admissionId)) {
      return Promise.reject(new Error("window cannot write this admission"));
    }
    return this.service
      .saveConfirmed({
        requestId: request.requestId,
        id: request.id,
        value: preferenceToRecord(request.value),
        baseRevision: request.baseRevision,
      })
      .then((result) => {
        const answer: ConfirmedSaveAnswer = {
          requestId: result.requestId,
          record: toPreferenceRecord(result.record),
          saved: result.saved,
        };
        this.confirmedSaves.push(answer);
        return this.deliver(Promise.resolve(answer));
      });
  }

  setClearTime(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly admissionId: number | null;
    readonly version: number;
    readonly scopeKey: string;
    readonly clearedAt: number;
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
    };
    return this.deliver(
      this.service.setPins(serviceRequest).then((result) => ({
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      })),
    );
  }

  admission(): Promise<PreferenceAdmission> {
    const admission = preferenceAdmission(this.admissions.current());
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
      admit: () =>
        this.enforceAdmissions
          ? this.admissions.bind(
              this.windowId,
              request.admissionId,
              request.accountId,
            )
          : true,
      stillAdmitted: () =>
        !this.enforceAdmissions ||
        this.admissions.isCurrent(request.admissionId, request.accountId),
    });
    const answer: PreferenceAccountLoad =
      result === null
        ? {
            kind: "stale",
            requestId: request.requestId,
            admission: preferenceAdmission(this.admissions.current()),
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
    return new Promise((resolve) => this.loadCountWaiters.push(resolve));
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
        admission: preferenceAdmission(this.admissions.current()),
      })),
    );
  }

  async retireAccount(request: {
    readonly requestId: string;
    readonly accountId: string;
    readonly credentialVersion: number;
  }): Promise<void> {
    this.retireCalls.push(request.accountId);
    await this.service.retireAccount({
      requestId: request.requestId,
      accountId: request.accountId,
      accepted: () => {
        // The session end waits until the lane accepts the delete, so a
        // fresher session committed while this one was queued stays.
        const ended =
          this.credentialSession?.retireCredential(
            request.accountId,
            request.credentialVersion,
          ) ?? false;
        if (this.enforceAdmissions && !ended) {
          this.admissions.retire(request.accountId);
        }
      },
    });
    for (const handler of this.retirementFanOut) handler(request.accountId);
  }

  async retireRemovedCredential(request: {
    readonly requestId: string;
    readonly accountId: string;
    readonly token: string;
  }): Promise<void> {
    this.retireCalls.push(request.accountId);
    if (this.duplicateRemoval(request.accountId, request.token)) return;
    if (request.token.length > 0) this.removedTokens.add(request.token);
    await this.service.retireAccount({
      requestId: request.requestId,
      accountId: request.accountId,
      accepted: () => {
        const ended =
          this.credentialSession?.endRemovedToken(
            request.accountId,
            request.token,
          ) ?? false;
        if (this.enforceAdmissions && !ended) {
          this.admissions.retire(request.accountId);
        }
      },
    });
    for (const handler of this.retirementFanOut) handler(request.accountId);
  }

  fenceCredentialToken(request: { readonly token: string }): Promise<void> {
    this.credentialSession?.fencePendingToken(request.token);
    return Promise.resolve();
  }

  private duplicateRemoval(accountId: string, token: string): boolean {
    if (this.removedTokens.size === 0) return false;
    if (token.length > 0 && !this.removedTokens.has(token)) return false;
    const liveToken = this.credentialSession?.liveToken() ?? null;
    if (liveToken === null) return false;
    if (token.length > 0 && liveToken === token) return false;
    const liveAccount = this.credentialSession?.liveAccount() ?? null;
    return liveAccount === accountId || token.length === 0;
  }

  onChange(handler: (change: PreferenceChange) => void): { dispose(): void } {
    this.changeHandlers.add(handler);
    return { dispose: () => this.changeHandlers.delete(handler) };
  }

  onAdmission(handler: (admission: PreferenceAdmission) => void): {
    dispose(): void;
  } {
    const stop = this.admissions.onAdmission((admission) => {
      handler(preferenceAdmission(admission));
    });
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

function preferenceAdmission(admission: {
  readonly admissionId: number;
  readonly accountId: string | null;
}): PreferenceAdmission {
  return { admissionId: admission.admissionId, accountId: admission.accountId };
}

function toPreferenceChange(change: DesktopStateChange): PreferenceChange {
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

import { createHash } from "node:crypto";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  ACCOUNT_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";
import {
  composerHarnessMemoryKey,
  composerRunSettingsKey,
  githubMentionFiltersKey,
  surfaceHostSelectionKey,
  worktreeIntentMemoryKey,
} from "@/lib/persist/keys";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { preferenceEditOutcome } from "@/lib/persist/apply-preference-operation";
import type {
  DesktopPreferenceBridge,
  PreferenceAdmission,
  PreferenceChange,
  PreferenceImportReport,
  PreferenceJson,
  PreferencePinChange,
  PreferenceRecord,
  PreferenceRecordValue,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";

const HOST_ID = "host-a";
const ALICE_EMAIL = "alice@example.com";
const BOB_EMAIL = "bob@example.com";
const ALICE_ID = `user:${ALICE_EMAIL}`;
const BOB_ID = `user:${BOB_EMAIL}`;
const RUN_KEY = "traycer-gui-app:composer-run-settings";
const HARNESS_KEY = "traycer-gui-app:composer-harness-memory";
const GITHUB_KEY = "traycer-gui-app:github-mention-filters";
const PINS_KEY = "traycer-gui-app:surface-host-selection";
const MARKER = "account-app";
const CLEAR_EVENT_REVISION = 10;
const SHARED_EMAIL = "shared@example.com";
const FIRST_SAME_EMAIL_ID = "user:first-same-email";
const SECOND_SAME_EMAIL_ID = "user:second-same-email";

const FOLDER_INTENT: WorktreeFolderIntent = {
  kind: "worktree",
  scripts: null,
  workspacePath: "/tmp/repo",
  repoIdentifier: null,
  isPrimary: true,
  branch: {
    type: "new",
    name: "feat/x",
    source: "main",
    carryUncommittedChanges: false,
  },
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "model-installed",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function defer<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type LoadResult =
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

interface HeldLoad {
  readonly accountId: string;
  readonly ownByKey: Readonly<Record<string, string | null>>;
  readonly emailByKey: Readonly<Record<string, string | null>>;
  readonly result: LoadResult;
  released: boolean;
  readonly deferred: Deferred<LoadResult>;
}

interface HeldWrite {
  readonly accountId: string | null;
  readonly key: string;
  readonly value: PreferenceRecordValue;
  readonly result: {
    readonly requestId: string;
    readonly record: PreferenceRecord;
  };
  released: boolean;
  readonly deferred: Deferred<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }>;
}

interface HeldRemove {
  released: boolean;
  readonly result: {
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  };
  readonly deferred: Deferred<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }>;
}

interface HeldPins {
  readonly result: {
    readonly requestId: string;
    readonly record: PreferenceRecord;
  };
  released: boolean;
  readonly deferred: Deferred<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }>;
}

interface AccountCall {
  readonly accountId: string | null;
  readonly key: string;
}

interface StoredRecord {
  readonly value: PreferenceRecordValue;
  readonly revision: number;
}

function slot(accountId: string, key: string): string {
  return `${key}\u0000${accountId}`;
}

function isPreferenceJson(value: unknown): value is PreferenceJson {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isPreferenceJson);
  if (typeof value === "object") {
    return Object.values(value).every(isPreferenceJson);
  }
  return false;
}

// `Array.isArray` does not narrow a readonly array out of the union.
function isRecordValue(value: PreferenceJson): value is PreferenceRecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseRecord(raw: string): PreferenceRecordValue | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPreferenceJson(parsed) || !isRecordValue(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function jsonFields(
  value: PreferenceJson,
): value is { readonly [key: string]: PreferenceJson } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectionsOf(
  value: PreferenceRecordValue | null,
): Record<string, string> {
  if (value === null) return {};
  const state = value.state;
  if (!jsonFields(state)) return {};
  const selections = state.selections;
  if (!jsonFields(selections)) return {};
  const next: Record<string, string> = {};
  for (const [key, hostId] of Object.entries(selections)) {
    if (typeof hostId === "string") next[key] = hostId;
  }
  return next;
}

/**
 * In-memory main process. Replies stay pending until the test releases them;
 * admission ids, binding, retirement and pin merges follow the desktop rules.
 * A load's answer is the one computed when the request arrived. A late release
 * of the current admission still installs; a release for an older one does not.
 */
class FakeMain implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
  private admissionId = 1;
  private accountId: string | null = null;
  private revision = 0;
  private clearRevision = 0;
  private binding: { admissionId: number; accountId: string } | null = null;
  private readonly records = new Map<string, StoredRecord>();
  private readonly retired = new Set<string>();
  private readonly retiredEmail = new Set<string>();
  private readonly pendingEmailRetired = new Set<string>();
  private readonly changeHandlers: Array<(change: PreferenceChange) => void> =
    [];
  private readonly admissionHandlers: Array<
    (admission: PreferenceAdmission) => void
  > = [];
  private readonly opens: Array<Deferred<PreferenceSnapshot>> = [];
  private readonly admissions: Array<{
    readonly deferred: Deferred<PreferenceAdmission>;
    readonly admission: PreferenceAdmission;
  }> = [];
  readonly loads: HeldLoad[] = [];
  readonly writes: HeldWrite[] = [];
  readonly pins: HeldPins[] = [];
  readonly removals: HeldRemove[] = [];
  readonly retiredAccounts: string[] = [];
  readonly setItemCalls: AccountCall[] = [];
  readonly setPinsCalls: AccountCall[] = [];
  failNextSetItem = false;
  delayClearBroadcast = false;
  omitLoadKey: string | null = null;
  holdEmailDurability = false;
  private pendingClear: PreferenceChange | null = null;
  /** The device `open` rejects, so the window never reaches the desktop backend. */
  rejectOpen = false;
  readonly removes: Array<{
    readonly key: string;
    readonly accountId: string | null;
    readonly persistName: string | null;
  }> = [];
  persistNameFor: (key: string) => string | null = () => null;
  /** The next load answers stale for this account, then the flag clears. */
  private loadRefusal: { readonly accountId: string | null } | null = null;

  /** `loadAccount` answers `stale` naming `accountId` instead of installing. */
  refuseNextLoad(accountId: string | null): void {
    this.loadRefusal = { accountId };
  }

  current(): PreferenceAdmission {
    return {
      admissionId: this.admissionId,
      accountId: this.accountId,
      ...(this.clearRevision === 0
        ? {}
        : { clearRevision: this.clearRevision }),
    };
  }

  admit(accountId: string | null): void {
    if (accountId === this.accountId) return;
    this.admissionId += 1;
    this.accountId = accountId;
    const admission = this.current();
    for (const handler of this.admissionHandlers) handler(admission);
  }

  renewAdmission(accountId: string | null): void {
    this.admissionId += 1;
    this.accountId = accountId;
    const admission = this.current();
    for (const handler of this.admissionHandlers) handler(admission);
  }

  repeatAdmission(): void {
    const admission = this.current();
    for (const handler of this.admissionHandlers) handler(admission);
  }

  seed(accountId: string, key: string, value: PreferenceRecordValue): void {
    this.revision += 1;
    this.records.set(slot(accountId, key), {
      value,
      revision: this.revision,
    });
  }

  storedValue(accountId: string, key: string): PreferenceRecordValue | null {
    return this.records.get(slot(accountId, key))?.value ?? null;
  }

  /** Another writer's pin map, stored without telling this window. */
  replaceSelections(
    accountId: string,
    selections: Readonly<Record<string, string>>,
  ): void {
    const current = this.records.get(slot(accountId, PINS_KEY));
    const revision = current?.revision ?? this.revision;
    this.records.set(slot(accountId, PINS_KEY), {
      revision,
      value: { version: 1, state: { selections: { ...selections } } },
    });
  }

  open(request: {
    readonly requestId: string;
    readonly importReport: PreferenceImportReport;
  }): Promise<PreferenceSnapshot> {
    void request;
    if (this.rejectOpen) {
      return Promise.reject(
        new Error("the device preferences could not be opened"),
      );
    }
    const deferred = defer<PreferenceSnapshot>();
    this.opens.push(deferred);
    return deferred.promise;
  }

  /** Drop this window's subscriptions so a later open is the only listener. */
  closeWindow(): void {
    this.changeHandlers.splice(0, this.changeHandlers.length);
    this.admissionHandlers.splice(0, this.admissionHandlers.length);
  }

  /**
   * Main's clear: every account key is retired, its file is gone, and the
   * renderer hears `cleared`. The answer was computed before this runs.
   */
  clearAll(revision: number): void {
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      this.retired.add(`${key}@*`);
    }
    this.records.clear();
    if (revision > this.revision) this.revision = revision;
    this.clearRevision = Math.max(this.clearRevision, revision);
    this.renewAdmission(this.accountId);
    const change: PreferenceChange = {
      kind: "cleared",
      requestId: "reset",
      revision,
    };
    if (this.delayClearBroadcast) this.pendingClear = change;
    else this.emit(change);
  }

  releaseClearBroadcast(): void {
    if (this.pendingClear === null)
      throw new Error("no clear broadcast is waiting");
    this.emit(this.pendingClear);
    this.pendingClear = null;
  }

  // The renderer never asks for a clear here; `clearAll` plays main's.
  clear(request: { readonly requestId: string }): Promise<{
    readonly requestId: string;
    readonly revision: number;
    readonly admission: PreferenceAdmission;
  }> {
    const revision = this.revision + 1;
    this.clearAll(revision);
    return Promise.resolve({
      requestId: request.requestId,
      revision,
      admission: this.current(),
    });
  }

  retireStoredAccount(accountId: string): void {
    this.retiredAccounts.push(accountId);
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      this.retired.add(`${key}@${accountId}`);
      this.records.delete(slot(accountId, key));
    }
    if (this.accountId === accountId) this.renewAdmission(accountId);
  }

  releaseOpen(): void {
    const deferred = this.opens.shift();
    if (deferred === undefined) throw new Error("no open reply is waiting");
    deferred.resolve({
      requestId: "open",
      revision: 0,
      records: {},
      localStorageKeys: [],
      retiredKeys: [],
    });
  }

  admission(): Promise<PreferenceAdmission> {
    const deferred = defer<PreferenceAdmission>();
    this.admissions.push({ deferred, admission: this.current() });
    return deferred.promise;
  }

  releaseAdmission(): void {
    const pending = this.admissions.shift();
    if (pending === undefined) throw new Error("no admission reply is waiting");
    pending.deferred.resolve(pending.admission);
  }

  loadAccount(request: {
    readonly requestId: string;
    readonly admissionId: number;
    readonly accountId: string;
    readonly importReport: PreferenceImportReport;
    readonly emailImport: {
      readonly email: string;
      readonly values: Readonly<Record<string, string>>;
    } | null;
  }): Promise<LoadResult> {
    const deferred = defer<LoadResult>();
    const ownByKey = ownValues(request.importReport);
    const emailByKey = emailValues(request.emailImport);
    const result = this.answerLoad(request, ownByKey, emailByKey);
    this.loads.push({
      accountId: request.accountId,
      ownByKey,
      emailByKey,
      result,
      released: false,
      deferred,
    });
    return deferred.promise;
  }

  releaseLoad(index: number): void {
    const held = this.loads.at(index);
    if (held === undefined || held.released) {
      throw new Error(`no load reply is waiting at ${index}`);
    }
    held.released = true;
    held.deferred.resolve(held.result);
  }

  setItem(request: Parameters<DesktopPreferenceBridge["setItem"]>[0]): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    const accountId = request.id.accountId;
    this.setItemCalls.push({ accountId, key: request.id.key });
    if (accountId !== null && request.admissionId !== this.admissionId) {
      return Promise.reject(new Error("the write crossed a clear"));
    }
    if (accountId === null || !this.canWrite(accountId)) {
      return Promise.reject(new Error("the write failed"));
    }
    if (this.failNextSetItem) {
      this.failNextSetItem = false;
      return Promise.reject(new Error(`the write failed for ${accountId}`));
    }
    const value = this.written(slot(accountId, request.id.key), request);
    this.revision += 1;
    const record = { value, revision: this.revision };
    this.records.set(slot(accountId, request.id.key), record);
    const deferred = defer<{
      readonly requestId: string;
      readonly record: PreferenceRecord;
    }>();
    this.writes.push({
      accountId,
      key: request.id.key,
      value,
      result: { requestId: request.requestId, record },
      released: false,
      deferred,
    });
    return deferred.promise;
  }

  /** The record a write leaves, with its edit applied as main applies it. */
  private written(
    at: string,
    request: Parameters<DesktopPreferenceBridge["setItem"]>[0],
  ): PreferenceRecordValue {
    if (request.edit === undefined) {
      if (request.value === undefined) throw new Error("the write is empty");
      return request.value;
    }
    const current = this.records.get(at)?.value ?? null;
    const outcome = preferenceEditOutcome(current, request.edit);
    if (outcome.kind === "applied") return outcome.record;
    if (current === null) throw new Error("the edit left no record");
    return current;
  }

  releaseWrite(index: number): void {
    const held = this.writes.at(index);
    if (held === undefined || held.released) {
      throw new Error(`no write reply is waiting at ${index}`);
    }
    held.released = true;
    held.deferred.resolve(held.result);
  }

  removeItem(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
    readonly removeLocalStorage: true;
  }> {
    const accountId = request.id.accountId;
    if (accountId !== null && !this.canRemove(accountId)) {
      return Promise.reject(
        new Error(`window is not bound to ${request.id.key}`),
      );
    }
    if (accountId !== null) {
      this.retired.add(`${request.id.key}@${accountId}`);
      this.records.delete(slot(accountId, request.id.key));
    }
    this.removes.push({
      key: request.id.key,
      accountId,
      persistName: this.persistNameFor(request.id.key),
    });
    this.revision += 1;
    const result = {
      requestId: request.requestId,
      record: { value: null, revision: this.revision },
      removeLocalStorage: true as const,
    };
    const deferred = defer<{
      readonly requestId: string;
      readonly record: PreferenceRecord;
      readonly removeLocalStorage: true;
    }>();
    this.removals.push({ released: false, result, deferred });
    return deferred.promise;
  }

  releaseRemove(index: number): void {
    const held = this.removals.at(index);
    if (held === undefined || held.released) {
      throw new Error(`no remove reply is waiting at ${index}`);
    }
    held.released = true;
    held.deferred.resolve(held.result);
  }

  setPins(request: {
    readonly requestId: string;
    readonly id: { readonly key: string; readonly accountId: string | null };
    readonly version: number;
    readonly changes: readonly PreferencePinChange[];
  }): Promise<{
    readonly requestId: string;
    readonly record: PreferenceRecord;
  }> {
    const accountId = request.id.accountId;
    this.setPinsCalls.push({ accountId, key: request.id.key });
    if (accountId === null || !this.canWrite(accountId)) {
      return Promise.reject(new Error("the write failed"));
    }
    const selections = selectionsOf(
      this.records.get(slot(accountId, request.id.key))?.value ?? null,
    );
    for (const change of request.changes) {
      if (change.hostId === null) delete selections[change.surfaceKey];
      else selections[change.surfaceKey] = change.hostId;
    }
    this.revision += 1;
    const value: PreferenceRecordValue = {
      version: request.version,
      state: { selections },
    };
    const record = {
      value,
      revision: this.revision,
    };
    this.records.set(slot(accountId, request.id.key), record);
    const deferred = defer<{
      readonly requestId: string;
      readonly record: PreferenceRecord;
    }>();
    this.pins.push({
      result: { requestId: request.requestId, record },
      released: false,
      deferred,
    });
    return deferred.promise;
  }

  releasePins(index: number): void {
    const held = this.pins.at(index);
    if (held === undefined || held.released) {
      throw new Error(`no pin reply is waiting at ${index}`);
    }
    held.released = true;
    held.deferred.resolve(held.result);
  }

  saveConfirmed(): Promise<never> {
    return Promise.reject(new Error("saveConfirmed is not part of this test"));
  }

  setClearTime(): Promise<never> {
    return Promise.reject(new Error("setClearTime is not part of this test"));
  }

  markSeen(): Promise<never> {
    return Promise.reject(new Error("markSeen is not part of this test"));
  }

  onChange(handler: (change: PreferenceChange) => void): { dispose(): void } {
    this.changeHandlers.push(handler);
    return {
      dispose: () => {
        const index = this.changeHandlers.indexOf(handler);
        if (index >= 0) this.changeHandlers.splice(index, 1);
      },
    };
  }

  onAdmission(handler: (admission: PreferenceAdmission) => void): {
    dispose(): void;
  } {
    this.admissionHandlers.push(handler);
    return {
      dispose: () => {
        const index = this.admissionHandlers.indexOf(handler);
        if (index >= 0) this.admissionHandlers.splice(index, 1);
      },
    };
  }

  emit(change: PreferenceChange): void {
    for (const handler of this.changeHandlers) handler(change);
  }

  private canWrite(accountId: string): boolean {
    const binding = this.binding;
    return (
      binding !== null &&
      binding.accountId === accountId &&
      binding.admissionId === this.admissionId &&
      this.accountId === accountId
    );
  }

  private canRemove(accountId: string): boolean {
    return this.binding?.accountId === accountId;
  }

  private answerLoad(
    request: {
      readonly requestId: string;
      readonly admissionId: number;
      readonly accountId: string;
      readonly importReport: PreferenceImportReport;
      readonly emailImport: {
        readonly email: string;
        readonly values: Readonly<Record<string, string>>;
      } | null;
    },
    ownByKey: Readonly<Record<string, string | null>>,
    emailByKey: Readonly<Record<string, string | null>>,
  ): LoadResult {
    const refused = this.takeRefusal(request.requestId);
    if (refused !== null) return refused;
    if (
      request.admissionId !== this.admissionId ||
      request.accountId !== this.accountId
    ) {
      return {
        kind: "stale",
        requestId: request.requestId,
        admission: this.current(),
      };
    }
    this.binding = {
      admissionId: request.admissionId,
      accountId: request.accountId,
    };
    const records: Record<string, PreferenceRecord> = {};
    const retiredKeys: string[] = [];
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      if (key === this.omitLoadKey) continue;
      const own =
        request.importReport.kind === "failed" ? null : (ownByKey[key] ?? null);
      const email = emailByKey[key] ?? null;
      const record = this.recordFor({
        accountId: request.accountId,
        key,
        own,
        emailValue: email,
        email: request.emailImport?.email ?? null,
      });
      records[key] = record;
      if (this.isRetired(request.accountId, key)) retiredKeys.push(key);
    }
    const retiredEmailKeys: string[] = [];
    const email = request.emailImport?.email;
    if (email !== undefined) {
      for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
        if (this.isEmailDecided(key, email)) retiredEmailKeys.push(key);
      }
    }
    return {
      kind: "loaded",
      requestId: request.requestId,
      admissionId: request.admissionId,
      accountId: request.accountId,
      revision: this.revision,
      records,
      retiredKeys,
      retiredEmailKeys,
    };
  }

  private recordFor(input: {
    readonly accountId: string;
    readonly key: string;
    readonly own: string | null;
    readonly emailValue: string | null;
    readonly email: string | null;
  }): PreferenceRecord {
    const { accountId, key, own, emailValue, email } = input;
    const existing = this.records.get(slot(accountId, key));
    if (
      own !== null &&
      existing === undefined &&
      this.isRetired(accountId, key)
    ) {
      return { value: null, revision: this.revision };
    }
    if (own !== null) {
      if (existing !== undefined) {
        this.retired.add(`${key}@${accountId}`);
        return existing;
      }
      const parsed = parseRecord(own);
      if (parsed !== null) {
        this.revision += 1;
        const stored: StoredRecord = { value: parsed, revision: this.revision };
        this.records.set(slot(accountId, key), stored);
        this.retired.add(`${key}@${accountId}`);
        return stored;
      }
      return { value: null, revision: this.revision };
    }
    if (
      email !== null &&
      emailValue !== null &&
      !this.emailDecisionKnown(key, email)
    ) {
      if (existing !== undefined) {
        this.retired.add(`${key}@${accountId}`);
        this.markEmailDecided(emailRetireKey(key, email));
        return existing;
      }
      const parsed = parseRecord(emailValue);
      if (parsed !== null) {
        this.revision += 1;
        const stored: StoredRecord = { value: parsed, revision: this.revision };
        this.records.set(slot(accountId, key), stored);
        this.retired.add(`${key}@${accountId}`);
        this.markEmailDecided(emailRetireKey(key, email));
        return stored;
      }
    }
    if (existing !== undefined) {
      if (email !== null && emailValue !== null) {
        this.retired.add(`${key}@${accountId}`);
        this.markEmailDecided(emailRetireKey(key, email));
      }
      return existing;
    }
    if (this.isRetired(accountId, key)) {
      return { value: null, revision: this.revision };
    }
    return { value: null, revision: this.revision };
  }

  private markEmailDecided(retirementKey: string): void {
    if (this.holdEmailDurability) this.pendingEmailRetired.add(retirementKey);
    else this.retiredEmail.add(retirementKey);
  }

  private isEmailDecided(key: string, email: string): boolean {
    const retirementKey = emailRetireKey(key, email);
    return this.retiredEmail.has(retirementKey) || this.retired.has(`${key}@*`);
  }

  private emailDecisionKnown(key: string, email: string): boolean {
    const retirementKey = emailRetireKey(key, email);
    return (
      this.isEmailDecided(key, email) ||
      this.pendingEmailRetired.has(retirementKey)
    );
  }

  private isRetired(accountId: string, key: string): boolean {
    return (
      this.retired.has(`${key}@*`) || this.retired.has(`${key}@${accountId}`)
    );
  }

  private takeRefusal(requestId: string): LoadResult | null {
    const refusal = this.loadRefusal;
    if (refusal === null) return null;
    this.loadRefusal = null;
    return {
      kind: "stale",
      requestId,
      admission: {
        admissionId: this.admissionId + 1,
        accountId: refusal.accountId,
      },
    };
  }
}

function ownValues(
  report: PreferenceImportReport,
): Readonly<Record<string, string | null>> {
  if (report.kind !== "complete") return {};
  const own: Record<string, string | null> = {};
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    own[key] = Object.hasOwn(report.values, key) ? report.values[key] : null;
  }
  return own;
}

function emailValues(
  emailImport: {
    readonly email: string;
    readonly values: Readonly<Record<string, string>>;
  } | null,
): Readonly<Record<string, string | null>> {
  const values: Record<string, string | null> = {};
  for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
    values[key] = emailImport?.values[key] ?? null;
  }
  return values;
}

function emailRetireKey(key: string, email: string): string {
  const hash = createHash("sha256")
    .update(email, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `${key}@email.${hash}`;
}

/** The `globalLastRunSettingsByHostId` field of {@link runRecord}. */
function runGlobalSettings(model: string): PreferenceRecordValue {
  return {
    [HOST_ID]: {
      ultracode: false,
      harnessId: SETTINGS.harnessId,
      model,
      permissionMode: SETTINGS.permissionMode,
      reasoningEffort: null,
      serviceTier: null,
      agentMode: SETTINGS.agentMode,
      profileId: null,
    },
  };
}

function runRecord(model: string): PreferenceRecordValue {
  return {
    version: 2,
    state: {
      globalLastRunSettingsByHostId: runGlobalSettings(model),
      epicRunSettingsByEpicHost: {},
      legacyGlobalLastRunSettings: null,
      legacyEpicRunSettingsByEpicId: {},
    },
  };
}

/** The part of a run-settings record an edit of the global pick writes. */
function writtenRun(model: string): PreferenceRecordValue {
  return {
    version: 2,
    state: { globalLastRunSettingsByHostId: { [HOST_ID]: { model } } },
  };
}

function runRecordV1(model: string): PreferenceRecordValue {
  return {
    version: 1,
    state: {
      globalLastRunSettings: { ...SETTINGS, model },
      epicRunSettingsByEpicId: {},
    },
  };
}

function pinRecord(
  selections: Readonly<Record<string, string>>,
): PreferenceRecordValue {
  return { version: 1, state: { selections: { ...selections } } };
}

async function microtasks(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

async function flush(): Promise<void> {
  await act(async () => {
    await microtasks();
  });
}

interface StoreSession {
  readonly storage: typeof import("@/lib/persist/preference-storage");
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly composer: typeof import("@/stores/composer/composer-run-settings-store");
  readonly harness: typeof import("@/stores/composer/composer-harness-memory-store");
  readonly worktree: typeof import("@/stores/worktree/worktree-intent-memory-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly github: typeof import("@/stores/composer/github-mention-filter-store");
}

interface Session extends StoreSession {
  readonly main: FakeMain;
}

interface RealSession extends StoreSession {
  readonly main: DesktopStateTestMain;
}

type AccountStores = Pick<
  StoreSession,
  "auth" | "composer" | "harness" | "worktree" | "surface" | "github"
>;

interface CommitView {
  readonly userId: string | null;
  readonly composer: unknown;
  readonly harness: unknown;
  readonly worktree: unknown;
  readonly surface: unknown;
  readonly github: unknown;
}

/** Commits a child of the gate saw, recorded only while `recordCommits` is set. */
const commitViews: CommitView[] = [];
const durableMains: DesktopStateTestMain[] = [];
let recordCommits = false;

async function boot(
  main: FakeMain,
  signedIn: { readonly userId: string; readonly email: string } | null,
): Promise<Session> {
  return loadApp(main, await openWindow(main), signedIn);
}

async function openWindow(main: FakeMain): Promise<StoreSession["storage"]> {
  const storage = await import("@/lib/persist/preference-storage");
  const opening = storage.openDesktopPreferences(main);
  if (!main.rejectOpen) {
    main.releaseOpen();
    await opening;
    main.releaseAdmission();
    await microtasks();
  } else {
    await opening;
  }
  return storage;
}

/** The app's own code: its stores, the identity the window shows, the gate. */
async function loadApp(
  main: FakeMain,
  storage: StoreSession["storage"],
  signedIn: { readonly userId: string; readonly email: string } | null,
): Promise<Session> {
  const [auth, composer, harness, worktree, surface, github, bridges] =
    await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-run-settings-store"),
      import("@/stores/composer/composer-harness-memory-store"),
      import("@/stores/worktree/worktree-intent-memory-store"),
      import("@/stores/host/surface-host-selection-store"),
      import("@/stores/composer/github-mention-filter-store"),
      loadBridges(),
    ]);
  const session: Session = {
    main,
    storage,
    auth,
    composer,
    harness,
    worktree,
    surface,
    github,
  };
  main.persistNameFor = (key) => persistName(key, session);
  if (signedIn !== null) signIn(session, signedIn.userId, signedIn.email);
  renderAccountApp(bridges, session);
  if (signedIn !== null) await flush();
  return session;
}

async function bootReal(
  main: DesktopStateTestMain,
  signedIn: { readonly userId: string; readonly email: string },
  holdAdmission: boolean,
): Promise<RealSession> {
  return bootRealWithBridge(main, signedIn, holdAdmission, main.bridge);
}

async function bootRealWithBridge(
  main: DesktopStateTestMain,
  signedIn: { readonly userId: string; readonly email: string },
  holdAdmission: boolean,
  bridge: DesktopStateTestBridge,
): Promise<RealSession> {
  const storage = await import("@/lib/persist/preference-storage");
  if (holdAdmission) bridge.holdNextAdmission = true;
  const opening = storage.openDesktopPreferences(bridge);
  if (holdAdmission) await bridge.waitForHeldAdmission();
  await opening;
  const [auth, composer, harness, worktree, surface, github, bridges] =
    await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-run-settings-store"),
      import("@/stores/composer/composer-harness-memory-store"),
      import("@/stores/worktree/worktree-intent-memory-store"),
      import("@/stores/host/surface-host-selection-store"),
      import("@/stores/composer/github-mention-filter-store"),
      loadBridges(),
    ]);
  const session: RealSession = {
    main,
    storage,
    auth,
    composer,
    harness,
    worktree,
    surface,
    github,
  };
  signIn(session, signedIn.userId, signedIn.email);
  renderAccountApp(bridges, session);
  await flush();
  return session;
}

async function start(): Promise<Session> {
  return boot(new FakeMain(), null);
}

/**
 * The window mounts already signed in, which is the only launch the gate
 * holds closed: a sign-in after the first render is a later transition.
 */
async function startAtLaunch(userId: string, email: string): Promise<Session> {
  return boot(new FakeMain(), { userId, email });
}

/** A window whose first script has Alice's records in before the app loads. */
async function openBoundToAlice(
  main: FakeMain,
): Promise<StoreSession["storage"]> {
  main.seed(ALICE_ID, RUN_KEY, runRecord("model-of-alice"));
  const storage = await openWindow(main);
  main.admit(ALICE_ID);
  storage.bindAccountPreferences({
    accountId: ALICE_ID,
    legacyEmail: ALICE_EMAIL,
  });
  await microtasks();
  main.releaseLoad(0);
  await microtasks();
  expect(storage.installedAccountPreferences()).toBe(ALICE_ID);
  return storage;
}

/** Whether each commit under the gate had Alice's model. */
function commitsWithAlice(): readonly boolean[] {
  return commitViews.map((view) =>
    serialized(view.composer).includes("model-of-alice"),
  );
}

/**
 * A new window on the same main process and the same Local Storage. The
 * previous window is unmounted first, so only the new one hears admissions.
 */
async function reopen(
  main: FakeMain,
  userId: string,
  email: string,
): Promise<Session> {
  cleanup();
  main.closeWindow();
  vi.resetModules();
  return boot(main, { userId, email });
}

async function loadBridges(): Promise<{
  readonly Gate: typeof import("@/providers/account-preferences-gate").AccountPreferencesGate;
}> {
  const gate = await import("@/providers/account-preferences-gate");
  return { Gate: gate.AccountPreferencesGate };
}

function renderAccountApp(
  bridges: {
    readonly Gate: typeof import("@/providers/account-preferences-gate").AccountPreferencesGate;
  },
  stores: AccountStores,
): void {
  render(
    <bridges.Gate>
      <CommitProbe stores={stores} />
      <div>{MARKER}</div>
    </bridges.Gate>,
  );
}

/** What one commit of the gate's child saw: the identity and the five stores. */
function CommitProbe(props: { readonly stores: AccountStores }): ReactNode {
  const stores = props.stores;
  const status = stores.auth.useAuthStore((state) => state.status);
  const userId = stores.auth.useAuthStore(
    (state) => state.profile?.userId ?? null,
  );
  useLayoutEffect(() => {
    if (!recordCommits) return;
    const identity = stores.auth.admitsLocalPlane(status) ? userId : null;
    commitViews.push({
      userId: identity,
      composer: stores.composer.useComposerRunSettingsStore.getState(),
      harness: stores.harness.useComposerHarnessMemoryStore.getState(),
      worktree: stores.worktree.useWorktreeIntentMemoryStore.getState(),
      surface: stores.surface.useSurfaceHostSelectionStore.getState(),
      github: stores.github.useGithubMentionFilterStore.getState(),
    });
  });
  return null;
}

function persistName(
  key: string,
  stores: Pick<
    Session,
    "composer" | "harness" | "worktree" | "surface" | "github"
  >,
): string | null {
  if (key === RUN_KEY) {
    return (
      stores.composer.useComposerRunSettingsStore.persist.getOptions().name ??
      null
    );
  }
  if (key === HARNESS_KEY) {
    return (
      stores.harness.useComposerHarnessMemoryStore.persist.getOptions().name ??
      null
    );
  }
  if (key === "traycer-gui-app:worktree-intent-memory") {
    return (
      stores.worktree.useWorktreeIntentMemoryStore.persist.getOptions().name ??
      null
    );
  }
  if (key === PINS_KEY) {
    return (
      stores.surface.useSurfaceHostSelectionStore.persist.getOptions().name ??
      null
    );
  }
  if (key === "traycer-gui-app:github-mention-filters") {
    return (
      stores.github.useGithubMentionFilterStore.persist.getOptions().name ??
      null
    );
  }
  return null;
}

function retireOnMain(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<void> {
  return main.service.retireAccount({
    requestId: "retire-" + accountId,
    accountId,
    accepted: () => main.admissions.retire(accountId),
  });
}

/** Advance the state service and then project the signed-out display. */
function retireSignedOutAccount(session: Session | RealSession): void {
  const state = session.auth.useAuthStore.getState();
  const accountId = state.profile?.userId ?? null;
  if (accountId !== null) {
    session.storage.forgetAccountPreferenceBuckets({
      accountId,
      legacyEmail: state.profile?.email ?? null,
    });
    if (session.main instanceof FakeMain) {
      session.main.retireStoredAccount(accountId);
    } else {
      void retireOnMain(session.main, accountId);
    }
  }
  state.setSignedOut();
}

function signIn(session: StoreSession, userId: string, email: string): void {
  session.auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: email, email },
    contextMetadata: { userId, username: email },
    signedOutCause: null,
  });
}

async function admit(
  session: Session,
  userId: string,
  email: string,
): Promise<void> {
  act(() => {
    signIn(session, userId, email);
  });
  session.main.admit(userId);
  await flush();
}

async function waitForInstalled(
  session: StoreSession,
  accountId: string,
): Promise<void> {
  if (session.storage.installedAccountPreferences() === accountId) return;
  await new Promise<void>((resolve) => {
    const stop = session.storage.subscribeAccountPreferences(() => {
      if (session.storage.installedAccountPreferences() !== accountId) return;
      stop();
      resolve();
    });
  });
}

async function reopenedAccount(main: DesktopStateTestMain, accountId: string) {
  const fresh = await main.reopen();
  return fresh.loadAccount({
    requestId: "fresh-service-account-load",
    accountId,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
}

function pickAccount(
  session: StoreSession,
  harnessId: "claude" | "codex",
  profileId: string | null,
): void {
  session.harness.useComposerHarnessMemoryStore
    .getState()
    .recordExplicitProfilePick(harnessId, profileId);
}

function shownPicks(session: StoreSession): unknown {
  return session.harness.useComposerHarnessMemoryStore.getState()
    .lastExplicitProfileByHarness;
}

/** The explicit picks a fresh main process reads, or `null` with no record. */
async function savedPicks(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<unknown> {
  const loaded = await reopenedAccount(main, accountId);
  if (loaded === null) throw new Error("the fresh service refused the load");
  const value = loaded.records[HARNESS_KEY]?.value ?? null;
  if (value === null) return null;
  if (!isRecordValue(value) || !isPreferenceJson(value.state))
    throw new Error("the harness record has no state");
  return isRecordValue(value.state)
    ? value.state.lastExplicitProfileByHarness
    : undefined;
}

function expectFiveRecordsAbsent(
  records: Readonly<Record<string, PreferenceRecord>> | null,
): void {
  if (records === null) throw new Error("the fresh service refused the load");
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    expect(records[key]?.value ?? null).toBeNull();
  }
}

function modelOf(session: StoreSession): string | null {
  return (
    session.composer.useComposerRunSettingsStore
      .getState()
      .getGlobalRunSettings(HOST_ID)?.model ?? null
  );
}

function markerShown(): boolean {
  return screen.queryByText(MARKER) !== null;
}

function callsFor(
  calls: readonly AccountCall[],
  accountId: string,
): AccountCall[] {
  return calls.filter((call) => call.accountId === accountId);
}

function emitCleared(session: Session, revision: number): void {
  session.main.emit({ kind: "cleared", requestId: "reset", revision });
}

/** Names the five account records the way the stores persist them. */
function accountRecordNames(accountId: string): readonly string[] {
  return [
    composerRunSettingsKey(accountId),
    composerHarnessMemoryKey(accountId),
    worktreeIntentMemoryKey(accountId),
    surfaceHostSelectionKey(accountId),
    githubMentionFiltersKey(accountId),
  ];
}

function divergeStores(session: StoreSession): void {
  const at = 1;
  session.composer.useComposerRunSettingsStore
    .getState()
    .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-held" }, at);
  session.harness.useComposerHarnessMemoryStore
    .getState()
    .record(HOST_ID, { ...SETTINGS, model: "model-held" });
  session.worktree.useWorktreeIntentMemoryStore
    .getState()
    .setFolderIntent(HOST_ID, FOLDER_INTENT, at);
  session.surface.useSurfaceHostSelectionStore
    .getState()
    .setSelection("surface-a", "host-kept");
  session.github.useGithubMentionFilterStore.getState().setFilter({
    epicId: "epic-1",
    section: "pull-requests",
    filter: {
      state: "closed",
      involvement: "authored",
      repository: null,
    },
  });
}

function expectStoresDiverged(session: StoreSession): void {
  expect(modelOf(session)).toBe("model-held");
  expect(
    session.harness.useComposerHarnessMemoryStore.getState().byHost[HOST_ID]
      ?.lastModelByHarness.codex,
  ).toBe("model-held");
  expect(
    session.worktree.useWorktreeIntentMemoryStore
      .getState()
      .getFolderIntent(HOST_ID, FOLDER_INTENT.workspacePath)?.kind,
  ).toBe("worktree");
  expect(
    session.surface.useSurfaceHostSelectionStore.getState().selections[
      "surface-a"
    ],
  ).toBe("host-kept");
  expect(
    Object.keys(
      session.github.useGithubMentionFilterStore.getState().filtersByKey,
    ).length,
  ).toBeGreaterThan(0);
}

function expectStoreInitial(store: {
  getState(): unknown;
  getInitialState(): unknown;
}): void {
  expect(store.getState()).toEqual(store.getInitialState());
}

function expectStoresInitial(session: StoreSession): void {
  expectStoreInitial(session.composer.useComposerRunSettingsStore);
  expectStoreInitial(session.harness.useComposerHarnessMemoryStore);
  expectStoreInitial(session.worktree.useWorktreeIntentMemoryStore);
  expectStoreInitial(session.surface.useSurfaceHostSelectionStore);
  expectStoreInitial(session.github.useGithubMentionFilterStore);
}

function serialized(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Error) {
      return { name: item.name, message: item.message };
    }
    return item;
  });
}

async function releaseInstalledLoad(session: Session): Promise<void> {
  await act(async () => {
    session.main.releaseLoad(0);
    await microtasks();
  });
}

/** One millisecond short of the account-load fallback, then the millisecond that fires it. */
const FALLBACK_WAIT_MS = 2_000;

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await microtasks();
  });
}

function seedLocal(name: string, value: PreferenceRecordValue): void {
  window.localStorage.setItem(name, JSON.stringify(value));
}

function harnessRecord(model: string): PreferenceRecordValue {
  const bucket: PreferenceRecordValue = {
    lastProfileByHarness: {},
    lastModelByHarness: { codex: model },
    effortByHarnessModel: {},
  };
  return {
    version: 3,
    state: {
      byHost: { [HOST_ID]: bucket },
      legacy: {
        lastProfileByHarness: {},
        lastModelByHarness: {},
        effortByHarnessModel: {},
      },
    },
  };
}

function worktreeRecord(): string {
  return JSON.stringify({
    version: 2,
    state: {
      byHost: {
        [HOST_ID]: {
          folderIntentByPath: {
            [FOLDER_INTENT.workspacePath]: {
              intent: FOLDER_INTENT,
              updatedAt: 1,
            },
          },
          epicIntentByEpicId: {},
        },
      },
      legacyFolderIntentByPath: {},
      legacyEpicIntentByEpicId: {},
    },
  });
}

function githubRecord(): PreferenceRecordValue {
  return {
    version: 1,
    state: {
      filtersByKey: {
        "epic-1\x1fpull-requests": {
          state: "closed",
          involvement: "authored",
          repository: null,
        },
      },
    },
  };
}

function durableAccountRecords(): readonly (readonly [
  string,
  PreferenceRecordValue,
])[] {
  const worktree = parseRecord(worktreeRecord());
  if (worktree === null) throw new Error("the worktree fixture is invalid");
  return [
    [RUN_KEY, runRecord("model-alice")],
    [HARNESS_KEY, harnessRecord("model-alice")],
    ["traycer-gui-app:worktree-intent-memory", worktree],
    [PINS_KEY, pinRecord({ "surface-a": "host-a" })],
    [GITHUB_KEY, githubRecord()],
  ];
}

async function seedDurableAccount(
  main: DesktopStateTestMain,
  accountId: string,
  model: string,
): Promise<void> {
  for (const [key, value] of durableAccountRecords()) {
    await main.writeRecord(
      accountId,
      key,
      key === RUN_KEY ? runRecord(model) : value,
    );
  }
}

/** One email-named copy of each email-bucketed store, as a pre-move window left it. */
function seedEmailCopy(email: string): void {
  seedLocal(composerRunSettingsKey(email), runRecord("model-shared"));
  seedLocal(
    composerHarnessMemoryKey(email),
    harnessRecord("model-shared-harness"),
  );
  window.localStorage.setItem(worktreeIntentMemoryKey(email), worktreeRecord());
  seedLocal(githubMentionFiltersKey(email), githubRecord());
}

/** The old email-named buckets the fallback adopts, plus the pin key it reads directly. */
function seedFallbackBuckets(): void {
  seedLocal(composerRunSettingsKey(ALICE_EMAIL), runRecord("model-email"));
  seedLocal(
    composerHarnessMemoryKey(ALICE_EMAIL),
    harnessRecord("model-email-harness"),
  );
  window.localStorage.setItem(
    worktreeIntentMemoryKey(ALICE_EMAIL),
    worktreeRecord(),
  );
  seedLocal(githubMentionFiltersKey(ALICE_EMAIL), githubRecord());
  seedLocal(
    surfaceHostSelectionKey(ALICE_ID),
    pinRecord({ "surface-a": "host-from-ls" }),
  );
}

function expectFallbackRead(session: Session): void {
  expect(modelOf(session)).toBe("model-email");
  expect(
    session.harness.useComposerHarnessMemoryStore.getState().byHost[HOST_ID]
      ?.lastModelByHarness.codex,
  ).toBe("model-email-harness");
  expect(
    session.worktree.useWorktreeIntentMemoryStore
      .getState()
      .getFolderIntent(HOST_ID, FOLDER_INTENT.workspacePath)?.kind,
  ).toBe("worktree");
  expect(
    session.surface.useSurfaceHostSelectionStore.getState().selections[
      "surface-a"
    ],
  ).toBe("host-from-ls");
  expect(
    session.github.useGithubMentionFilterStore.getState().filtersByKey[
      "epic-1\x1fpull-requests"
    ],
  ).toEqual({
    state: "closed",
    involvement: "authored",
    repository: null,
  });
  for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
    expect(window.localStorage.getItem(`${key}:${ALICE_EMAIL}`)).toBeNull();
    expect(window.localStorage.getItem(`${key}:${ALICE_ID}`)).toBeNull();
  }
}

function storedSelections(raw: string | null): Record<string, string> {
  if (raw === null) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!isPreferenceJson(parsed) || !isRecordValue(parsed)) return {};
  return selectionsOf(parsed);
}

describe("account preferences on the desktop", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
  });

  afterEach(async () => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    recordCommits = false;
    commitViews.splice(0);
    vi.restoreAllMocks();
    for (const main of durableMains.splice(0)) await main.close();
  });

  it("a window bound before the app loads draws the account's choice first, and saves the next one", async () => {
    const main = new FakeMain();
    const storage = await openBoundToAlice(main);
    recordCommits = true;

    const session = await loadApp(main, storage, {
      userId: ALICE_ID,
      email: ALICE_EMAIL,
    });

    expect(markerShown()).toBe(true);
    expect(commitsWithAlice()[0]).toBe(true);
    expect(modelOf(session)).toBe("model-of-alice");
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, SETTINGS, 2);
    expect(callsFor(main.setItemCalls, ALICE_ID)).toEqual([
      { accountId: ALICE_ID, key: RUN_KEY },
    ]);
  });

  it("a window bound to Alice before the app loads shows Bob nothing of hers", async () => {
    const main = new FakeMain();
    const storage = await openBoundToAlice(main);
    recordCommits = true;

    const session = await loadApp(main, storage, {
      userId: BOB_ID,
      email: BOB_EMAIL,
    });
    expect(storage.installedAccountPreferences()).toBeNull();
    main.admit(BOB_ID);
    await flush();
    await act(async () => {
      main.releaseLoad(1);
      await microtasks();
    });

    expect(storage.installedAccountPreferences()).toBe(BOB_ID);
    expect(modelOf(session)).toBeNull();
    expect(commitsWithAlice()).not.toEqual([]);
    expect(commitsWithAlice()).not.toContain(true);
  });

  it("a window bound to Alice before the app loads shows nothing of hers once she signed out elsewhere", async () => {
    vi.useFakeTimers();
    const main = new FakeMain();
    const storage = await openBoundToAlice(main);
    main.admit(null);
    await microtasks();
    recordCommits = true;

    const session = await loadApp(main, storage, {
      userId: ALICE_ID,
      email: ALICE_EMAIL,
    });
    expect(markerShown()).toBe(false);
    await advance(FALLBACK_WAIT_MS);

    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();
    expect(commitsWithAlice()).not.toContain(true);
  });

  it("a window bound to Alice before the app loads shows nothing of hers when it starts signed out", async () => {
    const main = new FakeMain();
    const storage = await openBoundToAlice(main);
    recordCommits = true;

    const session = await loadApp(main, storage, null);

    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();
    expect(commitsWithAlice()).not.toContain(true);
  });

  it("a window bound to Alice before the app loads has her choice, and saves the next one, when her sign-in comes later", async () => {
    const main = new FakeMain();
    const storage = await openBoundToAlice(main);
    const session = await loadApp(main, storage, null);

    act(() => signIn(session, ALICE_ID, ALICE_EMAIL));

    expect(modelOf(session)).toBe("model-of-alice");
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, SETTINGS, 2);
    expect(callsFor(main.setItemCalls, ALICE_ID)).toEqual([
      { accountId: ALICE_ID, key: RUN_KEY },
    ]);
  });

  it("waits for the requested number of held account loads", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const admissionId = main.admissions.current().admissionId;
    const twoLoads = main.bridge.waitForHeldLoadCount(2);
    main.bridge.holdNextLoad = true;
    const firstLoad = main.bridge.loadAccount({
      requestId: "first-held-load",
      admissionId,
      accountId: ALICE_ID,
      importReport: { kind: "failed" },
      emailImport: null,
    });
    await main.bridge.waitForHeldLoad("first-held-load");

    const resolvedAfterFirst = await Promise.race([
      twoLoads.then(() => true),
      new Promise<boolean>((resolve) => queueMicrotask(() => resolve(false))),
    ]);
    expect(resolvedAfterFirst).toBe(false);

    main.bridge.holdNextLoad = true;
    const secondLoad = main.bridge.loadAccount({
      requestId: "second-held-load",
      admissionId,
      accountId: ALICE_ID,
      importReport: { kind: "failed" },
      emailImport: null,
    });
    await twoLoads;
    expect(main.bridge.heldLoads).toHaveLength(2);
    main.bridge.releaseLoad("first-held-load");
    main.bridge.releaseLoad("second-held-load");
    await Promise.all([firstLoad, secondLoad]);
  });

  it("releases each fake write with the result captured for that request", async () => {
    const main = new FakeMain();
    main.admit(ALICE_ID);
    const admissionId = main.current().admissionId;
    const bind = main.loadAccount({
      requestId: "bind-alice",
      admissionId,
      accountId: ALICE_ID,
      importReport: { kind: "failed" },
      emailImport: null,
    });
    main.releaseLoad(0);
    await bind;

    const firstValue = runRecord("model-first-write");
    const secondValue = runRecord("model-second-write");
    const firstWrite = main.setItem({
      requestId: "first-write",
      id: { key: RUN_KEY, accountId: ALICE_ID },
      value: firstValue,
      admissionId,
    });
    const secondWrite = main.setItem({
      requestId: "second-write",
      id: { key: RUN_KEY, accountId: ALICE_ID },
      value: secondValue,
      admissionId,
    });
    main.releaseWrite(0);
    await expect(firstWrite).resolves.toEqual({
      requestId: "first-write",
      record: { value: firstValue, revision: 1 },
    });
    main.releaseWrite(1);
    await expect(secondWrite).resolves.toEqual({
      requestId: "second-write",
      record: { value: secondValue, revision: 2 },
    });
  });

  it("releases each fake pin write with the merged result for its request", async () => {
    const main = new FakeMain();
    main.admit(ALICE_ID);
    const admissionId = main.current().admissionId;
    const bind = main.loadAccount({
      requestId: "bind-alice",
      admissionId,
      accountId: ALICE_ID,
      importReport: { kind: "failed" },
      emailImport: null,
    });
    main.releaseLoad(0);
    await bind;

    const firstPins = main.setPins({
      requestId: "first-pins",
      id: { key: PINS_KEY, accountId: ALICE_ID },
      version: 1,
      changes: [{ surfaceKey: "first", hostId: "host-first" }],
    });
    const secondPins = main.setPins({
      requestId: "second-pins",
      id: { key: PINS_KEY, accountId: ALICE_ID },
      version: 1,
      changes: [{ surfaceKey: "second", hostId: "host-second" }],
    });
    main.releasePins(0);
    await expect(firstPins).resolves.toEqual({
      requestId: "first-pins",
      record: {
        value: { version: 1, state: { selections: { first: "host-first" } } },
        revision: 1,
      },
    });
    main.releasePins(1);
    await expect(secondPins).resolves.toEqual({
      requestId: "second-pins",
      record: {
        value: {
          version: 1,
          state: { selections: { first: "host-first", second: "host-second" } },
        },
        revision: 2,
      },
    });
  });

  it("the first account imports its email source, and the second gets defaults", async () => {
    seedEmailCopy(SHARED_EMAIL);
    const session = await start();
    await admit(session, FIRST_SAME_EMAIL_ID, SHARED_EMAIL);

    const first = session.main.loads.at(0);
    if (first === undefined) throw new Error("the first load was not issued");
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(first.ownByKey[key] ?? null).toBeNull();
      expect(first.emailByKey[key] ?? null).not.toBeNull();
      expect(
        window.localStorage.getItem(`${key}:${SHARED_EMAIL}`),
      ).not.toBeNull();
      expect(
        window.localStorage.getItem(`${key}:${FIRST_SAME_EMAIL_ID}`),
      ).toBeNull();
    }

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBe("model-shared");
    expect(
      session.harness.useComposerHarnessMemoryStore.getState().byHost[HOST_ID]
        ?.lastModelByHarness.codex,
    ).toBe("model-shared-harness");
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(window.localStorage.getItem(`${key}:${SHARED_EMAIL}`)).toBeNull();
    }

    await admit(session, SECOND_SAME_EMAIL_ID, SHARED_EMAIL);
    const second = session.main.loads.at(1);
    if (second === undefined) throw new Error("the second load was not issued");
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(second.ownByKey[key] ?? null).toBeNull();
    }
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    expect(callsFor(session.main.setItemCalls, SECOND_SAME_EMAIL_ID)).toEqual(
      [],
    );
  });

  it("a stopped renderer leaves email buckets for the next account scan", async () => {
    seedEmailCopy(ALICE_EMAIL);
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);

    const held = session.main.loads.at(0);
    if (held === undefined) throw new Error("the email load was not issued");
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(held.ownByKey[key] ?? null).toBeNull();
      expect(held.emailByKey[key] ?? null).not.toBeNull();
      expect(
        window.localStorage.getItem(`${key}:${ALICE_EMAIL}`),
      ).not.toBeNull();
      expect(window.localStorage.getItem(`${key}:${ALICE_ID}`)).toBeNull();
    }
  });

  it("removes only unchanged canonical and email buckets after a decided load", async () => {
    const unchangedEmailKey = githubMentionFiltersKey(ALICE_EMAIL);
    const changedEmailKey = composerHarnessMemoryKey(ALICE_EMAIL);
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("canonical-before"));
    seedLocal(unchangedEmailKey, githubRecord());
    seedLocal(changedEmailKey, harnessRecord("email-before-scan"));
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);

    const held = session.main.loads.at(0);
    if (held === undefined) throw new Error("the cleanup load was not issued");
    seedLocal(
      composerRunSettingsKey(ALICE_ID),
      runRecord("canonical-after-scan"),
    );
    seedLocal(changedEmailKey, harnessRecord("email-after-scan"));

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(window.localStorage.getItem(unchangedEmailKey)).toBeNull();
    expect(window.localStorage.getItem(changedEmailKey)).not.toBeNull();
    expect(window.localStorage.getItem(composerRunSettingsKey(ALICE_ID))).toBe(
      JSON.stringify(runRecord("canonical-after-scan")),
    );
  });

  it("keeps an email bucket when its decision is not durable", async () => {
    seedEmailCopy(ALICE_EMAIL);
    const session = await start();
    session.main.holdEmailDurability = true;
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);

    expect(modelOf(session)).toBe("model-shared");
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(
        window.localStorage.getItem(`${key}:${ALICE_EMAIL}`),
      ).not.toBeNull();
    }
  });

  it("imports canonical and email legacy buckets on the first agreed load", async () => {
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("model-canonical"));
    seedEmailCopy(ALICE_EMAIL);
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);

    expect(modelOf(session)).toBe("model-canonical");
    expect(
      session.github.useGithubMentionFilterStore.getState().filtersByKey,
    ).toEqual({
      "epic-1\u001fpull-requests": {
        state: "closed",
        involvement: "authored",
        repository: null,
      },
    });
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toEqual(
      runRecord("model-canonical"),
    );
    expect(session.main.storedValue(ALICE_ID, GITHUB_KEY)).toEqual(
      githubRecord(),
    );

    const reopened = await reopen(session.main, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(modelOf(reopened)).toBe("model-canonical");
    expect(
      reopened.github.useGithubMentionFilterStore.getState().filtersByKey,
    ).toEqual({
      "epic-1\u001fpull-requests": {
        state: "closed",
        involvement: "authored",
        repository: null,
      },
    });
  });

  it("a late write reply for A does not change B's records, and the app stays on B's defaults until they install", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    session.main.seed(BOB_ID, RUN_KEY, runRecord("model-bob"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBe("model-alice");

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-inflight" },
        1,
      );
    expect(session.main.writes[0]?.accountId).toBe(ALICE_ID);

    await admit(session, BOB_ID, BOB_EMAIL);
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();

    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBe("model-bob");

    await act(async () => {
      session.main.releaseWrite(0);
      await microtasks();
    });

    expect(modelOf(session)).toBe("model-bob");
    const bobRaw = session.storage.accountPreferenceStorage.getItem(
      composerRunSettingsKey(BOB_ID),
    );
    expect(bobRaw).toContain("model-bob");
    expect(bobRaw).not.toContain("model-inflight");
    expect(
      session.main.writes.filter((write) => write.accountId === BOB_ID),
    ).toEqual([]);
  });

  it("deletes each account bucket on a retired sign-out before retargeting, and a later sign-in stays at defaults", async () => {
    vi.useFakeTimers();
    const session = await start();
    window.localStorage.setItem(
      composerRunSettingsKey(ALICE_ID),
      JSON.stringify(runRecord("model-alice")),
    );
    await admit(session, ALICE_ID, ALICE_EMAIL);
    expect(session.main.loads[0]?.ownByKey[RUN_KEY]).toContain("model-alice");
    await flush();
    act(() => {
      retireSignedOutAccount(session);
    });

    expect(session.main.retiredAccounts).toEqual([ALICE_ID]);
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toBeNull();
    expect(
      session.composer.useComposerRunSettingsStore.persist.getOptions().name,
    ).toBe(composerRunSettingsKey(null));
    expect(
      session.harness.useComposerHarnessMemoryStore.persist.getOptions().name,
    ).toBe(composerHarnessMemoryKey(null));
    expect(
      session.worktree.useWorktreeIntentMemoryStore.persist.getOptions().name,
    ).toBe(worktreeIntentMemoryKey(null));
    expect(
      session.surface.useSurfaceHostSelectionStore.persist.getOptions().name,
    ).toBe(surfaceHostSelectionKey(null));
    expect(
      session.github.useGithubMentionFilterStore.persist.getOptions().name,
    ).toBe(githubMentionFiltersKey(null));

    await admit(session, ALICE_ID, ALICE_EMAIL);
    const second = session.main.loads.at(1);
    if (second === undefined) throw new Error("the second load was not issued");
    // The remove reply is still held. The scan reads Local Storage, which the
    // delete already cleared, and the fallback has nothing old to install.
    expect(second.ownByKey[RUN_KEY] ?? null).toBeNull();
    await advance(FALLBACK_WAIT_MS);
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);

    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBeNull();
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      ),
    ).toBeNull();
  });

  it("a failed sign-in deletes nothing and leaves the signed-in app up", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBe("model-alice");
    const retiresBefore = session.main.retiredAccounts.length;

    act(() => {
      session.auth.useAuthStore.getState().setSigningIn("link");
    });
    act(() => {
      session.auth.useAuthStore.getState().setInteractiveAttemptFailed();
    });
    act(() => {
      session.auth.useAuthStore
        .getState()
        .setUnverifiedSession(
          { userId: ALICE_ID, userName: ALICE_EMAIL, email: ALICE_EMAIL },
          { userId: ALICE_ID, username: ALICE_EMAIL },
        );
    });

    expect(session.main.retiredAccounts).toHaveLength(retiresBefore);
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBe("model-alice");
    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);
  });

  it("a coalesced retired sign-out removes all account buckets before A is readopted", async () => {
    const session = await start();
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      window.localStorage.setItem(
        `${key}:${ALICE_EMAIL}`,
        JSON.stringify(runRecord("model-alice")),
      );
    }
    await admit(session, ALICE_ID, ALICE_EMAIL);
    let emailBucketsGoneAtReadopt = false;
    act(() => {
      retireSignedOutAccount(session);
      emailBucketsGoneAtReadopt = EMAIL_BUCKETED_ACCOUNT_KEYS.every(
        (key) => window.localStorage.getItem(`${key}:${ALICE_EMAIL}`) === null,
      );
      signIn(session, ALICE_ID, ALICE_EMAIL);
    });
    session.main.admit(ALICE_ID);

    expect(emailBucketsGoneAtReadopt).toBe(true);
    expect(session.main.retiredAccounts).toEqual([ALICE_ID]);
    await flush();
    await releaseInstalledLoad(session);

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
  });

  it("loads an unverified identity's records without using the network", async () => {
    const fetchCalls: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL): Promise<Response> => {
      void input;
      fetchCalls.push("fetch");
      return Promise.reject(new Error("offline"));
    });
    const session = await start();
    fetchCalls.splice(0);
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-offline"));

    act(() => {
      session.auth.useAuthStore
        .getState()
        .setUnverifiedSession(
          { userId: ALICE_ID, userName: ALICE_EMAIL, email: ALICE_EMAIL },
          { userId: ALICE_ID, username: ALICE_EMAIL },
        );
    });
    session.main.admit(ALICE_ID);
    await flush();
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(fetchCalls).toEqual([]);
    expect(markerShown()).toBe(true);
    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);
    expect(modelOf(session)).toBe("model-offline");
    expect(session.auth.useAuthStore.getState().status).toBe("unverified");
  });

  it("sends only the pins this window changed, so another writer's pin stays and an unpin stays deleted", async () => {
    const session = await start();
    session.main.seed(
      ALICE_ID,
      PINS_KEY,
      pinRecord({ kept: "host-kept", doomed: "host-doomed" }),
    );
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(
      session.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ kept: "host-kept", doomed: "host-doomed" });

    session.main.replaceSelections(ALICE_ID, {
      kept: "host-kept",
      foreign: "host-foreign",
    });
    // A pin edit reaches main as a named operation applied to main's record,
    // so main's result shows exactly what this window sent: the pin it
    // changed, beside another writer's pin and without the pin main dropped.
    const freshAt = session.main.writes.length;
    act(() => {
      session.surface.useSurfaceHostSelectionStore
        .getState()
        .setSelection("fresh", "host-fresh");
    });

    expect(
      session.main.writes
        .slice(freshAt)
        .map((write) => ({ key: write.key, value: write.value })),
    ).toEqual([
      {
        key: PINS_KEY,
        value: pinRecord({
          kept: "host-kept",
          foreign: "host-foreign",
          fresh: "host-fresh",
        }),
      },
    ]);

    act(() => {
      session.main.releaseWrite(freshAt);
    });
    await vi.waitFor(() =>
      expect(
        storedSelections(
          session.storage.accountPreferenceStorage.getItem(
            surfaceHostSelectionKey(ALICE_ID),
          ),
        ),
      ).toEqual({
        kept: "host-kept",
        foreign: "host-foreign",
        fresh: "host-fresh",
      }),
    );

    const unpinAt = session.main.writes.length;
    act(() => {
      session.surface.useSurfaceHostSelectionStore
        .getState()
        .setSelection("kept", null);
    });
    expect(
      session.main.writes
        .slice(unpinAt)
        .map((write) => ({ key: write.key, value: write.value })),
    ).toEqual([
      {
        key: PINS_KEY,
        value: pinRecord({ foreign: "host-foreign", fresh: "host-fresh" }),
      },
    ]);

    act(() => {
      session.main.releaseWrite(unpinAt);
    });
    await vi.waitFor(() =>
      expect(
        storedSelections(
          session.storage.accountPreferenceStorage.getItem(
            surfaceHostSelectionKey(ALICE_ID),
          ),
        ),
      ).toEqual({ foreign: "host-foreign", fresh: "host-fresh" }),
    );
  });

  it("a device cleared event leaves the account copy alone", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-installed"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-inflight" },
        1,
      );
    expect(session.main.writes[0]?.accountId).toBe(ALICE_ID);

    session.main.emit({
      kind: "cleared",
      requestId: "reset",
      revision: CLEAR_EVENT_REVISION,
    });
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      ),
    ).toContain("model-inflight");

    await act(async () => {
      session.main.releaseWrite(0);
      await microtasks();
    });
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      ),
    ).toContain("model-inflight");
  });

  it("a proven Clear resets account stores without writing defaults and holds the next edit until rebind", async () => {
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);
    expect(markerShown()).toBe(true);

    divergeStores(session);
    expectStoresDiverged(session);
    // Pins are written as named operations through `setItem`, like the rest.
    const itemsBefore = callsFor(session.main.setItemCalls, ALICE_ID);
    expect(itemsBefore).toContainEqual({ accountId: ALICE_ID, key: RUN_KEY });
    expect(itemsBefore).toContainEqual({ accountId: ALICE_ID, key: PINS_KEY });
    const pinsBefore = callsFor(session.main.setPinsCalls, ALICE_ID);

    session.main.clearAll(CLEAR_EVENT_REVISION);
    await flush();

    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual(itemsBefore);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual(pinsBefore);
    expectStoresInitial(session);

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-after" }, 2);
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual(itemsBefore);
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(modelOf(session)).toBe("model-after");
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([
      ...itemsBefore,
      { accountId: ALICE_ID, key: RUN_KEY },
    ]);
  });

  it("a load from before a new admission cannot install", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-seeded"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    const pending = session.main.loads.at(0);
    if (pending === undefined) throw new Error("the load was not issued");
    if (pending.result.kind !== "loaded") {
      throw new Error("the load was answered stale");
    }
    expect(pending.result.records[RUN_KEY]?.value).toEqual(
      runRecord("model-seeded"),
    );

    session.main.clearAll(CLEAR_EVENT_REVISION);
    await releaseInstalledLoad(session);

    expect(markerShown()).toBe(true);
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expectStoresInitial(session);
    expect(modelOf(session)).toBeNull();
    for (const name of accountRecordNames(ALICE_ID)) {
      expect(session.storage.accountPreferenceStorage.getItem(name)).toBeNull();
    }
  });

  it("does not import a stale canonical local copy after main retires its key", async () => {
    const session = await start();
    window.localStorage.setItem(
      composerRunSettingsKey(ALICE_ID),
      JSON.stringify(runRecord("model-stale")),
    );
    session.main.clearAll(CLEAR_EVENT_REVISION);

    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);

    expect(modelOf(session)).toBeNull();
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toBeNull();
    expect(
      session.main.loads[0]?.result.kind === "loaded"
        ? session.main.loads[0].result.records[RUN_KEY]?.value
        : undefined,
    ).toBeNull();
  });

  it("a migrated account read is discarded after main accepts a clear", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecordV1("model-before-clear"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    expect(session.main.loads).toHaveLength(1);

    session.main.delayClearBroadcast = true;
    session.main.clearAll(CLEAR_EVENT_REVISION);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(modelOf(session)).toBeNull();
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    session.main.releaseClearBroadcast();

    expect(modelOf(session)).toBeNull();
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toBeNull();
  });

  it("a read installs nothing until an edit", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-read"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    // The empty-copy reset is not an edit: the copy stays empty until install.
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      ),
    ).toBeNull();
    await releaseInstalledLoad(session);

    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBe("model-read");
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerHarnessMemoryKey(ALICE_ID),
      ),
    ).toBeNull();
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);

    session.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection("surface-a", "host-kept");
    // The edit writes only the pin record, as a named operation.
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([
      { accountId: ALICE_ID, key: PINS_KEY },
    ]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);
  });

  it("a device cleared event does not notify account store subscribers", async () => {
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);
    divergeStores(session);
    expect(modelOf(session)).toBe("model-held");

    const seen: Array<string | null> = [];
    const stop = session.composer.useComposerRunSettingsStore.subscribe(
      (state) => {
        seen.push(state.getGlobalRunSettings(HOST_ID)?.model ?? null);
      },
    );
    emitCleared(session, CLEAR_EVENT_REVISION);
    stop();

    expect(seen).toEqual([]);
    expectStoresDiverged(session);
  });

  it("a failed account write logs no account id", async () => {
    const session = await start();
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);
    expect(markerShown()).toBe(true);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      session.main.failNextSetItem = true;
      session.composer.useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(
          HOST_ID,
          { ...SETTINGS, model: "model-failed" },
          1,
        );
      await flush();

      const logged = serialized(warn.mock.calls);
      expect(logged).toContain("[preferences] a write failed");
      expect(logged).toContain(RUN_KEY);
      expect(logged).not.toContain(ALICE_ID);
    } finally {
      warn.mockRestore();
    }
  });

  it("a launch with no admission shows memory defaults after 2s, then installs the scanned buckets", async () => {
    vi.useFakeTimers();
    seedFallbackBuckets();
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);

    expect(markerShown()).toBe(false);
    expect(session.main.loads).toHaveLength(0);
    await advance(FALLBACK_WAIT_MS - 1);
    expect(markerShown()).toBe(false);

    await advance(1);

    expect(markerShown()).toBe(true);
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(
        window.localStorage.getItem(`${key}:${ALICE_EMAIL}`),
      ).not.toBeNull();
      expect(window.localStorage.getItem(`${key}:${ALICE_ID}`)).toBeNull();
    }
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);

    session.main.admit(ALICE_ID);
    await flush();
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);
    expectFallbackRead(session);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-to-main" },
        2,
      );
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([
      { accountId: ALICE_ID, key: RUN_KEY },
    ]);
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).toBeNull();
  });

  it("a stale load leaves the edits in memory and does not open the gate early", async () => {
    vi.useFakeTimers();
    seedLocal(composerRunSettingsKey(ALICE_EMAIL), runRecord("model-refused"));
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    expect(markerShown()).toBe(false);

    session.main.refuseNextLoad(BOB_ID);
    session.main.admit(ALICE_ID);
    await flush();
    expect(markerShown()).toBe(false);
    expect(session.main.loads).toHaveLength(1);

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(markerShown()).toBe(false);
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expect(modelOf(session)).toBeNull();
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_EMAIL)),
    ).not.toBeNull();

    await advance(FALLBACK_WAIT_MS);
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-local" }, 1);
    expect(modelOf(session)).toBe("model-local");
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).toBeNull();
  });

  it("a real sign-out removes the account's email-named buckets, and a later launch does not adopt them", async () => {
    vi.useFakeTimers();
    seedLocal(composerRunSettingsKey(ALICE_EMAIL), runRecord("model-email"));
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      const name = `${key}:${ALICE_EMAIL}`;
      if (window.localStorage.getItem(name) === null) {
        window.localStorage.setItem(name, "email-bucket");
      }
    }
    window.localStorage.setItem("traycer-unrelated", "keep");
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    session.main.admit(ALICE_ID);
    await flush();
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    act(() => session.auth.useAuthStore.getState().setSignedOut());
    expect(window.localStorage.getItem("traycer-unrelated")).toBe("keep");

    act(() => {
      signIn(session, ALICE_ID, ALICE_EMAIL);
    });
    await flush();
    await advance(FALLBACK_WAIT_MS);

    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();
    for (const key of EMAIL_BUCKETED_ACCOUNT_KEYS) {
      expect(window.localStorage.getItem(`${key}:${ALICE_EMAIL}`)).toBeNull();
    }
  });

  it("a duplicate account clear leaves an edit made after the real clear", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-stored"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);
    expect(modelOf(session)).toBe("model-stored");

    session.main.clearAll(CLEAR_EVENT_REVISION);

    expect(modelOf(session)).toBeNull();
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toBeNull();

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-kept" }, 3);
    expect(modelOf(session)).toBe("model-kept");

    emitCleared(session, CLEAR_EVENT_REVISION);

    expect(modelOf(session)).toBe("model-kept");
    expect(
      session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      ),
    ).toContain("model-kept");
  });

  it("installs B only after its early main admission agrees with the projection", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    session.main.seed(BOB_ID, RUN_KEY, runRecord("model-bob"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);

    session.main.renewAdmission(BOB_ID);
    expect(modelOf(session)).toBeNull();
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expect(session.main.loads).toHaveLength(1);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-mismatch" },
        1,
      );
    expect(callsFor(session.main.setItemCalls, BOB_ID)).toEqual([]);

    act(() => signIn(session, BOB_ID, BOB_EMAIL));
    await flush();
    const load = session.main.loads.at(-1);
    if (load === undefined) throw new Error("B's load was not issued");
    expect(session.main.loads).toHaveLength(2);
    expect(load.accountId).toBe(BOB_ID);
    await act(async () => {
      session.main.releaseLoad(session.main.loads.length - 1);
      await microtasks();
    });
    expect(modelOf(session)).toBe("model-bob");
    expect(session.storage.installedAccountPreferences()).toBe(BOB_ID);
  });

  it("keeps a post-clear edit when the late device clear arrives", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-before-clear"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);

    session.main.delayClearBroadcast = true;
    session.main.clearAll(CLEAR_EVENT_REVISION);
    await flush();
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-after-clear" },
        2,
      );
    await flush();
    session.main.releaseClearBroadcast();

    expect(modelOf(session)).toBe("model-after-clear");
    // After the clear the record holds what the edit named; the rest reads as defaults.
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toMatchObject(
      writtenRun("model-after-clear"),
    );
    const reopened = await reopen(session.main, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(2);
      await microtasks();
    });
    expect(modelOf(reopened)).toBe("model-after-clear");
  });

  it("continues sign-out when Local Storage reads and removals throw", async () => {
    const session = await start();
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      session.main.seed(ALICE_ID, key, runRecord(`saved-${key}`));
    }
    await admit(session, ALICE_ID, ALICE_EMAIL);
    await releaseInstalledLoad(session);
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage reads are unavailable");
      });
    const removeItem = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw new Error("storage removals are unavailable");
      });
    try {
      act(() => retireSignedOutAccount(session));
    } finally {
      getItem.mockRestore();
      removeItem.mockRestore();
    }
    expect(session.main.retiredAccounts).toEqual([ALICE_ID]);
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(session.main.storedValue(ALICE_ID, key)).toBeNull();
    }
    expect(session.auth.useAuthStore.getState().status).toBe("signed-out");
    session.main.admit(ALICE_ID);
    const reopened = await reopen(session.main, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(modelOf(reopened)).toBeNull();
    expectStoresInitial(reopened);
  });

  it("an old load reply after a newer admission leaves the store clear", async () => {
    vi.useFakeTimers();
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    session.main.admit(ALICE_ID);
    await flush();
    expect(session.main.loads).toHaveLength(1);

    session.main.admit(null);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    expect(session.storage.installedAccountPreferences()).toBeNull();
  });

  it("a direct switch resets the account stores before the new identity commits, and the old account's late answer does not install", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    session.main.seed(BOB_ID, RUN_KEY, runRecord("model-bob"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    divergeStores(session);
    expectStoresDiverged(session);
    expect(session.storage.installedAccountPreferences()).toBeNull();

    commitViews.splice(0);
    recordCommits = true;
    // Read in the commit, before the switch's effects. Dropping the account
    // here is what cancels the pending install; the effect's bind is later.
    let aliceCopyAtCommit: string | null = "still-bound";
    act(() => {
      signIn(session, BOB_ID, BOB_EMAIL);
      aliceCopyAtCommit = session.storage.accountPreferenceStorage.getItem(
        composerRunSettingsKey(ALICE_ID),
      );
      session.main.releaseLoad(0);
    });
    session.main.admit(BOB_ID);
    await flush();
    recordCommits = false;

    expect(aliceCopyAtCommit).toBeNull();
    const bob = commitViews.filter((view) => view.userId === BOB_ID);
    expect(bob.length).toBeGreaterThan(0);
    for (const view of bob) {
      expect(view.composer).toEqual(
        session.composer.useComposerRunSettingsStore.getInitialState(),
      );
      expect(view.harness).toEqual(
        session.harness.useComposerHarnessMemoryStore.getInitialState(),
      );
      expect(view.worktree).toEqual(
        session.worktree.useWorktreeIntentMemoryStore.getInitialState(),
      );
      expect(view.surface).toEqual(
        session.surface.useSurfaceHostSelectionStore.getInitialState(),
      );
      expect(view.github).toEqual(
        session.github.useGithubMentionFilterStore.getInitialState(),
      );
    }
    expect(session.storage.installedAccountPreferences()).toBeNull();

    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });
    expect(modelOf(session)).toBe("model-bob");
    expect(session.storage.installedAccountPreferences()).toBe(BOB_ID);
  });

  it("A to B to A reinstalls the same A admission after dropping its first load, and keeps an edit made meanwhile", async () => {
    vi.useFakeTimers();
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice-saved"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    expect(session.main.loads).toHaveLength(1);

    act(() => signIn(session, BOB_ID, BOB_EMAIL));
    await flush();
    expect(modelOf(session)).toBeNull();
    act(() => signIn(session, ALICE_ID, ALICE_EMAIL));
    await flush();
    // Main never left A1: the return asks again under the same admission.
    expect(session.main.loads).toHaveLength(2);
    expect(session.main.loads[1]?.accountId).toBe(ALICE_ID);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-too-early" },
        1,
      );
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);

    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });

    // The edit made while the load was out is replayed over main's record.
    expect(modelOf(session)).toBe("model-too-early");
    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-after-reentry" },
        2,
      );
    await flush();
    expect(session.main.storedValue(ALICE_ID, RUN_KEY)).toEqual(
      runRecord("model-after-reentry"),
    );
  });

  it("installs an A admission that arrives after B and before the final A projection", async () => {
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice-saved"));
    await admit(session, ALICE_ID, ALICE_EMAIL);

    act(() => {
      signIn(session, BOB_ID, BOB_EMAIL);
      session.main.renewAdmission(ALICE_ID);
      signIn(session, ALICE_ID, ALICE_EMAIL);
    });
    await flush();
    expect(session.main.loads).toHaveLength(2);
    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBeNull();
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });

    expect(modelOf(session)).toBe("model-alice-saved");
    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);
  });

  it("a Clear before installation removes the anonymous bucket and preserves scoped Local Storage until the load", async () => {
    vi.useFakeTimers();
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("model-old"));
    seedLocal(composerRunSettingsKey(ALICE_EMAIL), runRecord("model-email"));
    seedLocal(composerRunSettingsKey(BOB_ID), runRecord("model-bob"));
    seedLocal(
      composerHarnessMemoryKey(ALICE_EMAIL),
      harnessRecord("model-harness"),
    );
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    seedLocal(composerRunSettingsKey(null), runRecord("model-anon"));
    emitCleared(session, CLEAR_EVENT_REVISION);
    session.main.admit(ALICE_ID);
    await flush();
    expect(session.main.loads).toHaveLength(1);

    await advance(FALLBACK_WAIT_MS);

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).toContain("model-old");
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_EMAIL)),
    ).toContain("model-email");
    expect(
      window.localStorage.getItem(composerRunSettingsKey(BOB_ID)),
    ).toContain("model-bob");
    expect(
      window.localStorage.getItem(composerHarnessMemoryKey(ALICE_EMAIL)),
    ).toContain("model-harness");
    expect(
      window.localStorage.getItem(composerHarnessMemoryKey(ALICE_ID)),
    ).toBeNull();
    expect(
      window.localStorage.getItem(composerRunSettingsKey(null)),
    ).toBeNull();
  });

  it("main never answering leaves edits in memory and writes nothing", async () => {
    vi.useFakeTimers();
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("model-leaked"));
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    session.main.admit(ALICE_ID);
    await flush();
    expect(session.main.loads).toHaveLength(1);
    expect(session.main.loads[0]?.released).toBe(false);

    await advance(FALLBACK_WAIT_MS - 1);
    expect(markerShown()).toBe(false);
    await advance(1);

    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();
    expect(session.storage.installedAccountPreferences()).toBeNull();
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-memory" }, 1);
    session.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection("surface-a", "host-memory");
    expect(modelOf(session)).toBe("model-memory");
    expect(
      session.surface.useSurfaceHostSelectionStore.getState().selections[
        "surface-a"
      ],
    ).toBe("host-memory");
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).toContain("model-leaked");
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).not.toContain("model-memory");
    expect(window.localStorage.getItem(surfaceHostSelectionKey(ALICE_ID))).toBe(
      null,
    );
  });

  it("a held load released after sign-out does not come back on the next open", async () => {
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("model-alice"));
    const session = await start();
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-alice"));
    await admit(session, ALICE_ID, ALICE_EMAIL);
    expect(session.main.loads[0]?.released).toBe(false);
    expect(session.main.loads[0]?.ownByKey[RUN_KEY]).toContain("model-alice");
    act(() => retireSignedOutAccount(session));
    expect(window.localStorage.getItem(composerRunSettingsKey(ALICE_ID))).toBe(
      null,
    );

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBeNull();
    expect(session.storage.installedAccountPreferences()).toBeNull();

    await admit(session, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      session.main.releaseLoad(1);
      await microtasks();
    });

    const again = await reopen(session.main, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      again.main.releaseLoad(2);
      await microtasks();
    });
    expect(modelOf(again)).toBeNull();
    expectStoresInitial(again);
    expect(
      window.localStorage.getItem(composerRunSettingsKey(ALICE_ID)),
    ).toBeNull();
  });

  it("a clear while the load is pending shows defaults, and a reopen shows defaults", async () => {
    vi.useFakeTimers();
    const session = await startAtLaunch(ALICE_ID, ALICE_EMAIL);
    session.main.seed(ALICE_ID, RUN_KEY, runRecord("model-saved"));
    session.main.admit(ALICE_ID);
    await flush();
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-typed" }, 1);
    expect(modelOf(session)).toBe("model-typed");

    session.main.clearAll(CLEAR_EVENT_REVISION);
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);

    await advance(FALLBACK_WAIT_MS);
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();

    await act(async () => {
      session.main.releaseLoad(0);
      await microtasks();
    });
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);

    const again = await reopen(session.main, ALICE_ID, ALICE_EMAIL);
    await act(async () => {
      again.main.releaseLoad(1);
      await microtasks();
    });
    expect(modelOf(again)).toBeNull();
    expectStoresInitial(again);
  });

  it("a rejected device open never hydrates account stores from Local Storage", async () => {
    vi.useFakeTimers();
    seedLocal(composerRunSettingsKey(ALICE_ID), runRecord("model-leaked"));
    seedLocal(
      surfaceHostSelectionKey(ALICE_ID),
      pinRecord({ "surface-a": "host-leaked" }),
    );
    const main = new FakeMain();
    main.rejectOpen = true;
    const session = await boot(main, { userId: ALICE_ID, email: ALICE_EMAIL });

    expect(session.storage.accountPreferencesServedByMainProcess()).toBe(true);
    expect(session.storage.installedAccountPreferences()).toBeNull();
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
    expect(session.main.loads).toHaveLength(0);

    await advance(FALLBACK_WAIT_MS);
    expect(markerShown()).toBe(true);
    expect(modelOf(session)).toBeNull();
    expect(
      session.surface.useSurfaceHostSelectionStore.getState().selections[
        "surface-a"
      ],
    ).toBeUndefined();

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-typed" }, 1);
    session.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection("surface-b", "host-typed");
    expect(modelOf(session)).toBe("model-typed");
    expect(callsFor(session.main.setItemCalls, ALICE_ID)).toEqual([]);
    expect(callsFor(session.main.setPinsCalls, ALICE_ID)).toEqual([]);
    const stored = window.localStorage.getItem(
      composerRunSettingsKey(ALICE_ID),
    );
    expect(stored).toContain("model-leaked");
    expect(stored).not.toContain("model-typed");
    expect(
      window.localStorage.getItem(surfaceHostSelectionKey(ALICE_ID)),
    ).not.toContain("host-typed");
  });

  it("a rejected device open still resets its memory account on a sibling clear", async () => {
    vi.useFakeTimers();
    const main = new FakeMain();
    main.rejectOpen = true;
    main.admit(ALICE_ID);
    const session = await boot(main, { userId: ALICE_ID, email: ALICE_EMAIL });
    await advance(FALLBACK_WAIT_MS);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-memory" }, 1);
    expect(modelOf(session)).toBe("model-memory");

    main.clearAll(CLEAR_EVENT_REVISION);

    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
  });

  it("the memory clear receiver dedupes its direct answer against the broadcast", async () => {
    vi.useFakeTimers();
    const main = new FakeMain();
    main.rejectOpen = true;
    main.delayClearBroadcast = true;
    const session = await boot(main, { userId: ALICE_ID, email: ALICE_EMAIL });
    await advance(FALLBACK_WAIT_MS);

    session.storage.applyDesktopClear(
      await session.storage.requestDesktopClear(),
    );
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-after-clear" },
        2,
      );
    main.releaseClearBroadcast();

    expect(modelOf(session)).toBe("model-after-clear");
  });

  it("resets the memory backend once for a new admission id and dedupes its repeat", async () => {
    vi.useFakeTimers();
    const main = new FakeMain();
    main.rejectOpen = true;
    main.admit(ALICE_ID);
    const session = await boot(main, { userId: ALICE_ID, email: ALICE_EMAIL });
    await advance(FALLBACK_WAIT_MS);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-before-admission" },
        1,
      );

    main.renewAdmission(ALICE_ID);
    expect(modelOf(session)).toBeNull();
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-after-admission" },
        2,
      );
    main.repeatAdmission();

    expect(modelOf(session)).toBe("model-after-admission");
    expect(callsFor(main.setItemCalls, ALICE_ID)).toEqual([]);
  });
  it("an edit made while the first account load is out survives a healthy answer and a reopen", async () => {
    vi.useFakeTimers();
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    main.bridge.holdNextLoad = true;
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await main.bridge.waitForHeldLoadCount(1);
    await advance(FALLBACK_WAIT_MS);
    expect(markerShown()).toBe(true);

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-typed" }, 1);
    const held = main.bridge.heldLoads.at(0);
    if (held === undefined) throw new Error("no held load");
    await act(async () => {
      main.bridge.releaseLoad(held.requestId);
      await microtasks();
    });
    await waitForInstalled(session, ALICE_ID);
    await flush();

    expect(modelOf(session)).toBe("model-typed");
    await main.flush();
    const reopened = await reopenedAccount(main, ALICE_ID);
    expect(JSON.stringify(reopened?.records[RUN_KEY]?.value)).toContain(
      "model-typed",
    );
  });

  it("keeps a pick made while the open and the admission read are refused, after a Clear in an earlier launch", async () => {
    vi.useFakeTimers();
    const earlierLaunch = await DesktopStateTestMain.create();
    await earlierLaunch.bridge.clear({
      requestId: "clear-in-an-earlier-launch",
    });
    const main = await earlierLaunch.relaunch();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const open = vi
      .spyOn(main.bridge, "open")
      .mockRejectedValue(new Error("main did not answer the open"));
    const admission = vi
      .spyOn(main.bridge, "admission")
      .mockRejectedValue(new Error("main did not answer the admission read"));
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await advance(FALLBACK_WAIT_MS);

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-typed" }, 1);
    open.mockRestore();
    admission.mockRestore();
    await advance(1_000);
    await waitForInstalled(session, ALICE_ID);
    await flush();

    expect(modelOf(session)).toBe("model-typed");
    await main.flush();
    const reopened = await reopenedAccount(main, ALICE_ID);
    expect(JSON.stringify(reopened?.records[RUN_KEY]?.value)).toContain(
      "model-typed",
    );
  });

  it("an edit held through a view refresh that keeps the write admission replays on the next install", async () => {
    vi.useFakeTimers();
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    main.bridge.holdNextLoad = true;
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await main.bridge.waitForHeldLoadCount(1);
    await advance(FALLBACK_WAIT_MS);

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, { ...SETTINGS, model: "model-typed" }, 1);
    await act(async () => {
      main.admissions.renewAccountView();
      await microtasks();
    });
    await waitForInstalled(session, ALICE_ID);
    await flush();

    expect(modelOf(session)).toBe("model-typed");
    await main.flush();
    const reopened = await reopenedAccount(main, ALICE_ID);
    expect(JSON.stringify(reopened?.records[RUN_KEY]?.value)).toContain(
      "model-typed",
    );
  });

  it("retires a cold-start account after the gate timeout and a fresh sign-in sees defaults", async () => {
    vi.useFakeTimers();
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      true,
    );

    expect(markerShown()).toBe(false);
    await advance(FALLBACK_WAIT_MS);
    expect(markerShown()).toBe(true);
    expect(session.storage.installedAccountPreferences()).toBeNull();

    main.setSignedOut();
    act(() => retireSignedOutAccount(session));
    await flush();
    await main.flush();
    expect(session.auth.useAuthStore.getState().status).toBe("signed-out");
    expectStoresInitial(session);

    const fresh = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(fresh?.records ?? null);
    main.bridge.releaseAdmission();
    await flush();

    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    act(() => signIn(session, ALICE_ID, ALICE_EMAIL));
    await waitForInstalled(session, ALICE_ID);
    expect(modelOf(session)).toBeNull();
    expectStoresInitial(session);
  });

  it("retires a re-admitted A while an A1 reply is held, then reloads empty and persists the next edit", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-a1-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    main.bridge.holdNextLoad = true;
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await main.bridge.waitForHeldLoadCount(1);
    const oldLoad = main.bridge.heldLoads.at(0);
    if (oldLoad === undefined) throw new Error("A1 load was not held");
    expect(oldLoad.result.kind).toBe("loaded");
    if (oldLoad.result.kind !== "loaded") throw new Error("A1 was not loaded");
    expect(oldLoad.result.records[RUN_KEY]?.value).toEqual(
      runRecord("model-a1-on-disk"),
    );

    const admissionBeforeRetirement = main.admissions.current();
    await retireOnMain(main, ALICE_ID);
    await main.flush();
    expect(main.admissions.current()).toEqual({
      admissionId: admissionBeforeRetirement.admissionId + 1,
      accountId: ALICE_ID,
    });
    await waitForInstalled(session, ALICE_ID);
    expectStoresInitial(session);

    const tombstones = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(tombstones?.records ?? null);
    main.bridge.releaseLoad(oldLoad.requestId);
    await flush();
    expectStoresInitial(session);
    expect(session.storage.installedAccountPreferences()).toBe(ALICE_ID);

    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-after-retirement" },
        1,
      );
    await flush();
    await main.flush();
    expect(modelOf(session)).toBe("model-after-retirement");
    const reopened = await reopenedAccount(main, ALICE_ID);
    // The edit reaches main as a `run-global` operation, applied to the record
    // main holds. The retirement left none, so the record holds exactly the
    // field the operation names, and a reload reads the rest as defaults.
    expect(reopened?.records[RUN_KEY]?.value).toEqual({
      version: 2,
      state: {
        globalLastRunSettingsByHostId: runGlobalSettings(
          "model-after-retirement",
        ),
      },
    });
  });

  it("keeps the explicit account picks two windows make over a harness record from before host scoping", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    const legacy = {
      lastProfileByHarness: { codex: "profile-before" },
      lastModelByHarness: { codex: "model-before" },
      effortByHarnessModel: {},
    };
    await main.writeRecord(ALICE_ID, HARNESS_KEY, {
      version: 2,
      state: legacy,
    });
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const alice = { userId: ALICE_ID, email: ALICE_EMAIL };
    const first = await bootReal(main, alice, false);
    await waitForInstalled(first, ALICE_ID);
    cleanup();
    vi.resetModules();
    const secondBridge = main.openWindow("window-2");
    const second = await bootRealWithBridge(main, alice, false, secondBridge);
    await waitForInstalled(second, ALICE_ID);

    pickAccount(first, "claude", "profile-work");
    const sent = vi.spyOn(secondBridge, "setItem");
    pickAccount(second, "codex", null);
    expect(sent.mock.calls.map(([request]) => request)).toMatchObject([
      {
        id: { key: HARNESS_KEY, accountId: ALICE_ID },
        edit: {
          fields: [],
          operation: {
            kind: "harness-explicit-profile",
            harnessId: "codex",
            profileId: null,
          },
        },
      },
    ]);
    await flush();
    await main.flush();

    const reopened = await reopenedAccount(main, ALICE_ID);
    expect(reopened?.records[HARNESS_KEY]?.value).toEqual({
      version: 3,
      state: {
        byHost: {},
        legacy,
        lastExplicitProfileByHarness: { claude: "profile-work", codex: null },
      },
    });
    expect(
      window.localStorage.getItem(composerHarnessMemoryKey(ALICE_ID)),
    ).toBeNull();
  });

  it.each(["sign-out", "Clear"] as const)(
    "a %s removes the account's explicit picks, and the next pick brings none back",
    async (edge) => {
      const main = await DesktopStateTestMain.create();
      durableMains.push(main);
      main.setSignedIn(ALICE_ID, ALICE_EMAIL);
      const alice = { userId: ALICE_ID, email: ALICE_EMAIL };
      const session = await bootReal(main, alice, false);
      await waitForInstalled(session, ALICE_ID);
      pickAccount(session, "claude", "profile-work");
      await flush();
      await main.flush();
      expect(await savedPicks(main, ALICE_ID)).toEqual({
        claude: "profile-work",
      });

      if (edge === "sign-out") {
        main.setSignedOut();
        act(() => retireSignedOutAccount(session));
      } else {
        await act(() => main.bridge.clear({ requestId: "clear-picks" }));
      }
      await flush();
      await main.flush();
      expect(shownPicks(session)).toEqual({});
      expect(await savedPicks(main, ALICE_ID)).toBeNull();

      if (edge === "sign-out") {
        main.setSignedIn(ALICE_ID, ALICE_EMAIL);
        act(() => signIn(session, ALICE_ID, ALICE_EMAIL));
      }
      await waitForInstalled(session, ALICE_ID);
      pickAccount(session, "codex", "profile-home");
      await flush();
      await main.flush();
      expect(await savedPicks(main, ALICE_ID)).toEqual({
        codex: "profile-home",
      });
    },
  );

  it("keeps each account's explicit picks to itself across a switch and back", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const alice = { userId: ALICE_ID, email: ALICE_EMAIL };
    const session = await bootReal(main, alice, false);
    await waitForInstalled(session, ALICE_ID);
    pickAccount(session, "claude", "profile-alice");
    await flush();

    main.setSignedIn(BOB_ID, BOB_EMAIL);
    act(() => signIn(session, BOB_ID, BOB_EMAIL));
    expect(shownPicks(session)).toEqual({});
    await waitForInstalled(session, BOB_ID);
    expect(shownPicks(session)).toEqual({});
    pickAccount(session, "codex", "profile-bob");
    await flush();
    await main.flush();
    expect(await savedPicks(main, ALICE_ID)).toEqual({
      claude: "profile-alice",
    });
    expect(await savedPicks(main, BOB_ID)).toEqual({ codex: "profile-bob" });

    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    act(() => signIn(session, ALICE_ID, ALICE_EMAIL));
    await waitForInstalled(session, ALICE_ID);
    expect(shownPicks(session)).toEqual({ claude: "profile-alice" });
  });

  it("keeps the retired records absent while W2 still displays A", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-a-on-disk");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const first = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await waitForInstalled(first, ALICE_ID);

    cleanup();
    vi.resetModules();
    const secondBridge = main.openWindow("window-2");
    const second = await bootRealWithBridge(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
      secondBridge,
    );
    await waitForInstalled(second, ALICE_ID);

    expect(
      second.surface.useSurfaceHostSelectionStore.getState().selections[
        "surface-a"
      ],
    ).toBe("host-a");

    act(() => {
      main.setSignedOut();
      retireSignedOutAccount(first);
    });
    await flush();
    await main.flush();
    expect(first.auth.useAuthStore.getState().status).toBe("signed-out");
    expect(second.auth.useAuthStore.getState().status).toBe("signed-in");
    expect(second.auth.useAuthStore.getState().profile?.userId).toBe(ALICE_ID);

    second.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-w2-before-sign-out" },
        1,
      );
    expect(modelOf(second)).toBe("model-w2-before-sign-out");
    await flush();
    await main.flush();
    expect(second.auth.useAuthStore.getState().profile?.userId).toBe(ALICE_ID);
    const beforeSecondSignOut = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(beforeSecondSignOut?.records ?? null);

    act(() => retireSignedOutAccount(second));
    await flush();
    await main.flush();
    expect(second.auth.useAuthStore.getState().status).toBe("signed-out");
    expectStoresInitial(second);
  });

  it("does not retire on failed attempts, demotion, or A to B, and a late A retirement leaves B writable", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-alice");
    await seedDurableAccount(main, BOB_ID, "model-bob");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await waitForInstalled(session, ALICE_ID);
    expect(modelOf(session)).toBe("model-alice");

    act(() => session.auth.useAuthStore.getState().setSigningIn("link"));
    act(() =>
      session.auth.useAuthStore.getState().setInteractiveAttemptFailed(),
    );
    main.setUnverified(ALICE_ID, ALICE_EMAIL);
    act(() => {
      session.auth.useAuthStore
        .getState()
        .setUnverifiedSession(
          { userId: ALICE_ID, userName: ALICE_EMAIL, email: ALICE_EMAIL },
          { userId: ALICE_ID, username: ALICE_EMAIL },
        );
    });

    main.setSignedIn(BOB_ID, BOB_EMAIL);
    act(() => signIn(session, BOB_ID, BOB_EMAIL));
    await waitForInstalled(session, BOB_ID);
    expect(modelOf(session)).toBe("model-bob");
    const beforeLateRetirement = main.admissions.current();
    const oldAccount = await reopenedAccount(main, ALICE_ID);
    expect(oldAccount?.records[RUN_KEY]?.value).toEqual(
      runRecord("model-alice"),
    );

    await retireOnMain(main, ALICE_ID);
    await main.flush();
    expect(main.admissions.current()).toEqual(beforeLateRetirement);
    session.composer.useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(
        HOST_ID,
        { ...SETTINGS, model: "model-bob-after-late-a-retirement" },
        2,
      );
    await flush();
    await main.flush();
    expect(modelOf(session)).toBe("model-bob-after-late-a-retirement");
    const reopenedA = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(reopenedA?.records ?? null);
    const reopenedB = await reopenedAccount(main, BOB_ID);
    expect(reopenedB?.records[RUN_KEY]?.value).toEqual(
      runRecord("model-bob-after-late-a-retirement"),
    );
  });

  it("publishes signed-out and retires all records when Local Storage reads and removals throw", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-alice");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await waitForInstalled(session, ALICE_ID);
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage reads are unavailable");
      });
    const removeItem = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw new Error("storage removals are unavailable");
      });
    try {
      main.setSignedOut();
      act(() => retireSignedOutAccount(session));
    } finally {
      getItem.mockRestore();
      removeItem.mockRestore();
    }
    await flush();
    await main.flush();

    expect(session.auth.useAuthStore.getState().status).toBe("signed-out");
    expectStoresInitial(session);
    const fresh = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(fresh?.records ?? null);
  });

  it("publishes signed-out and retires all records when the Local Storage getter throws", async () => {
    const main = await DesktopStateTestMain.create();
    durableMains.push(main);
    await seedDurableAccount(main, ALICE_ID, "model-alice");
    main.setSignedIn(ALICE_ID, ALICE_EMAIL);
    const session = await bootReal(
      main,
      { userId: ALICE_ID, email: ALICE_EMAIL },
      false,
    );
    await waitForInstalled(session, ALICE_ID);
    const localStorageDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "localStorage",
    );
    try {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get(): Storage {
          throw new DOMException("denied", "SecurityError");
        },
      });
      main.setSignedOut();
      act(() => retireSignedOutAccount(session));
    } finally {
      if (localStorageDescriptor === undefined) {
        Reflect.deleteProperty(window, "localStorage");
      } else {
        Object.defineProperty(window, "localStorage", localStorageDescriptor);
      }
    }
    await flush();
    await main.flush();

    expect(session.auth.useAuthStore.getState().status).toBe("signed-out");
    expectStoresInitial(session);
    const fresh = await reopenedAccount(main, ALICE_ID);
    expectFiveRecordsAbsent(fresh?.records ?? null);
  });
});

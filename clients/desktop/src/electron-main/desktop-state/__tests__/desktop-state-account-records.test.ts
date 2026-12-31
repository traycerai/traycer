import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import type { IpcMainInvokeEvent } from "electron";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type SelectionAuthoritySnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  DesktopStateEmailImport,
  DesktopStateImportReport,
  DesktopStateRecordValue,
  DesktopStateRoute,
  JsonValue,
} from "../../../ipc-contracts/desktop-state-types";
import type { DesktopAuthSessionSnapshot } from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import { bindDesktopAccountRetirement } from "../desktop-account-retirement";
import {
  DesktopStateAdmissions,
  type DesktopStateAdmissionSession,
} from "../desktop-state-admissions";
import {
  DesktopStateService,
  type DesktopStateAccountLoad,
  type DesktopStateAccountRecords,
} from "../desktop-state-service";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { landingStagingShown } from "../../windows/landing-staging-shown";
import { PerWindowState } from "../../windows/per-window-state";
import { LandingSendStore } from "../landing-send-store";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../undelivered-sends-store";
import {
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import {
  registerDesktopStateIpc,
  type DesktopStateIpcBridge,
} from "../../ipc/desktop-state-ipc";
import {
  registerLandingSendsIpc,
  type LandingSendsIpcBridge,
} from "../../ipc/landing-sends-ipc";
import { pendingLandingRunExpectation } from "../../ipc/pending-landing-run-match";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  holdFirstWrite,
  isStoreTemp,
  RecordingLogger,
  type HeldWrite,
  type TrackedFs,
  type WriteHold,
} from "./desktop-state-test-support";

vi.mock("../../app/logger", () => ({ log: { warn: () => undefined } }));

const START_MS = 1_735_689_600_000;
const OPEN_IMPORT_WAIT_MS = 2_000;
const RUN_KEY = "traycer-gui-app:composer-run-settings";
const PINS_KEY = "traycer-gui-app:surface-host-selection";
const RUN_FILE = "composer-run-settings";
const PINS_FILE = "surface-host-selection";
const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const EMAIL_E = "legacy@example.com";
const EMAIL_Y = "other@example.com";

const routes: readonly DesktopStateRoute[] = [
  {
    key: RUN_KEY,
    file: RUN_FILE,
    scope: "account",
    record: "persist",
    members: null,
  },
  {
    key: PINS_KEY,
    file: PINS_FILE,
    scope: "account",
    record: "persist",
    members: { kind: "surface-host-selection" },
  },
];

const accountRoutes = DESKTOP_STATE_ROUTES.filter(
  (route) => route.scope === "account",
);

interface Harness {
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
  readonly service: DesktopStateService;
}

interface RunWriteCase {
  readonly directory: string;
  run: Promise<void> | null;
  cleanup: (() => Promise<void>) | null;
}

function guardRunWrite(
  owner: RunWriteCase,
  signal: AbortSignal,
  control: FsControl,
  hold: WriteHold,
  fs: TrackedFs,
) {
  const state: {
    closed: boolean;
    held: HeldWrite | null;
    attempt: Promise<void> | null;
  } = {
    closed: false,
    held: null,
    attempt: null,
  };
  const aborted = Promise.withResolvers<{ kind: "aborted" }>();
  const release = (error: NodeJS.ErrnoException | null): void => {
    state.closed = true;
    control.hold = null;
    const held = state.held;
    state.held = null;
    held?.finish(error);
  };
  const onAbort = (): void => {
    release(null);
    aborted.resolve({ kind: "aborted" });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  const captured = hold.wait().then((held) => {
    if (state.closed) held.finish(null);
    else state.held = held;
    return { kind: "held" as const };
  });
  const cleanup = async (): Promise<void> => {
    release(null);
    if (owner.run !== null) await owner.run.catch(() => undefined);
    if (state.attempt !== null) await state.attempt.catch(() => undefined);
    await fs.settled();
    signal.removeEventListener("abort", onAbort);
  };
  owner.cleanup = cleanup;
  return {
    aborted: aborted.promise,
    finish: release,
    async wait(attempt: Promise<void>): Promise<void> {
      state.attempt = attempt;
      const rejected = attempt.then(
        () => new Promise<never>(() => {}),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      const result = await Promise.race([captured, rejected, aborted.promise]);
      if (result.kind === "held" && !state.closed) return;
      throw new Error(
        result.kind === "rejected"
          ? `run-settings attempt rejected: ${String(result.error)}`
          : "run-settings write was not captured before test abort",
      );
    },
  };
}

function startWithFs(
  directory: string,
  fs: TrackedFs,
  serviceRoutes: readonly DesktopStateRoute[],
): Harness {
  const clock = new FakeClock(START_MS);
  const service = new DesktopStateService({
    directory,
    routes: serviceRoutes,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  return { clock, fs, service };
}

function startWithRoutes(
  directory: string,
  control: FsControl,
  serviceRoutes: readonly DesktopStateRoute[],
): Harness {
  return startWithFs(directory, createTrackedFs(control), serviceRoutes);
}

function start(directory: string, control: FsControl): Harness {
  return startWithRoutes(directory, control, routes);
}

it("carries import and account evidence through an index rewrite and restart", async () => {
  const dir = requireDirectory();
  const importFile = join(dir, "import.json");
  const evidence = {
    draftImagesFrom: 1,
    legacyMarks: { sends: { generation: 2, state: "imported" } },
  };
  await writeFile(
    importFile,
    JSON.stringify({
      formatVersion: 1,
      body: [],
      clearGeneration: 3,
      clearCutoff: 3,
      recordCutoffs: {},
      clearFiles: [],
      ...evidence,
    }),
  );
  const { service } = start(dir, new FsControl());
  await service.load();
  await service.clear({ requestId: "first-clear" });
  await service.flush();

  const { service: reopened } = start(dir, new FsControl());
  await reopened.load();
  expect(reopened.clearFence()).toMatchObject({
    generation: 4,
    imagesFrom: evidence.draftImagesFrom,
  });
  await reopened.clear({ requestId: "second-clear" });
  await reopened.flush();
  const saved: unknown = JSON.parse(await readFile(importFile, "utf8"));
  expect(saved).toMatchObject({ clearGeneration: 5, ...evidence });
});

it("ignores legacy account evidence fields from an unreleased build", async () => {
  const dir = requireDirectory();
  await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, record("x-pick"));
  const importFile = join(dir, "import.json");
  await writeFile(
    importFile,
    JSON.stringify({
      formatVersion: 1,
      body: [],
      clearGeneration: 0,
      clearCutoff: 0,
      recordCutoffs: {},
      clearFiles: [],
      receiptsJudgedThrough: { obsolete: "not-a-number" },
      accountsProven: { through: "invalid", accounts: "invalid" },
      accountRetirements: "malformed-obsolete-value",
    }),
  );
  const { service } = start(dir, new FsControl());
  await service.load();
  await service.flush();

  expect(
    valueOf(await load(service, "x", ACCOUNT_A, scan({})), RUN_KEY),
  ).toEqual(record("x-pick"));
  const { service: reopened } = start(dir, new FsControl());
  await reopened.load();
  expect(
    valueOf(await load(reopened, "x-again", ACCOUNT_A, scan({})), RUN_KEY),
  ).toEqual(record("x-pick"));
});

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function emailRetireKey(key: string, email: string): string {
  return `${key}@email.${emailHash(email)}`;
}

function emailHash(email: string): string {
  return createHash("sha256").update(email, "utf8").digest("hex").slice(0, 16);
}

function accountPath(
  directory: string,
  file: string,
  accountId: string,
): string {
  return join(directory, `${file}.${accountHash(accountId)}.json`);
}

function record(label: string): DesktopStateRecordValue {
  const state: DesktopStateRecordValue = { label };
  return { version: 1, state };
}

function scan(
  values: Readonly<Record<string, string>>,
): DesktopStateImportReport {
  return { kind: "complete", values };
}

async function load(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
  importReport: DesktopStateImportReport,
): Promise<DesktopStateAccountRecords> {
  const request: DesktopStateAccountLoad = {
    requestId,
    accountId,
    importReport,
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  };
  const loaded = await service.loadAccount(request);
  if (loaded === null) throw new Error("loadAccount refused an admitted load");
  return loaded;
}

async function loadWithEmail(
  service: DesktopStateService,
  requestId: string,
  accountId: string,
  importReport: DesktopStateImportReport,
  emailImport: DesktopStateEmailImport,
): Promise<DesktopStateAccountRecords> {
  const loaded = await service.loadAccount({
    requestId,
    accountId,
    importReport,
    emailImport,
    admit: () => true,
    stillAdmitted: () => true,
  });
  if (loaded === null) throw new Error("loadAccount refused an admitted load");
  return loaded;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") return Object.values(value).every(isJsonValue);
  return false;
}

async function readBody(path: string): Promise<JsonValue> {
  const raw = await readFile(path, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("body" in parsed)) {
    throw new Error(`store file is not an envelope: ${path}`);
  }
  const body = parsed.body;
  if (!isJsonValue(body))
    throw new Error(`store file body is not JSON: ${path}`);
  return body;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function retiredList(directory: string): Promise<readonly string[]> {
  const body = await readBody(join(directory, "import.json"));
  if (!Array.isArray(body)) throw new Error("import.json body is not a list");
  const keys: string[] = [];
  for (const entry of body) {
    if (typeof entry !== "string") {
      throw new Error("import.json body is not a list of keys");
    }
    keys.push(entry);
  }
  return keys;
}

async function directoryHasText(
  directory: string,
  needle: string,
): Promise<boolean> {
  const names = await readdir(directory);
  for (const name of names) {
    const text = await readFile(join(directory, name), "utf8");
    if (text.includes(needle)) return true;
  }
  return false;
}

function valueOf(
  loaded: DesktopStateAccountRecords,
  key: string,
): DesktopStateRecordValue | null {
  const found = Object.hasOwn(loaded.records, key)
    ? loaded.records[key]
    : undefined;
  if (found === undefined) {
    throw new Error(`loadAccount left ${key} out of records and local storage`);
  }
  return found.value;
}

function transientIoError(): NodeJS.ErrnoException {
  return Object.assign(new Error("transient filesystem error"), {
    code: "EIO",
  });
}

async function seedAccountPicks(directory: string): Promise<void> {
  const seed = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await seed.service.load();
  for (const route of accountRoutes) {
    await seed.service.setItem({
      requestId: `seed-${route.key}`,
      id: { key: route.key, accountId: ACCOUNT_A },
      value: record(`on-disk-${route.key}`),
    });
  }
  await seed.service.flush();
}

async function seedAccountRecord(
  directory: string,
  accountId: string,
  key: string,
  value: DesktopStateRecordValue,
): Promise<void> {
  const seed = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await seed.service.load();
  await seed.service.setItem({
    requestId: "seed-account-record",
    id: { key, accountId },
    value,
  });
  await seed.service.flush();
}

async function seedLandingRunSettings(
  directory: string,
  retiredDraftId: string,
): Promise<void> {
  const seed = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await seed.service.load();
  for (const [accountId, prefix] of [
    [ACCOUNT_A, "a"],
    [ACCOUNT_B, "b"],
  ] as const) {
    await seed.service.setItem({
      requestId: `seed-run-settings-${prefix}`,
      id: { key: RUN_KEY, accountId },
      value: {
        version: 2,
        state: {
          landingRunSettingsByDraftId: {
            [retiredDraftId]: {
              settings: {
                ultracode: false,
                harnessId: "codex",
                model: `${prefix}-retired`,
                permissionMode: "supervised",
                reasoningEffort: "medium",
                serviceTier: null,
                agentMode: "regular",
                profileId: null,
              },
              followsDefault: false,
            },
            retained: {
              settings: {
                ultracode: false,
                harnessId: "codex",
                model: `${prefix}-retained`,
                permissionMode: "supervised",
                reasoningEffort: "medium",
                serviceTier: null,
                agentMode: "regular",
                profileId: null,
              },
              followsDefault: false,
            },
          },
        },
      },
    });
  }
  await seed.service.flush();
  await seed.fs.settled();
}

interface AccountLandingWindow {
  readonly store: DesktopStateStore;
  readonly windows: PerWindowState;
  readonly session: DesktopAuthSession;
  readonly admissions: DesktopStateAdmissions;
  readonly stopAccounts: () => void;
}

async function bindAccountLandingWindow(
  directory: string,
  service: DesktopStateService,
  accountId: string,
): Promise<AccountLandingWindow> {
  const store = new DesktopStateStore({
    filePath: join(directory, "desktop-windows.json"),
    logger: new RecordingLogger(),
  });
  await store.load();
  store.bindClearFence(service);
  const session = new DesktopAuthSession();
  session.setVerified(
    {
      status: "signed-in",
      token: `synthetic-token-${accountId}`,
      profile: {
        userId: accountId,
        userName: `Synthetic ${accountId}`,
        email: "synthetic account fixture",
      },
      credentialVersion: 0,
    },
    session.beginSet(),
  );
  const admissions = new DesktopStateAdmissions(session);
  const windows = new PerWindowState(store);
  const stopAccounts = windows.followAccounts(admissions);
  const admission = admissions.current();
  if (
    !admissions.bind(
      "landing-window",
      admission.admissionId,
      accountId,
      admission.clearRevision ?? 0,
    ) ||
    !(await windows.bindLandingAccount(
      "landing-window",
      accountId,
      admission.admissionId,
    ))
  ) {
    stopAccounts();
    admissions.dispose();
    throw new Error("synthetic account window binding failed");
  }
  return { store, windows, session, admissions, stopAccounts };
}

async function retireAccountLandingPick(
  window: AccountLandingWindow,
  draftId: string,
): Promise<void> {
  const admission = window.admissions.current();
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  await window.windows.update("landing-window", {
    landingAdmissionId: writeAdmissionId,
    landingDrafts: [
      {
        id: draftId,
        content: { type: "doc", content: [] },
        selection: null,
        lastTouchedAt: START_MS,
        settings: null,
        workspace: null,
        closed: false,
      },
    ],
    activeLandingDraftId: draftId,
    activeRoute: `/draft/${draftId}`,
  });
  await window.windows.update("landing-window", {
    landingAdmissionId: writeAdmissionId,
    landingDraftEdits: [{ kind: "remove", draftId, ownershipEpoch: null }],
    landingLineageEdits: [{ kind: "retire", draftId }],
    activeLandingDraftId: null,
    activeRoute: null,
  });
  await window.store.flush();
}

function serviceHoldingSettingsReread(
  directory: string,
  accountId: string,
): {
  readonly harness: Harness;
  readonly readStarted: Promise<void>;
  readonly releaseRead: () => void;
} {
  const fs = createTrackedFs(new FsControl());
  const readFile = fs.readFile;
  const heldPath = accountPath(directory, RUN_FILE, accountId);
  const readStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let attempts = 0;
  fs.readFile = async (path) => {
    if (path === heldPath) {
      attempts += 1;
      if (attempts === 1) throw transientIoError();
      if (attempts === 2) {
        readStarted.resolve();
        await release.promise;
      }
    }
    return readFile(path);
  };
  return {
    harness: startWithFs(directory, fs, DESKTOP_STATE_ROUTES),
    readStarted: readStarted.promise,
    releaseRead: () => release.resolve(),
  };
}

function expectAccountPicksAbsent(loaded: DesktopStateAccountRecords): void {
  expect(accountRoutes).toHaveLength(7);
  for (const route of accountRoutes) {
    expect(valueOf(loaded, route.key)).toBeNull();
  }
}

async function loadFreshAccount(
  directory: string,
): Promise<DesktopStateAccountRecords> {
  const fresh = startWithRoutes(
    directory,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await fresh.service.load();
  return load(fresh.service, "fresh-account-a", ACCOUNT_A, scan({}));
}

let directory: string | null = null;
let activeRunCase: RunWriteCase | null = null;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-desktop-state-account-"));
});

afterEach(async () => {
  const caseDirectory = directory;
  const owner = activeRunCase;
  directory = null;
  activeRunCase = null;
  if (owner !== null) {
    const cleanup = owner.cleanup;
    if (cleanup !== null) await cleanup();
    else {
      if (owner.run !== null) await owner.run.catch(() => undefined);
      if (owner.cleanup !== null) await owner.cleanup();
    }
  }
  const path = owner?.directory ?? caseDirectory;
  if (path !== null) await rm(path, { recursive: true, force: true });
});

function requireDirectory(): string {
  if (directory === null) throw new Error("temp directory was not created");
  return directory;
}

describe("account records", () => {
  it("leaves the harness memory file untouched when a later pick remembers the same model and effort", async () => {
    const dir = requireDirectory();
    const file = "composer-harness-memory";
    const disk = createTrackedFs(new FsControl());
    let writes = 0;
    const { service } = startWithFs(
      dir,
      {
        ...disk,
        async writeFile(path, data) {
          if (isStoreTemp(path, file)) writes += 1;
          await disk.writeFile(path, data);
        },
      },
      accountRoutes,
    );
    await service.load();
    await load(service, "empty-scan", ACCOUNT_A, scan({}));
    const remember = (updatedAt: number, reasoningEffort: string) =>
      service.setItem({
        requestId: `remember-${updatedAt}`,
        id: {
          key: "traycer-gui-app:composer-harness-memory",
          accountId: ACCOUNT_A,
        },
        edit: {
          version: 3,
          fields: [],
          operation: {
            kind: "harness-model",
            hostId: "host-a",
            updatedAt,
            settings: {
              harnessId: "claude",
              model: "sonnet",
              permissionMode: "auto_accept_edits",
              reasoningEffort,
              serviceTier: null,
              agentMode: "regular",
              profileId: null,
              ultracode: false,
            },
          },
        },
      });
    await remember(100, "medium");
    await service.flush();
    const path = accountPath(dir, file, ACCOUNT_A);
    const saved = await readFile(path);
    const before = writes;

    expect((await remember(200, "medium")).outcome).toBe("unchanged");
    await service.flush();
    expect(writes).toBe(before);
    expect(await readFile(path)).toEqual(saved);

    expect((await remember(300, "high")).outcome).toBe("applied");
    await service.flush();
    expect(await readFile(path, "utf8")).toContain('"updatedAt": 300');
  });

  it("retires all account records before a fresh service reopens them", async () => {
    const dir = requireDirectory();
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    await service.setItem({
      requestId: "write-before-retire",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: record("before-retire"),
    });
    await clockAdvance(clock, fs);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await clockAdvance(clock, fs);

    const reopened = start(dir, new FsControl());
    await reopened.service.load();
    const loaded = await load(
      reopened.service,
      "reopen-after-retire",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
  });

  it("keeps each overlapping sign-out email fenced until its cleanup succeeds", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    let cleanupCalls = 0;
    let secondCleanupAllowed = false;
    service.onAccountRetirementCleanup(async () => {
      cleanupCalls += 1;
      if (cleanupCalls === 1 || (cleanupCalls >= 3 && !secondCleanupAllowed)) {
        throw transientIoError();
      }
    });

    await service.retireAccount({
      requestId: "remove-a-old-email",
      accountId: ACCOUNT_A,
      legacyEmail: EMAIL_E,
      accepted: () => undefined,
    });
    await service.retireAccount({
      requestId: "remove-a-current-email",
      accountId: ACCOUNT_A,
      legacyEmail: EMAIL_Y,
      accepted: () => undefined,
    });

    expect(cleanupCalls).toBe(3);
    expect(service.accountChoiceRetirementCutoff(ACCOUNT_A)).toBeNull();
    expect(service.stagingCutoffs()?.pendingAccounts).toContain(
      accountHash(ACCOUNT_A),
    );
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_Y),
    );

    const currentEmail = await loadWithEmail(
      service,
      "current-email-stays-fenced",
      ACCOUNT_B,
      scan({}),
      { email: EMAIL_Y, values: { [RUN_KEY]: JSON.stringify(record("y")) } },
    );
    expect(valueOf(currentEmail, RUN_KEY)).toBeNull();
    expect(currentEmail.retiredEmailKeys).not.toContain(RUN_KEY);
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_Y),
    );

    secondCleanupAllowed = true;
    await service.flush();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_Y));
    expect(service.accountChoiceRetirementCutoff(ACCOUNT_A)).not.toBeNull();
    expect(service.stagingCutoffs()?.pendingAccounts).toBeUndefined();
  });

  it("lets a proven Clear cover a pending account cleanup and release its email fence", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    let cleanupCalls = 0;
    let cleanupAvailable = false;
    service.onAccountRetirementCleanup(async () => {
      cleanupCalls += 1;
      if (!cleanupAvailable) throw transientIoError();
    });

    await service.retireAccount({
      requestId: "remove-a-before-clear",
      accountId: ACCOUNT_A,
      legacyEmail: EMAIL_E,
      accepted: () => undefined,
    });
    expect(service.stagingCutoffs()?.pendingAccounts).toContain(
      accountHash(ACCOUNT_A),
    );
    expect(service.accountChoiceRetirementCutoff(ACCOUNT_A)).toBeNull();

    cleanupAvailable = true;
    await service.clear({ requestId: "clear-covers-account-cleanup" });

    expect(cleanupCalls).toBe(2);
    expect(service.stagingCutoffs()?.pendingAccounts).toBeUndefined();
    expect(service.stagingCutoffs()?.global).toBeGreaterThan(0);
    expect(service.accountChoiceRetirementCutoff(ACCOUNT_A)).not.toBeNull();
    // Cover retires `@*` only. A scoped-delete fallback also writes this key.
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );

    await service.flush();
  });

  it("unlinks a transient read-error account file on retirement, and a later write starts a new record", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const blockedPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await fileExists(blockedPath)).toBe(true);

    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    let failRead = true;
    fs.readFile = async (path) => {
      if (failRead && path === blockedPath) {
        failRead = false;
        throw transientIoError();
      }
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    expect(failRead).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-read-error-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }

    // The cutoff made the unread file moot: a write after it is a new record.
    const written = record("same-launch-write");
    await service.setItem({
      requestId: "write-after-retirement",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: written,
    });
    await service.flush();
    const fresh = await loadFreshAccount(dir);
    for (const route of accountRoutes) {
      expect(valueOf(fresh, route.key)).toEqual(
        route.key === RUN_KEY ? written : null,
      );
    }
  });

  it("unlinks undiscovered account files after the folder becomes listable", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);

    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    let failListing = true;
    fs.readdir = async (path) => {
      if (failListing) {
        failListing = false;
        throw transientIoError();
      }
      return readdir(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    expect(failListing).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-undiscovered-a",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();

    const fresh = await loadFreshAccount(dir);
    expectAccountPicksAbsent(fresh);
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }
  });

  it("keeps surviving legacy values retired after a blocked ledger recovers", async () => {
    const dir = requireDirectory();
    for (const route of accountRoutes) {
      await writeFile(
        accountPath(dir, route.file, ACCOUNT_A),
        `${JSON.stringify(
          { formatVersion: 1, body: record(`on-disk-${route.key}`) },
          null,
          2,
        )}\n`,
        "utf8",
      );
    }
    const legacyValues: Record<string, string> = {};
    for (const route of accountRoutes) {
      legacyValues[route.key] = JSON.stringify(record(`legacy-${route.key}`));
    }
    const legacyReport = scan(legacyValues);

    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    const readFile = fs.readFile;
    let folderUnavailable = true;
    let ledgerUnavailable = true;
    fs.readdir = async (path) => {
      if (folderUnavailable) throw transientIoError();
      return readdir(path);
    };
    fs.readFile = async (path) => {
      if (ledgerUnavailable && basename(path) === "import.json") {
        throw transientIoError();
      }
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a-with-blocked-ledger",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(true);

    folderUnavailable = false;
    ledgerUnavailable = false;
    await service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining(
        accountRoutes.map((route) => `${route.key}@${accountHash(ACCOUNT_A)}`),
      ),
    );
    for (const route of accountRoutes) {
      expect(await fileExists(accountPath(dir, route.file, ACCOUNT_A))).toBe(
        false,
      );
    }

    const fresh = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await fresh.service.load();
    const loaded = await load(
      fresh.service,
      "fresh-a-with-surviving-legacy-bucket",
      ACCOUNT_A,
      legacyReport,
    );
    expectAccountPicksAbsent(loaded);
  });

  it("imports an account's own bucket into its file", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("own-bucket");

    const loaded = await load(
      service,
      "load-own",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
    expect(loaded.retiredKeys).toEqual([RUN_KEY]);
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(own);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_A))).toBe(
      false,
    );

    const reopened = start(dir, new FsControl());
    await reopened.service.load();
    const reopenedRecord = await load(
      reopened.service,
      "reopen-imported",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopenedRecord, RUN_KEY)).toEqual(own);
  });

  it("imports a legacy account bucket after an unmarked degraded-launch write", async () => {
    const dir = requireDirectory();
    const first = start(dir, new FsControl());
    await first.service.load();
    const failed = await load(first.service, "launch-one-failed", ACCOUNT_A, {
      kind: "failed",
    });
    expect(valueOf(failed, RUN_KEY)).toBeNull();

    const firstWrite = record("degraded-launch-write");
    await first.service.setItem({
      requestId: "launch-one-write",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: firstWrite,
    });
    await first.service.flush();
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const firstEnvelope = await readFile(path, "utf8");
    expect(firstEnvelope).not.toContain('"imported": true');
    expect(await readBody(path)).toEqual(firstWrite);

    const legacy = record("legacy-account-bucket");
    const second = start(dir, new FsControl());
    await second.service.load();
    const admissionReached = Promise.withResolvers<void>();
    const importing = second.service.loadAccount({
      requestId: "launch-two-import",
      accountId: ACCOUNT_A,
      importReport: scan({ [RUN_KEY]: JSON.stringify(legacy) }),
      emailImport: null,
      admit: () => {
        admissionReached.resolve();
        return true;
      },
      stillAdmitted: () => true,
    });
    await admissionReached.promise;
    await second.service.flush();
    second.clock.advance(OPEN_IMPORT_WAIT_MS);
    const imported = await importing;
    if (imported === null)
      throw new Error("launch two account load was refused");
    expect(valueOf(imported, RUN_KEY)).toEqual(legacy);
    const secondEnvelope = await readFile(path, "utf8");
    expect(secondEnvelope).toContain('"imported": true');
    expect(imported.retiredKeys).toContain(RUN_KEY);
    expect(await readBody(path)).toEqual(legacy);

    const third = start(dir, new FsControl());
    await third.service.load();
    const reopened = await load(
      third.service,
      "launch-three-reopen",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(legacy) }),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(legacy);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
    const thirdEnvelope = await readFile(path, "utf8");
    expect(thirdEnvelope).toContain('"imported": true');
    expect(await readBody(path)).toEqual(legacy);
  });

  it("keeps an unmarked account file ahead of an email bucket across three launches", async () => {
    const dir = requireDirectory();
    const edit = record("account-file-edit");
    const emailValue = record("email-bucket");
    const first = start(dir, new FsControl());
    await first.service.load();
    await load(first.service, "inverse-launch-one", ACCOUNT_A, scan({}));
    await first.service.setItem({
      requestId: "inverse-launch-one-edit",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await first.service.flush();

    const second = start(dir, new FsControl());
    await second.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const secondLoad = await loadWithEmail(
      second.service,
      "inverse-launch-two",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(valueOf(secondLoad, RUN_KEY)).toEqual(edit);
    expect(await readBody(path)).toEqual(edit);
    await second.service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );
    const decided = await loadWithEmail(
      second.service,
      "inverse-email-decision",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(decided, RUN_KEY)).toEqual(edit);
    expect(decided.retiredEmailKeys).toContain(RUN_KEY);

    const third = start(dir, new FsControl());
    await third.service.load();
    const reopened = await loadWithEmail(
      third.service,
      "inverse-launch-three",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(await readBody(path)).toEqual(edit);
    expect(reopened.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("imports an email-named bucket into a missing account file and retires both keys", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const emailValue = record("email-only");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };

    const loaded = await loadWithEmail(
      service,
      "email-only-import",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );

    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(valueOf(loaded, RUN_KEY)).toEqual(emailValue);
    expect((await readFile(path, "utf8")).includes('"imported": true')).toBe(
      true,
    );
    expect(await readBody(path)).toEqual(emailValue);
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("declines the email bucket when the account's own bucket wins", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("canonical-wins");
    const emailValue = record("email-loses");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const loaded = await loadWithEmail(
      service,
      "canonical-email-precedence",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport,
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(own);
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
    expect(await retiredList(dir)).toContain(
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
    );
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const other = await loadWithEmail(
      service,
      "email-declined-for-account-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(other, RUN_KEY)).toBeNull();
  });

  it("reports an email decline only after its ledger write commits", async () => {
    const dir = requireDirectory();
    const edit = record("existing-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const first = start(dir, control);
    await first.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("email-value")) },
    };
    const pending = loadWithEmail(
      first.service,
      "held-email-decline",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    const beforeDurable = await pending;
    expect(valueOf(beforeDurable, RUN_KEY)).toEqual(edit);
    expect(beforeDurable.retiredEmailKeys).not.toContain(RUN_KEY);

    const second = start(dir, new FsControl());
    await second.service.load();
    const afterFreshDecline = await loadWithEmail(
      second.service,
      "fresh-email-decline",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(afterFreshDecline, RUN_KEY)).toEqual(edit);
    expect(afterFreshDecline.retiredEmailKeys).toContain(RUN_KEY);

    held.finish(transientIoError());
    await first.fs.settled();
  });

  it("lets an email report find an existing file after the renderer stopped before deciding it", async () => {
    const dir = requireDirectory();
    const existing = record("renderer-stopped");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, existing);
    const interrupted = start(dir, new FsControl());
    await interrupted.service.load();

    const later = start(dir, new FsControl());
    await later.service.load();
    const loaded = await loadWithEmail(
      later.service,
      "email-after-stopped-renderer",
      ACCOUNT_A,
      scan({}),
      {
        email: EMAIL_E,
        values: { [RUN_KEY]: JSON.stringify(record("too-late-email")) },
      },
    );

    expect(valueOf(loaded, RUN_KEY)).toEqual(existing);
    expect(await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A))).toEqual(
      existing,
    );
    expect(loaded.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("holds an email import against a sibling until its account file commits", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("shared-email")) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-import-account-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    let failWrites = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (
        failWrites &&
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    held.finish(transientIoError());
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const first = await firstLoad;
    expect(valueOf(first, RUN_KEY)).toEqual(record("shared-email"));

    const sibling = await loadWithEmail(
      service,
      "email-import-account-b-before-commit",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(sibling, RUN_KEY)).toBeNull();
    expect(sibling.retiredEmailKeys).not.toContain(RUN_KEY);

    failWrites = false;
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const siblingAfterCommit = await loadWithEmail(
      fresh.service,
      "email-import-account-b-after-commit",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    const ownerAfterCommit = await loadWithEmail(
      fresh.service,
      "email-import-account-a-after-commit",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(siblingAfterCommit, RUN_KEY)).toBeNull();
    expect(valueOf(ownerAfterCommit, RUN_KEY)).toEqual(record("shared-email"));
    expect(ownerAfterCommit.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("declines the account's email bucket despite a blocked ledger and B opening first", async () => {
    const dir = requireDirectory();
    const edit = record("known-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    let ledgerUnavailable = true;
    fs.readFile = async (path) => {
      if (ledgerUnavailable && basename(path) === "import.json") {
        throw transientIoError();
      }
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const emailImport = {
      email: EMAIL_E,
      values: {
        [RUN_KEY]: JSON.stringify(record("email-for-file")),
        [PINS_KEY]: JSON.stringify(record("email-for-missing-file")),
      },
    };
    const blocked = await loadWithEmail(
      service,
      "blocked-email-decision",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(record("a-legacy-own")) }),
      emailImport,
    );
    ledgerUnavailable = false;
    await service.retireAccount({
      requestId: "recover-through-retirement",
      accountId: "another-account",
      accepted: () => undefined,
    });
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "other-account-first-after-recovery",
      ACCOUNT_B,
      scan({}),
      { email: EMAIL_E, values: { [RUN_KEY]: emailImport.values[RUN_KEY] } },
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    expect(valueOf(blocked, RUN_KEY)).toBeNull();
    expect(valueOf(blocked, PINS_KEY)).toBeNull();
    expect(blocked.retiredEmailKeys).toEqual([]);
    const retired = await retiredList(dir);
    expect(retired).toContain(`${RUN_KEY}@${accountHash(ACCOUNT_A)}`);
    expect(retired).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
    expect(retired).toContain(emailRetireKey(PINS_KEY, EMAIL_E));

    const reopened = await loadWithEmail(
      fresh.service,
      "blocked-email-reopen",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(valueOf(reopened, PINS_KEY)).toEqual(
      record("email-for-missing-file"),
    );
    expect(reopened.retiredEmailKeys).toEqual([RUN_KEY, PINS_KEY]);
  });

  it("reports email declines only after a failed ledger write retries", async () => {
    const dir = requireDirectory();
    const edit = record("ledger-write-file");
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, edit);
    const fs = createTrackedFs(new FsControl());
    let ledgerWriteFailed = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (ledgerWriteFailed && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const first = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await first.service.load();
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(record("email-decline")) },
    };
    const beforeRetry = await loadWithEmail(
      first.service,
      "email-decline-write-fails",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(beforeRetry, RUN_KEY)).toEqual(edit);
    expect(beforeRetry.retiredEmailKeys).toEqual([]);

    const second = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await second.service.load();
    const freshBeforeRetry = await loadWithEmail(
      second.service,
      "email-decline-fresh-before-retry",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(freshBeforeRetry, RUN_KEY)).toEqual(edit);
    expect(freshBeforeRetry.retiredEmailKeys).toEqual([]);

    ledgerWriteFailed = false;
    second.clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));
    const third = start(dir, new FsControl());
    await third.service.load();
    const afterRetry = await loadWithEmail(
      third.service,
      "email-decline-after-retry",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(afterRetry, RUN_KEY)).toEqual(edit);
    expect(afterRetry.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("reads account files and email buckets by name when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    const missingDir = join(dir, "email-file-missing");
    const missingFs = createTrackedFs(new FsControl());
    missingFs.readdir = async () => {
      throw transientIoError();
    };
    const missingService = startWithFs(
      missingDir,
      missingFs,
      DESKTOP_STATE_ROUTES,
    );
    await missingService.service.load();
    const emailValue = record("undiscovered-email");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const imported = await loadWithEmail(
      missingService.service,
      "email-with-undiscovered-folder-and-no-file",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(imported, RUN_KEY)).toEqual(emailValue);
    expect(imported.retiredEmailKeys).toContain(RUN_KEY);
    expect(
      await readBody(accountPath(missingDir, RUN_FILE, ACCOUNT_A)),
    ).toEqual(emailValue);

    const existingDir = join(dir, "email-file-present");
    const accountValue = record("undiscovered-account-file");
    await seedAccountRecord(existingDir, ACCOUNT_A, RUN_KEY, accountValue);
    const existingFs = createTrackedFs(new FsControl());
    existingFs.readdir = async () => {
      throw transientIoError();
    };
    const existingService = startWithFs(
      existingDir,
      existingFs,
      DESKTOP_STATE_ROUTES,
    );
    await existingService.service.load();
    const declined = await loadWithEmail(
      existingService.service,
      "email-with-undiscovered-folder-and-file",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(declined, RUN_KEY)).toEqual(accountValue);
    expect(declined.retiredEmailKeys).toContain(RUN_KEY);
    expect(
      await readBody(accountPath(existingDir, RUN_FILE, ACCOUNT_A)),
    ).toEqual(accountValue);
  });

  it("reads an account's files by name when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    const first = createTrackedFs(new FsControl());
    let failLedgerWrites = true;
    const firstWriteFile = first.writeFile;
    first.writeFile = async (path, data) => {
      if (failLedgerWrites && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      return firstWriteFile(path, data);
    };
    const launchOne = startWithFs(dir, first, DESKTOP_STATE_ROUTES);
    await launchOne.service.load();
    const importedValue = record("marked-before-unlisted-launch");
    const importing = load(
      launchOne.service,
      "unlisted-run-import-launch-one",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(importedValue) }),
    );
    await first.settled();
    launchOne.clock.advance(OPEN_IMPORT_WAIT_MS);
    await first.settled();
    const marked = await importing;
    expect(valueOf(marked, RUN_KEY)).toEqual(importedValue);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const pinsPath = accountPath(dir, PINS_FILE, ACCOUNT_A);
    expect(await readFile(runPath, "utf8")).toContain('"imported": true');
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    const pinsValue = record("pins-before-unlisted-launch");
    await launchOne.service.setItem({
      requestId: "unlisted-pins-launch-one",
      id: { key: PINS_KEY, accountId: ACCOUNT_A },
      value: pinsValue,
    });
    await clockAdvance(launchOne.clock, first);
    expect(await readBody(pinsPath)).toEqual(pinsValue);
    failLedgerWrites = false;

    const secondFs = createTrackedFs(new FsControl());
    const readdir = secondFs.readdir;
    let failListing = true;
    secondFs.readdir = async (path) => {
      if (failListing) {
        failListing = false;
        throw transientIoError();
      }
      return readdir(path);
    };
    const launchTwo = startWithFs(dir, secondFs, DESKTOP_STATE_ROUTES);
    await launchTwo.service.load();
    const loaded = await load(
      launchTwo.service,
      "unlisted-run-load-launch-two",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toEqual(importedValue);
    expect(valueOf(loaded, PINS_KEY)).toEqual(pinsValue);
    expect(await retiredList(dir)).toContain(
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
    );

    const edit = record("edit-while-folder-unlisted");
    await launchTwo.service.setItem({
      requestId: "unlisted-run-edit-launch-two",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await clockAdvance(launchTwo.clock, secondFs);
    expect(await readBody(runPath)).toEqual(edit);

    const launchThree = start(dir, new FsControl());
    await launchThree.service.load();
    const reopened = await load(
      launchThree.service,
      "unlisted-run-load-launch-three",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(edit);
    expect(valueOf(reopened, PINS_KEY)).toEqual(pinsValue);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
    expect(await readBody(runPath)).toEqual(edit);
  });

  it("waits for a held by-name account read past the open import budget", async () => {
    const dir = requireDirectory();
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, record("saved-run"));
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    const readFile = fs.readFile;
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    fs.readdir = async () => {
      throw transientIoError();
    };
    fs.readFile = async (path) => {
      if (path === runPath) {
        readStarted.resolve();
        await releaseRead.promise;
      }
      return readFile(path);
    };
    const first = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    const schedule = first.clock.schedule.bind(first.clock);
    first.clock.schedule = (delayMs, callback) => {
      const timer = schedule(delayMs, callback);
      if (
        first.clock.now() >= START_MS + OPEN_IMPORT_WAIT_MS &&
        delayMs === 0
      ) {
        first.clock.advance(0);
      }
      return timer;
    };
    await first.service.load();
    const loading = load(
      first.service,
      "held-unlisted-run",
      ACCOUNT_A,
      scan({}),
    );
    await readStarted.promise;
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    first.clock.advance(0);
    releaseRead.resolve();

    const answer = await loading;
    expect(valueOf(answer, RUN_KEY)).toEqual(record("saved-run"));

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const reopened = await load(
      fresh.service,
      "reopen-unlisted-run",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(record("saved-run"));
  });

  it("answers an unlisted marked account read while its recovered ledger write is held", async () => {
    const dir = requireDirectory();
    const seed = start(dir, new FsControl());
    await seed.service.load();
    const saved = record("marked-account-with-lost-ledger");
    await load(
      seed.service,
      "seed-marked-account-with-lost-ledger",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(saved) }),
    );
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(runPath, "utf8")).toContain('"imported": true');
    await seed.service.flush();
    await rm(join(dir, "import.json"), { force: true });

    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const fs = createTrackedFs(control);
    fs.readdir = async () => {
      throw transientIoError();
    };
    const unlisted = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    const serviceBudgetScheduled = Promise.withResolvers<void>();
    const schedule = unlisted.clock.schedule.bind(unlisted.clock);
    let observedServiceBudget = false;
    unlisted.clock.schedule = (delayMs, callback) => {
      const timer = schedule(delayMs, callback);
      if (!observedServiceBudget && delayMs === OPEN_IMPORT_WAIT_MS) {
        observedServiceBudget = true;
        serviceBudgetScheduled.resolve();
      }
      return timer;
    };
    await unlisted.service.load();
    const loading = load(
      unlisted.service,
      "load-marked-account-with-held-ledger",
      ACCOUNT_A,
      scan({}),
    );
    const held = await hold.wait();
    const fallback = Promise.withResolvers<void>();
    schedule(OPEN_IMPORT_WAIT_MS + 1, () => fallback.resolve());
    unlisted.clock.advance(OPEN_IMPORT_WAIT_MS + 1);
    const returnedWithinBudget = await Promise.race([
      serviceBudgetScheduled.promise.then(() => true),
      fallback.promise.then(() => false),
    ]);
    if (!returnedWithinBudget) {
      held.finish(null);
      expect(returnedWithinBudget).toBe(true);
      return;
    }
    const answered = await loading;
    expect(valueOf(answered, RUN_KEY)).toEqual(saved);

    held.finish(null);
    await unlisted.service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const reopened = await load(
      fresh.service,
      "reopen-marked-account-with-held-ledger",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(saved);
    expect(reopened.retiredKeys).toContain(RUN_KEY);
  });

  it("keeps an unreadable account file blocked when the folder cannot be listed", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const originalRun = await readBody(runPath);
    const fs = createTrackedFs(new FsControl());
    const readFile = fs.readFile;
    const readdir = fs.readdir;
    fs.readdir = async () => {
      throw transientIoError();
    };
    fs.readFile = async (path) => {
      if (path === runPath) throw transientIoError();
      return readFile(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const loaded = await load(
      service,
      "unlisted-run-read-error",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toEqual(record(`on-disk-${PINS_KEY}`));

    const edit = record("blocked-unlisted-edit");
    await service.setItem({
      requestId: "blocked-unlisted-run-edit",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: edit,
    });
    await service.flush();
    expect(await readBody(runPath)).toEqual(originalRun);
  });

  it("imports an account bucket for a missing file under an unlisted folder", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    fs.readdir = async () => {
      throw transientIoError();
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const ownValue = record("unlisted-folder-own-bucket");
    const loaded = await load(
      service,
      "unlisted-folder-missing-file-import",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(ownValue) }),
    );
    expect(valueOf(loaded, RUN_KEY)).toEqual(ownValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readBody(path)).toEqual(ownValue);
    expect(await readFile(path, "utf8")).toContain('"imported": true');
  });

  it("holds an unlisted account's pre-clear file while unlink is owed", async () => {
    const dir = requireDirectory();
    await seedAccountPicks(dir);
    const runPath = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const fs = createTrackedFs(new FsControl());
    const readdir = fs.readdir;
    let failListing = true;
    fs.readdir = async (path) => {
      if (failListing) {
        failListing = false;
        throw transientIoError();
      }
      return readdir(path);
    };
    let failUnlink = true;
    const unlink = fs.unlink;
    fs.unlink = async (path) => {
      if (failUnlink && path === runPath) throw transientIoError();
      await unlink(path);
    };
    const { service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    await expect(
      service.clear({ requestId: "unlisted-clear-sweep" }),
    ).resolves.toMatchObject({ requestId: "unlisted-clear-sweep" });
    expect(await fileExists(runPath)).toBe(true);

    const whileOwed = await load(
      service,
      "unlisted-load-during-clear-sweep",
      ACCOUNT_A,
      { kind: "failed" },
    );
    expect(valueOf(whileOwed, RUN_KEY)).toBeNull();

    failUnlink = false;
    await service.flush();
    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const afterSweep = await load(
      fresh.service,
      "unlisted-load-after-clear-sweep",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(afterSweep, RUN_KEY)).toBeNull();
    expect(await fileExists(runPath)).toBe(false);
  });

  it("rebuilds an email source's retirement from the imported file after a lost ledger write", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, "import"));
    const first = start(dir, control);
    await first.service.load();
    const emailValue = record("email-owned-by-a");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const importing = loadWithEmail(
      first.service,
      "email-source-lost-ledger-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    const held = await hold.wait();
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    first.clock.advance(OPEN_IMPORT_WAIT_MS);
    const answer = await importing;
    expect(valueOf(answer, RUN_KEY)).toEqual(emailValue);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    held.finish(transientIoError());
    await first.fs.settled();

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-source-rebuilt-before-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    await fresh.service.flush();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const a = await loadWithEmail(
      fresh.service,
      "email-source-rebuilt-a",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(a, RUN_KEY)).toEqual(emailValue);
  });

  it("imports an email source learned after an empty scan, and after a blocked ledger recovers", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const emailValue = record("email-learned-later");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    await load(service, "email-source-empty-first", ACCOUNT_A, scan({}));
    const loadedLater = await loadWithEmail(
      service,
      "email-source-second-scan",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(loadedLater, RUN_KEY)).toEqual(emailValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(path, "utf8")).toContain('"imported": true');
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    await service.flush();
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_E),
      ]),
    );

    const blockedDir = join(dir, "blocked-ledger");
    const blockedFs = createTrackedFs(new FsControl());
    const readOriginal = blockedFs.readFile;
    let ledgerUnavailable = true;
    blockedFs.readFile = async (file) => {
      if (ledgerUnavailable && basename(file) === "import.json") {
        throw transientIoError();
      }
      return readOriginal(file);
    };
    const blocked = startWithFs(blockedDir, blockedFs, DESKTOP_STATE_ROUTES);
    await blocked.service.load();
    await load(
      blocked.service,
      "email-blocked-empty-first",
      ACCOUNT_A,
      scan({}),
    );
    const leftUndecided = await loadWithEmail(
      blocked.service,
      "email-blocked-second-scan",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(leftUndecided, RUN_KEY)).toBeNull();
    expect(leftUndecided.retiredEmailKeys).toEqual([]);
    expect(await fileExists(join(blockedDir, "import.json"))).toBe(false);

    ledgerUnavailable = false;
    const recovered = start(blockedDir, new FsControl());
    await recovered.service.load();
    const importedAfterRecovery = await loadWithEmail(
      recovered.service,
      "email-blocked-healthy-reopen",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    expect(valueOf(importedAfterRecovery, RUN_KEY)).toEqual(emailValue);
    expect(
      await readFile(accountPath(blockedDir, RUN_FILE, ACCOUNT_A), "utf8"),
    ).toContain(`"importedFrom": "${emailHash(EMAIL_E)}"`);
    await recovered.service.flush();
    expect(await retiredList(blockedDir)).toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );
  });

  it("keeps an email source retired when sign-out follows a failed import write", async () => {
    const dir = requireDirectory();
    const { clock, fs, service } = start(dir, new FsControl());
    await service.load();
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const emailValue = record("email-failed-before-sign-out");
    const emailImport = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValue) },
    };
    const importing = loadWithEmail(
      service,
      "email-failed-before-sign-out",
      ACCOUNT_A,
      scan({}),
      emailImport,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const beforeRetirement = await importing;
    expect(valueOf(beforeRetirement, RUN_KEY)).toEqual(emailValue);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);

    let accepted = false;
    await service.retireAccount({
      requestId: "retire-a-after-email-write-failure",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await retiredList(dir)).toContain(emailRetireKey(RUN_KEY, EMAIL_E));

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-source-retired-before-b",
      ACCOUNT_B,
      scan({}),
      emailImport,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    expect(b.retiredEmailKeys).toContain(RUN_KEY);
  });

  it("keeps a re-entry edit and its email provenance after a sign-out unlink fails", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    let failLedger = true;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (failLedger && isStoreTemp(path, "import")) throw transientIoError();
      return writeFile(path, data);
    };
    const { clock, service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const importedValue = record("email-x-original");
    const emailImportX = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(importedValue) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-x-sticky-first-load",
      ACCOUNT_A,
      scan({}),
      emailImportX,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const imported = await firstLoad;
    expect(valueOf(imported, RUN_KEY)).toEqual(importedValue);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    failLedger = false;
    const unlink = fs.unlink;
    fs.unlink = async (file) => {
      if (file === path) throw transientIoError();
      await unlink(file);
    };
    let accepted = false;
    await service.retireAccount({
      requestId: "email-x-sticky-retire",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const readmitted = await load(
      service,
      "email-x-sticky-readmit",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(readmitted, RUN_KEY)).toBeNull();
    const recreatedValue = record("email-x-recreated");
    await service.setItem({
      requestId: "email-x-sticky-recreate",
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
      value: recreatedValue,
    });
    await clockAdvance(clock, fs);
    expect(await readBody(path)).toEqual(recreatedValue);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const fresh = start(dir, new FsControl());
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-x-sticky-b-first",
      ACCOUNT_B,
      scan({}),
      emailImportX,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
    const reopened = await load(
      fresh.service,
      "re-entry-reopen",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(reopened, RUN_KEY)).toEqual(recreatedValue);
  });

  it("waits for the email source's retirement when the record's key is already on disk", async () => {
    const dir = requireDirectory();
    const fs = createTrackedFs(new FsControl());
    let failRecordWrites = true;
    let failLedgerWrites = false;
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, data) => {
      if (failLedgerWrites && isStoreTemp(path, "import")) {
        throw transientIoError();
      }
      if (
        failRecordWrites &&
        path.includes(accountHash(ACCOUNT_A)) &&
        isStoreTemp(path, RUN_FILE)
      ) {
        throw transientIoError();
      }
      return writeFile(path, data);
    };
    const { clock, service } = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await service.load();
    const emailValueX = record("email-x-pending-record");
    const emailImportX = {
      email: EMAIL_E,
      values: { [RUN_KEY]: JSON.stringify(emailValueX) },
    };
    const firstLoad = loadWithEmail(
      service,
      "email-x-uncommitted-first-load",
      ACCOUNT_A,
      scan({}),
      emailImportX,
    );
    await fs.settled();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await fs.settled();
    const failedWriteLoad = await firstLoad;
    expect(valueOf(failedWriteLoad, RUN_KEY)).toEqual(emailValueX);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);

    const emailValueY = record("email-y-declined");
    const emailImportY = {
      email: EMAIL_Y,
      values: { [RUN_KEY]: JSON.stringify(emailValueY) },
    };
    const declined = await loadWithEmail(
      service,
      "email-y-decline-after-record-write-attempt",
      ACCOUNT_A,
      scan({}),
      emailImportY,
    );
    expect(valueOf(declined, RUN_KEY)).toEqual(emailValueX);
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([
        `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
        emailRetireKey(RUN_KEY, EMAIL_Y),
      ]),
    );
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );

    failRecordWrites = false;
    failLedgerWrites = true;
    await clockAdvance(clock, fs);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    expect(await readBody(path)).toEqual(emailValueX);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );
    expect(await retiredList(dir)).not.toContain(
      emailRetireKey(RUN_KEY, EMAIL_E),
    );

    let accepted = false;
    await service.retireAccount({
      requestId: "email-x-owed-retirement",
      accountId: ACCOUNT_A,
      accepted: () => {
        accepted = true;
      },
    });
    expect(accepted).toBe(true);
    await service.flush();
    expect(await fileExists(path)).toBe(true);
    expect(await readFile(path, "utf8")).toContain(
      `"importedFrom": "${emailHash(EMAIL_E)}"`,
    );

    const fresh = startWithFs(dir, fs, DESKTOP_STATE_ROUTES);
    await fresh.service.load();
    const b = await loadWithEmail(
      fresh.service,
      "email-x-owed-b-first",
      ACCOUNT_B,
      scan({}),
      emailImportX,
    );
    expect(valueOf(b, RUN_KEY)).toBeNull();
  });

  it("a failed account scan imports nothing and answers every key unset", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();

    const loaded = await load(service, "load-failed", ACCOUNT_A, {
      kind: "failed",
    });

    expect(valueOf(loaded, RUN_KEY)).toBeNull();
    expect(valueOf(loaded, PINS_KEY)).toBeNull();
    expect(loaded.retiredKeys).toEqual([]);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_A))).toBe(
      false,
    );
  });

  it("removeItem during a pending import leaves no file and a later load imports nothing", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const imported = record("pending-import");
    const report = scan({ [RUN_KEY]: JSON.stringify(imported) });
    const loading = load(service, "load-pending", ACCOUNT_A, report);
    const held = await hold.wait();

    const removedPromise = service.removeItem({
      requestId: "remove-pending",
      clearRevision: 0,
      id: { key: RUN_KEY, accountId: ACCOUNT_A },
    });
    held.finish(null);
    const removed = await removedPromise;
    await loading;
    await fs.settled();

    expect(removed.removeLocalStorage).toBe(true);
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await directoryHasText(dir, "pending-import")).toBe(false);
    await clockAdvance(clock, fs);

    const again = await load(service, "load-after-remove", ACCOUNT_A, report);
    await fs.settled();

    expect(valueOf(again, RUN_KEY)).toBeNull();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await directoryHasText(dir, "pending-import")).toBe(false);
  });

  it("a clear's @* retirement stops a later import for every account", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("after-clear");
    await service.clear({ requestId: "clear-accounts" });

    const first = await load(
      service,
      "load-after-clear-a",
      ACCOUNT_A,
      scan({ [RUN_KEY]: JSON.stringify(own) }),
    );
    const second = await load(
      service,
      "load-after-clear-b",
      ACCOUNT_B,
      scan({ [PINS_KEY]: JSON.stringify(own) }),
    );

    expect(valueOf(first, RUN_KEY)).toBeNull();
    expect(valueOf(second, PINS_KEY)).toBeNull();
    expect(await fileExists(accountPath(dir, RUN_FILE, ACCOUNT_A))).toBe(false);
    expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_B))).toBe(
      false,
    );
    expect(await retiredList(dir)).toEqual(
      expect.arrayContaining([`${RUN_KEY}@*`, `${PINS_KEY}@*`]),
    );
  });

  it("reports retiredKeys only after the import commit", async () => {
    const dir = requireDirectory();
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    const { clock, fs, service } = start(dir, control);
    await service.load();
    const own = record("own-retired");
    const pins = record("pins-retired");
    const loading = load(
      service,
      "load-before-commit",
      ACCOUNT_A,
      scan({
        [RUN_KEY]: JSON.stringify(own),
        [PINS_KEY]: JSON.stringify(pins),
      }),
    );
    const held = await hold.wait();
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const beforeCommit = await loading;

    expect(valueOf(beforeCommit, RUN_KEY)).toEqual(own);
    expect(valueOf(beforeCommit, PINS_KEY)).toEqual(pins);
    expect(beforeCommit.retiredKeys).toEqual([]);
    expect(await fileExists(join(dir, "import.json"))).toBe(false);

    held.finish(null);
    await fs.settled();
    const afterCommit = await load(
      service,
      "load-after-commit",
      ACCOUNT_A,
      scan({}),
    );

    expect(afterCommit.retiredKeys).toEqual([RUN_KEY, PINS_KEY]);
    const retired = await retiredList(dir);
    expect(retired).toEqual([
      `${RUN_KEY}@${accountHash(ACCOUNT_A)}`,
      `${PINS_KEY}@${accountHash(ACCOUNT_A)}`,
    ]);
    expect(retired.join("\n")).not.toContain("@email-");
  });

  it("returns null and imports nothing when admit answers false", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("refused-import");

    const loaded = await service.loadAccount({
      requestId: "load-refused",
      accountId: ACCOUNT_A,
      importReport: scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport: null,
      admit: () => false,
      stillAdmitted: () => true,
    });

    expect(loaded).toBeNull();
    await service.flush();
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const again = await load(
      restarted.service,
      "reopen-refused",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(again, RUN_KEY)).toBeNull();
  });

  it("returns null when stillAdmitted is false at answer time and keeps the import", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    const own = record("admitted-import");

    const loaded = await service.loadAccount({
      requestId: "load-ended",
      accountId: ACCOUNT_A,
      importReport: scan({ [RUN_KEY]: JSON.stringify(own) }),
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => false,
    });

    expect(loaded).toBeNull();
    const restarted = start(dir, new FsControl());
    await restarted.service.load();
    const again = await load(
      restarted.service,
      "reopen-kept",
      ACCOUNT_A,
      scan({}),
    );
    expect(valueOf(again, RUN_KEY)).toEqual(own);
  });
});

const STAGING_KEY = "traycer-gui-app:worktree-intent-staging";
const STAGING_FILE = "worktree-intent-staging";
const routesWithoutStaging = DESKTOP_STATE_ROUTES.filter(
  (route) => route.key !== STAGING_KEY,
);

/** A Local Storage staging bucket as the renderer wrote it before the route. */
function stagingBucket(branch: string, stagingGeneration: number): string {
  return JSON.stringify(stagingRecord(branch, stagingGeneration));
}

/** The staging record the renderer saves through the route. */
function stagingRecord(
  branch: string,
  stagingGeneration: number,
): DesktopStateRecordValue {
  return {
    version: 2,
    state: {
      intentByKey: {
        "landing:host-1:draft-1": {
          entries: [
            {
              kind: "worktree",
              workspacePath: "/repo",
              isPrimary: true,
              repoIdentifier: null,
              branch: { type: "existing", name: branch },
              scripts: null,
            },
          ],
        },
      },
      consumeIdBySlot: {},
      stagingGeneration,
    },
  };
}

function stagedBranch(value: DesktopStateRecordValue | null): string | null {
  const text = JSON.stringify(value);
  const match = /"name":"([^"]+)"/.exec(text);
  return match === null ? null : (match[1] ?? null);
}

async function reopenStaging(
  dir: string,
  accountId: string,
): Promise<DesktopStateRecordValue | null> {
  const reopened = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
  await reopened.service.load();
  const loaded = await load(
    reopened.service,
    `reopen-staging-${accountId}`,
    accountId,
    scan({}),
  );
  return valueOf(loaded, STAGING_KEY);
}

async function importStaging(
  harness: Harness,
  accountId: string,
  branch: string,
): Promise<DesktopStateAccountRecords> {
  const loaded = await load(
    harness.service,
    `import-staging-${accountId}`,
    accountId,
    scan({ [STAGING_KEY]: stagingBucket(branch, 0) }),
  );
  await harness.service.flush();
  return loaded;
}

describe("worktree staging records", () => {
  it("keeps A's selected computer, worktree, and draft through A→B→A and keeps retired B's draft for B while Desktop is open", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    const { fs, service } = harness;
    await service.load();
    const session = new DesktopAuthSession();
    const signIn = (accountId: string, token: string): void => {
      session.setVerified(
        {
          status: "signed-in",
          token,
          profile: {
            userId: accountId,
            userName: `Account ${accountId}`,
            email: "synthetic test identity",
          },
          credentialVersion: 0,
        },
        session.beginSet(),
      );
    };
    signIn(ACCOUNT_A, "synthetic-token-a");
    const admissions = new DesktopStateAdmissions(session);
    const windowId = "window-a";
    const draftId = "draft-1";
    const windowsStore = new DesktopStateStore({
      filePath: join(dir, "desktop-windows.json"),
      logger: new RecordingLogger(),
    });
    await windowsStore.load();
    windowsStore.bindClearFence(service);
    const windows = new PerWindowState(windowsStore);
    const stopAccounts = windows.followAccounts(admissions);
    const undelivered = new UndeliveredSendsStore({
      directory: dir,
      fs: nodeUndeliveredSendsFs,
      clock: harness.clock,
      logger: new RecordingLogger(),
      ledger: service,
    });
    undelivered.load();
    const landing = new LandingSendStore({
      directory: dir,
      fs: nodeUndeliveredSendsFs,
      clock: harness.clock,
      logger: new RecordingLogger(),
      ledger: service,
    });
    landing.load();
    const stopRetirement = bindDesktopAccountRetirement(service, session, {
      undelivered,
      landing,
      windows: windowsStore,
      liveWindows: () => windows,
    });

    const openWindows = new Set([windowId]);
    const selection = (
      effectiveHostId: string,
      revision: number,
    ): SelectionAuthoritySnapshot => ({
      contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      revision,
      effectiveHostId,
      targetHostId: effectiveHostId,
      servingPeer: null,
      noPeerPresentation: null,
      leases: [],
    });
    let authority = selection("host-1", 1);
    service.setLandingStagingPlacement(
      landingStagingShown(
        windows,
        (candidate) => openWindows.has(candidate),
        () => authority,
      ),
    );
    const stopMirroredDraftRetirements = service.trackMirroredDraftRetirements({
      retiredState: () => "live",
      retirementReady: () => true,
      onRetirementChange: () => () => undefined,
    });
    try {
      const loadBoundAccount = async (
        requestId: string,
        accountId: string,
      ): Promise<DesktopStateAccountRecords> => {
        const admission = admissions.current();
        const loaded = await service.loadAccount({
          requestId,
          accountId,
          importReport: scan({}),
          emailImport: null,
          admit: () => admissions.isCurrent(admission.admissionId, accountId),
          stillAdmitted: () =>
            admissions.isCurrent(admission.admissionId, accountId),
        });
        if (loaded === null) throw new Error("account load lost its admission");
        expect(
          admissions.bind(
            windowId,
            admission.admissionId,
            accountId,
            admission.clearRevision ?? 0,
          ),
        ).toBe(true);
        expect(
          await windows.bindLandingAccount(
            windowId,
            accountId,
            admission.admissionId,
          ),
        ).toBe(true);
        return loaded;
      };

      const aRecords = await loadBoundAccount("bind-a", ACCOUNT_A);
      const aAdmission = admissions.current();
      expect(valueOf(aRecords, RUN_KEY)).toBeNull();
      expect(
        admissions.canWrite(windowId, ACCOUNT_A, aAdmission.admissionId),
      ).toBe(true);
      await expect(
        service.setPins({
          requestId: "save-a-selected-computer",
          id: { key: PINS_KEY, accountId: ACCOUNT_A },
          version: 1,
          clearRevision: 0,
          changes: [{ surfaceKey: "landing", hostId: "computer-a" }],
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(
        service.setItem({
          requestId: "save-a-worktree",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          value: stagingRecord("feat/a", 0),
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      const draftA = {
        id: draftId,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "A's saved draft" }],
            },
          ],
        },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
      } as const;
      await windows.update(windowId, {
        landingAdmissionId: aAdmission.admissionId,
        landingDrafts: [draftA],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      await windowsStore.flush();

      expect(windows.get(windowId)).toMatchObject({
        landingDrafts: [{ id: draftId, content: draftA.content }],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });

      signIn(ACCOUNT_B, "synthetic-token-b");
      const bRecords = await loadBoundAccount("switch-to-b", ACCOUNT_B);
      const bAdmission = admissions.current();
      expect(bAdmission.accountId).toBe(ACCOUNT_B);
      expect(valueOf(bRecords, PINS_KEY)).toBeNull();
      expect(valueOf(bRecords, STAGING_KEY)).toBeNull();
      expect(windows.get(windowId)).toMatchObject({
        landingDrafts: [],
        activeLandingDraftId: null,
      });
      expect(windows.get(windowId).activeRoute).not.toBe(`/draft/${draftId}`);
      await expect(
        service.setPins({
          requestId: "save-b-selected-computer",
          id: { key: PINS_KEY, accountId: ACCOUNT_B },
          version: 1,
          clearRevision: 0,
          changes: [{ surfaceKey: "landing", hostId: "computer-b" }],
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(
        service.setItem({
          requestId: "save-b-worktree",
          id: { key: STAGING_KEY, accountId: ACCOUNT_B },
          value: stagingRecord("feat/b", 0),
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      const draftBId = "draft-b-retired";
      await windows.update(windowId, {
        landingAdmissionId:
          bAdmission.writeAdmissionId ?? bAdmission.admissionId,
        landingDrafts: [{ ...draftA, id: draftBId }],
        activeLandingDraftId: draftBId,
        activeRoute: `/draft/${draftBId}`,
      });
      await windowsStore.flush();
      const windowsPath = join(dir, "desktop-windows.json");
      expect(await readFile(windowsPath, "utf8")).toContain(draftBId);
      await service.flush();
      await fs.settled();

      const bPath = accountPath(dir, STAGING_FILE, ACCOUNT_B);
      const savedBBeforeReturn = await readFile(bPath);

      signIn(ACCOUNT_A, "synthetic-token-a-return");
      expect(admissions.current().accountId).toBe(ACCOUNT_A);
      expect(
        admissions.canWrite(windowId, ACCOUNT_B, bAdmission.admissionId),
      ).toBe(false);
      const returnedA = await loadBoundAccount("return-to-a", ACCOUNT_A);
      const returnedAdmission = admissions.current();
      expect(
        admissions.canWrite(windowId, ACCOUNT_A, returnedAdmission.admissionId),
      ).toBe(true);
      expect(valueOf(returnedA, PINS_KEY)).toMatchObject({
        state: { selections: { landing: "computer-a" } },
      });
      expect(stagedBranch(valueOf(returnedA, STAGING_KEY))).toBe("feat/a");
      expect(windows.get(windowId)).toMatchObject({
        landingDrafts: [{ id: draftId, content: draftA.content }],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });

      authority = selection("host-a", 2);
      expect(
        windows.savedLandingSnapshots().get(windowId)?.landingDrafts,
      ).toMatchObject([{ id: draftId, closed: false }]);
      const stagingSlot =
        "landing:" + encodeURIComponent("host-a") + ":" + draftId;
      const stagingIntent = {
        entries: [
          {
            kind: "worktree" as const,
            workspacePath: "/repo",
            isPrimary: true,
            repoIdentifier: null,
            branch: { type: "existing" as const, name: "feat/a" },
            scripts: null,
          },
        ],
      };
      await expect(
        service.setItem({
          requestId: "add-local-close-staging-slot",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          edit: {
            version: 2,
            fields: [],
            operation: {
              kind: "staging-set",
              slot: stagingSlot,
              intent: stagingIntent,
            },
          },
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      const aStagingPath = accountPath(dir, STAGING_FILE, ACCOUNT_A);
      const releaseObserved = (requestId: string) =>
        service.setItem({
          requestId,
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          edit: {
            version: 2,
            fields: [],
            operation: {
              kind: "staging-release-observed",
              slot: stagingSlot,
              expected: stagingIntent,
              expectedConsumeId: null,
            },
          },
        });
      await expect(
        releaseObserved("keep-open-local-draft-staging"),
      ).resolves.toMatchObject({ outcome: "unchanged" });
      await service.flush();
      expect(await readFile(aStagingPath, "utf8")).toContain(stagingSlot);

      const openDraft = windows
        .get(windowId)
        .landingDrafts.find((draft) => draft.id === draftId);
      if (openDraft === undefined) throw new Error("open A draft missing");
      await windows.update(windowId, {
        landingAdmissionId:
          returnedAdmission.writeAdmissionId ?? returnedAdmission.admissionId,
        landingDrafts: [{ ...openDraft, closedOnThisDevice: true }],
        activeLandingDraftId: null,
        activeRoute: null,
      });
      await windowsStore.flush();
      expect(
        windows.savedLandingSnapshots().get(windowId)?.landingDrafts,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: draftId,
            closedOnThisDevice: true,
            closed: false,
          }),
        ]),
      );
      await expect(
        releaseObserved("release-locally-closed-draft-staging"),
      ).resolves.toMatchObject({ outcome: "applied" });
      await service.flush();
      const retainedAStaging = await readFile(aStagingPath, "utf8");
      expect(retainedAStaging).not.toContain(stagingSlot);
      expect(retainedAStaging).toContain("landing:host-1:draft-1");
      await windows.update(windowId, {
        landingAdmissionId:
          returnedAdmission.writeAdmissionId ?? returnedAdmission.admissionId,
        landingDrafts: [draftA],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      await windowsStore.flush();
      await service.flush();
      await fs.settled();

      expect(await readFile(bPath)).toEqual(savedBBeforeReturn);
      await service.retireAccount({
        requestId: "cli-observed-retirement-b",
        accountId: ACCOUNT_B,
        accepted: () => undefined,
      });
      await clockAdvance(harness.clock, fs);
      expect(windows.get(windowId)).toMatchObject({
        landingDrafts: [{ id: draftId, content: draftA.content }],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      expect(await fileExists(accountPath(dir, PINS_FILE, ACCOUNT_B))).toBe(
        false,
      );
      expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_B))).toBe(
        false,
      );
      await windowsStore.flush();
      const retiredWindows = await readFile(windowsPath, "utf8");
      expect(retiredWindows).toContain(draftBId);
      expect(retiredWindows).toContain(draftId);

      const reopenedWindowsStore = new DesktopStateStore({
        filePath: join(dir, "desktop-windows.json"),
        logger: new RecordingLogger(),
      });
      await reopenedWindowsStore.load();
      const reopenedWindows = new PerWindowState(reopenedWindowsStore);
      const stopReopenedAccounts = reopenedWindows.followAccounts(admissions);
      try {
        const reopenedAAdmission = admissions.current();
        expect(
          admissions.bind(
            windowId,
            reopenedAAdmission.admissionId,
            ACCOUNT_A,
            reopenedAAdmission.clearRevision ?? 0,
          ),
        ).toBe(true);
        expect(
          await reopenedWindows.bindLandingAccount(
            windowId,
            ACCOUNT_A,
            reopenedAAdmission.admissionId,
          ),
        ).toBe(true);
        expect(reopenedWindows.get(windowId)).toMatchObject({
          landingDrafts: [{ id: draftId, content: draftA.content }],
          activeLandingDraftId: draftId,
          activeRoute: `/draft/${draftId}`,
        });

        signIn(ACCOUNT_B, "synthetic-token-b-after-retirement");
        const reopenedBAdmission = admissions.current();
        expect(
          admissions.bind(
            windowId,
            reopenedBAdmission.admissionId,
            ACCOUNT_B,
            reopenedBAdmission.clearRevision ?? 0,
          ),
        ).toBe(true);
        expect(
          await reopenedWindows.bindLandingAccount(
            windowId,
            ACCOUNT_B,
            reopenedBAdmission.admissionId,
          ),
        ).toBe(true);
        expect(reopenedWindows.get(windowId)).toMatchObject({
          landingDrafts: [{ id: draftBId }],
          activeLandingDraftId: draftBId,
          activeRoute: `/draft/${draftBId}`,
        });
        expect(JSON.stringify(reopenedWindows.get(windowId))).not.toContain(
          draftId,
        );
      } finally {
        stopReopenedAccounts();
        await reopenedWindowsStore.flush();
      }
    } finally {
      stopMirroredDraftRetirements();
      stopRetirement();
      stopAccounts();
      admissions.dispose();
      landing.dispose();
      undelivered.dispose();
      await windowsStore.flush();
    }
  });

  it("imports an account's staging bucket once, without its generation", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();

    const loaded = await importStaging(harness, ACCOUNT_A, "feat/a");

    const body = await readBody(accountPath(dir, STAGING_FILE, ACCOUNT_A));
    expect(loaded.retiredKeys).toContain(STAGING_KEY);
    expect(JSON.stringify(body)).not.toContain("stagingGeneration");
    // A second launch still offering a bucket does not import it again.
    const again = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await again.service.load();
    await importStaging(again, ACCOUNT_A, "feat/later");
    expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBe("feat/a");
  });

  it("removes the staging file on an in-app or CLI sign-out with the app open", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await harness.service.retireAccount({
      requestId: "sign-out-a",
      accountId: ACCOUNT_A,
      accepted: () => undefined,
    });
    await clockAdvance(harness.clock, harness.fs);

    expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_A))).toBe(
      false,
    );
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("declines a bucket saved before a retirement that predates the route", async () => {
    const dir = requireDirectory();
    // A build without the route signs A out while A's bucket stays in Local
    // Storage: only the account's staging cutoff records that retirement.
    const before = startWithRoutes(dir, new FsControl(), routesWithoutStaging);
    await before.service.load();
    await before.service.retireAccount({
      requestId: "sign-out-before-staging-route",
      accountId: ACCOUNT_A,
      accepted: () => undefined,
    });
    await clockAdvance(before.clock, before.fs);

    const upgraded = startWithRoutes(
      dir,
      new FsControl(),
      DESKTOP_STATE_ROUTES,
    );
    await upgraded.service.load();
    const loaded = await importStaging(upgraded, ACCOUNT_A, "feat/retired");

    expect(valueOf(loaded, STAGING_KEY)).toBeNull();
    expect(loaded.retiredKeys).toContain(STAGING_KEY);
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("keeps A's staging through an outside switch to B and back", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await load(harness.service, "switch-to-b", ACCOUNT_B, scan({}));
    await harness.service.flush();

    expect(stagedBranch(await reopenStaging(dir, ACCOUNT_A))).toBe("feat/a");
  });

  it("removes the staging file on Clear local app state", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");

    await harness.service.clear({ requestId: "clear-staging" });
    await clockAdvance(harness.clock, harness.fs);

    expect(await fileExists(accountPath(dir, STAGING_FILE, ACCOUNT_A))).toBe(
      false,
    );
    expect(await reopenStaging(dir, ACCOUNT_A)).toBeNull();
  });

  it("lets go of the host the order moved a draft off, but not while another window shows the draft there", async () => {
    const dir = requireDirectory();
    const harness = startWithRoutes(dir, new FsControl(), DESKTOP_STATE_ROUTES);
    await harness.service.load();
    await importStaging(harness, ACCOUNT_A, "feat/a");
    const windows = new PerWindowState(null);
    const draft = (ruleHostId: string | undefined) => ({
      id: "draft-1",
      content: { type: "doc", content: [{ type: "paragraph" }] },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
      ...(ruleHostId === undefined ? {} : { ruleHostId }),
    });
    // No computer serves: the renderer put the draft on a sandbox.
    const noComputerServes: SelectionAuthoritySnapshot = {
      contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      revision: 1,
      effectiveHostId: "host-1",
      targetHostId: "host-1",
      servingPeer: null,
      noPeerPresentation: null,
      leases: [],
    };
    await windows.update("window-a", {
      landingDrafts: [draft("host-sandbox")],
      activeLandingDraftId: "draft-1",
    });
    await windows.update("window-b", {
      landingDrafts: [draft(undefined)],
      activeLandingDraftId: "draft-1",
    });
    harness.service.setLandingStagingPlacement(
      landingStagingShown(
        windows,
        () => true,
        () => noComputerServes,
      ),
    );
    const releaseLeftHost = (requestId: string) =>
      harness.service.setItem({
        requestId,
        id: { key: STAGING_KEY, accountId: ACCOUNT_A },
        edit: {
          version: 2,
          fields: [],
          operation: {
            kind: "staging-release-observed",
            slot: "landing:host-1:draft-1",
            expected: {
              entries: [
                {
                  kind: "worktree",
                  workspacePath: "/repo",
                  isPrimary: true,
                  repoIdentifier: null,
                  branch: { type: "existing", name: "feat/a" },
                  scripts: null,
                },
              ],
            },
            expectedConsumeId: null,
          },
        },
      });

    await expect(releaseLeftHost("release-while-shown")).resolves.toMatchObject(
      { outcome: "unchanged" },
    );

    await windows.update("window-b", {
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await expect(releaseLeftHost("release-after-move")).resolves.toMatchObject({
      outcome: "applied",
    });
  });
});

/** A folder whose import.json cannot be read until `recover`. */
function unreadableLedger(): { readonly fs: TrackedFs; recover(): void } {
  const fs = createTrackedFs(new FsControl());
  const readFile = fs.readFile;
  let unavailable = true;
  fs.readFile = async (path) => {
    if (unavailable && basename(path) === "import.json") {
      throw transientIoError();
    }
    return readFile(path);
  };
  return {
    fs,
    recover: () => {
      unavailable = false;
    },
  };
}

/** The ledger's cutoffs without the list of retired keys. */
async function ledgerFields(
  directory: string,
): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(
    await readFile(join(directory, "import.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("import.json is not an object");
  }
  const fields: Record<string, unknown> = { ...parsed };
  delete fields.body;
  return fields;
}

async function clockAdvance(clock: FakeClock, fs: TrackedFs): Promise<void> {
  clock.advance(100);
  await fs.settled();
  clock.advance(1_000);
  await fs.settled();
  clock.advance(5_000);
  await fs.settled();
  clock.advance(30_000);
  await fs.settled();
}

async function openLandingPair(dir: string) {
  const { service, clock } = startWithRoutes(
    dir,
    new FsControl(),
    DESKTOP_STATE_ROUTES,
  );
  await service.load();
  for (const account of [ACCOUNT_A, ACCOUNT_B])
    await load(service, "load-" + account, account, scan({}));
  const { store, windows, admissions, session, stopAccounts } =
    await bindAccountLandingWindow(dir, service, ACCOUNT_A);
  const sends = new LandingSendStore({
    directory: dir,
    fs: nodeUndeliveredSendsFs,
    clock,
    logger: new RecordingLogger(),
    ledger: service,
  });
  windows.bindDeliveredLandingDrafts(sends);
  sends.bindDraftAccountSession(session);
  sends.load();
  const { admissionId } = admissions.current();
  const peer = Object.assign(new EventEmitter(), { id: 2 });
  const records = [{ windowId: "landing-window" }, { windowId: "peer" }];
  const bridge = {
    disposeFns: new Array<() => void>(),
    windowRegistry: {
      records: () => records,
      getRecordById: (id: string) =>
        records.find((row) => row.windowId === id) ?? null,
      getRecordByWebContentsId: (id: number) => records[id - 1] ?? null,
      on: () => undefined,
      off: () => undefined,
    },
    fanOut: () => undefined,
  };
  const invokes = new Map<
    string,
    Parameters<DesktopStateIpcBridge["handleInvoke"]>[1]
  >();
  const syncs = new Map<
    string,
    Parameters<LandingSendsIpcBridge["handleSync"]>[1]
  >();
  const endMigration = registerDesktopStateIpc(
    {
      ...bridge,
      authSession: session,
      perWindowState: windows,
      handleInvoke: (channel, handler) => invokes.set(channel, handler),
      handleSync: () => undefined,
      safeSendToWindow: () => true,
    },
    service,
    admissions,
    null,
  );
  registerLandingSendsIpc(
    {
      ...bridge,
      handleSync: (channel, handler) => syncs.set(channel, handler),
    },
    sends,
    windows,
  );
  const loadPeer = async (requestId: string) => {
    const loadAccount = invokes.get(RunnerHostInvoke.desktopStateLoadAccount);
    if (!loadAccount) throw new Error("Missing desktop account loader");
    const event = { sender: { id: peer.id } } as IpcMainInvokeEvent;
    expect(
      await loadAccount(event, {
        requestId,
        accountId: ACCOUNT_A,
        admissionId,
        appliedClearRevision: 0,
        importReport: scan({}),
        emailImport: null,
      }),
    ).toMatchObject({ kind: "loaded", accountId: ACCOUNT_A, admissionId });
  };
  await loadPeer("initial");
  const call = syncs.get(RunnerHostSync.landingSends);
  if (!call) throw new Error("Missing landing sends handler");
  return {
    windows,
    sends,
    admissionId,
    loadPeer,
    peerView(draftId: string | null) {
      call({ sender: peer }, { kind: "landing-view", draftId });
    },
    peerSibling(draftId: string) {
      return call({ sender: peer }, { kind: "landing-sibling", draftId });
    },
    crashPeer() {
      expect(peer.emit("render-process-gone")).toBe(true);
    },
    async flush() {
      await store.flush();
      await service.flush();
    },
    async close() {
      await endMigration();
      for (const dispose of bridge.disposeFns) dispose();
      sends.dispose();
      stopAccounts();
      admissions.dispose();
      await store.flush();
      await service.flush();
    },
  };
}

describe("landing settings while a second window still owns an edit", () => {
  it.each([
    { lane: "ordinary", key: "draft", peer: "delayed" },
    { lane: "sandbox", key: "original", peer: "delayed" },
    { lane: "ordinary", key: "original", peer: "projected" },
    { lane: "sandbox", key: "draft", peer: "released" },
    { lane: "ordinary", key: "draft", peer: "unrelated" },
    { lane: "ordinary", key: "draft", peer: "discarded" },
    { lane: "ordinary", key: "draft", peer: "crashed" },
  ])(
    "$lane Send and the $key model with a $peer peer",
    async ({ lane, key, peer }) => {
      const dir = requireDirectory();
      const id = "draft";
      await seedLandingRunSettings(dir, key);
      let pair = await openLandingPair(dir);
      const { windows, sends, admissionId } = pair;
      const writer = "landing-window";
      const draft = {
        id,
        content: { type: "doc", content: [] },
        selection: null,
        lastTouchedAt: START_MS,
        settings: null,
        workspace: null,
        closed: false,
        mirrorHostId: "host",
        ...(key === id ? {} : { runSettingsKey: key }),
      };
      const edit = {
        ...draft,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "peer edit" }],
            },
          ],
        },
        localContentEdit: true as const,
        localContentEditId: "edit-b",
      };
      const model = `state.landingRunSettingsByDraftId.${key}.settings.model`;
      const read = (account: string) =>
        readBody(accountPath(dir, RUN_FILE, account));
      try {
        await windows.update(writer, {
          landingAdmissionId: admissionId,
          landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
          landingLineageEdits:
            key === id ? [] : [{ kind: "link", draftId: id, predecessor: key }],
        });
        if (peer !== "unrelated") pair.peerView(id);
        if (peer === "projected" || peer === "discarded")
          await windows.update("peer", {
            landingAdmissionId: admissionId,
            landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
          });
        const source = windows.get(writer).landingDrafts[0];
        if (!source) throw new Error("Missing writer draft");
        if (lane === "ordinary") {
          const result = sends.call(
            {
              kind: "retire-draft",
              draftId: id,
              clearRevision: 0,
              hostDeleted: false,
              hostDelivered: true,
              deleteTarget: { hostId: "host", accountId: ACCOUNT_A },
              confirmedAccountId: ACCOUNT_A,
              confirmedSource: {
                kind: "row",
                submittedFingerprint: landingSiblingFingerprint(source),
                clearRevision: 0,
                writeAdmissionId: admissionId,
                ownershipEpoch: null,
              },
            },
            writer,
            {
              canRetireConfirmed: (draftId, account, confirmed) =>
                windows.canRetireConfirmedLandingDraft(
                  writer,
                  draftId,
                  account,
                  confirmed,
                ),
            },
          );
          expect(result.response.kind).toBe("draft-retired");
          await windows.removeDeliveredLandingDraft(id, writer);
          await windows.update(writer, {
            landingAdmissionId: admissionId,
            landingLineageEdits: [
              { kind: "retire", draftId: id, ownershipEpoch: null },
            ],
          });
        } else {
          expect(
            await windows.removeStagedLandingDraft(
              "pending",
              writer,
              ACCOUNT_A,
              admissionId,
              0,
              source,
              () => true,
            ),
          ).toBe(true);
          expect(
            await windows.retireStagedLandingSource(
              writer,
              ACCOUNT_A,
              admissionId,
              "pending",
              {
                windowId: writer,
                draftId: id,
                clearRevision: 0,
                ownershipEpoch: null,
              },
              "host",
              () => true,
            ),
          ).toBe(true);
        }
        await pair.flush();
        expect(windows.retiredLandingPickKeys(ACCOUNT_A).has(key)).toBe(true);
        if (
          peer === "unrelated" ||
          peer === "discarded" ||
          peer === "crashed"
        ) {
          if (peer !== "unrelated") {
            expect(pair.peerSibling(id)).toMatchObject({
              kind: "landing-sibling",
              recovery: { kept: false },
            });
            expect(await read(ACCOUNT_A)).toHaveProperty(model, "a-retired");
            if (peer === "discarded") pair.peerView(null);
            else pair.crashPeer();
          }
          // The replacement renderer still owns the same registered window.
          await pair.loadPeer("after-send");
          await pair.flush();
          expect(windows.get("peer").landingDrafts).toHaveLength(0);
          expect(await read(ACCOUNT_B)).toHaveProperty(model, "b-retired");
          const account = await read(ACCOUNT_A);
          expect(account).toHaveProperty(
            "state.landingRunSettingsByDraftId.retained.settings.model",
            "a-retained",
          );
          expect(account).not.toHaveProperty(model);
          return;
        }
        if (peer === "released") {
          expect(await read(ACCOUNT_A)).toHaveProperty(model, "a-retired");
          windows.clear("peer");
          await pair.flush();
          expect(await read(ACCOUNT_A)).not.toHaveProperty(model);
          expect(await read(ACCOUNT_B)).toHaveProperty(model, "b-retired");
          return;
        }
        // A refresh in the same live renderer must preserve its pending edit.
        await pair.loadPeer("while-editing");
        await windows.update("peer", {
          landingAdmissionId: admissionId,
          landingDraftEdits:
            peer === "projected"
              ? [
                  {
                    kind: "set",
                    draftId: id,
                    ownershipEpoch: null,
                    clearRevision: 0,
                    siblingSequence: 2,
                    siblingDraft: edit,
                    fields: {
                      content: edit.content,
                      localContentEdit: true,
                      localContentEditId: edit.localContentEditId,
                    },
                  },
                ]
              : [{ kind: "create", draft: edit, clearRevision: 0 }],
        });
        await pair.flush();
        // A delayed first projection must survive a restart. For a peer
        // already present, exercise cleanup with its redirect still mounted.
        if (peer === "delayed") {
          await pair.close();
          pair = await openLandingPair(dir);
        }
        const copy = pair.windows.get("peer").landingDrafts[0];
        if (!copy) throw new Error("Missing saved peer edit");
        expect(copy.id).not.toBe(id);
        expect(copy.content).toEqual(edit.content);
        expect(copy.runSettingsKey).toBe(key);
        expect(await read(ACCOUNT_A)).toHaveProperty(model, "a-retired");
        await pair.windows.update("peer", {
          landingAdmissionId: pair.admissionId,
          landingDraftEdits: [
            { kind: "remove", draftId: copy.id, ownershipEpoch: null },
          ],
          landingLineageEdits: [{ kind: "retire", draftId: copy.id }],
        });
        await pair.flush();
        expect(await read(ACCOUNT_A)).not.toHaveProperty(model);
        expect(await read(ACCOUNT_B)).toHaveProperty(model, "b-retired");
      } finally {
        await pair.close();
      }
    },
  );
});

describe("retired landing picks across a held account settings read", () => {
  it.each(["before", "during"] as const)(
    "queues a durable lineage notification received %s the reread and removes only that account's retired pick",
    async (arrival) => {
      const dir = requireDirectory();
      const retiredDraftId = "retired-draft-a";
      await seedLandingRunSettings(dir, retiredDraftId);
      for (const [accountId, prefix] of [
        [ACCOUNT_A, "a"],
        [ACCOUNT_B, "b"],
      ] as const) {
        expect(
          await readBody(accountPath(dir, RUN_FILE, accountId)),
        ).toMatchObject({
          version: 2,
          state: {
            landingRunSettingsByDraftId: {
              [retiredDraftId]: { settings: { model: `${prefix}-retired` } },
              retained: { settings: { model: `${prefix}-retained` } },
            },
          },
        });
      }
      const held = serviceHoldingSettingsReread(dir, ACCOUNT_A);
      const { clock, fs, service } = held.harness;
      await service.load();
      await load(
        service,
        "discover-account-a-settings-unit",
        ACCOUNT_A,
        scan({}),
      );
      await load(
        service,
        "discover-account-b-settings-unit",
        ACCOUNT_B,
        scan({}),
      );

      const window = await bindAccountLandingWindow(dir, service, ACCOUNT_A);
      let lineageNotifications = 0;
      const stopLineage = window.windows.onDurableLandingLineage(() => {
        lineageNotifications += 1;
        service.pruneRetiredLandingPicks((owner) =>
          window.windows.retiredLandingPickKeysForOwner(owner),
        );
      });
      try {
        if (arrival === "during") {
          clock.advance(1_000);
          await held.readStarted;
        }
        await retireAccountLandingPick(window, retiredDraftId);
        expect(lineageNotifications).toBeGreaterThan(0);
        expect(window.windows.retiredLandingPickKeys(ACCOUNT_A)).toEqual(
          new Set([retiredDraftId]),
        );
        expect(
          await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
        ).toHaveProperty(`state.landingRunSettingsByDraftId.${retiredDraftId}`);
        if (arrival === "during") held.releaseRead();
        expect(
          await readBody(accountPath(dir, RUN_FILE, ACCOUNT_B)),
        ).toHaveProperty(`state.landingRunSettingsByDraftId.${retiredDraftId}`);

        await service.open({
          requestId: "barrier-after-durable-lineage-notice",
          importReport: scan({}),
        });
        expect(
          await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
        ).toHaveProperty(
          "state.landingRunSettingsByDraftId.retained.settings.model",
          "a-retained",
        );
        expect(
          await readBody(accountPath(dir, RUN_FILE, ACCOUNT_B)),
        ).toHaveProperty(
          `state.landingRunSettingsByDraftId.${retiredDraftId}.settings.model`,
          "b-retired",
        );

        if (arrival === "before") {
          clock.advance(1_000);
          await held.readStarted;
          expect(
            await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
          ).toHaveProperty(
            `state.landingRunSettingsByDraftId.${retiredDraftId}.settings.model`,
            "a-retired",
          );
          held.releaseRead();
        }
        await service.flush();
        await fs.settled();

        const a = await load(
          service,
          "read-pruned-account-a",
          ACCOUNT_A,
          scan({}),
        );
        const b = await load(
          service,
          "read-retained-account-b",
          ACCOUNT_B,
          scan({}),
        );
        expect(valueOf(a, RUN_KEY)).not.toHaveProperty(
          `state.landingRunSettingsByDraftId.${retiredDraftId}`,
        );
        expect(valueOf(a, RUN_KEY)).toHaveProperty(
          "state.landingRunSettingsByDraftId.retained.settings.model",
          "a-retained",
        );
        expect(valueOf(b, RUN_KEY)).toHaveProperty(
          `state.landingRunSettingsByDraftId.${retiredDraftId}.settings.model`,
          "b-retired",
        );
      } finally {
        held.releaseRead();
        stopLineage();
        window.stopAccounts();
        window.admissions.dispose();
        await window.store.flush();
        await service.flush();
      }
    },
  );

  it("uses already-durable account lineage when loadAccount meets the held settings file", async () => {
    const dir = requireDirectory();
    const retiredDraftId = "durably-retired-draft-a";
    await seedLandingRunSettings(dir, retiredDraftId);
    const seedService = startWithRoutes(
      dir,
      new FsControl(),
      DESKTOP_STATE_ROUTES,
    );
    await seedService.service.load();
    const seededWindow = await bindAccountLandingWindow(
      dir,
      seedService.service,
      ACCOUNT_A,
    );
    await retireAccountLandingPick(seededWindow, retiredDraftId);
    expect(seededWindow.windows.retiredLandingPickKeys(ACCOUNT_A)).toEqual(
      new Set([retiredDraftId]),
    );
    seededWindow.stopAccounts();
    seededWindow.admissions.dispose();
    await seededWindow.store.flush();

    const held = serviceHoldingSettingsReread(dir, ACCOUNT_A);
    const { clock, fs, service } = held.harness;
    await service.load();
    const window = await bindAccountLandingWindow(dir, service, ACCOUNT_A);
    try {
      expect(window.windows.retiredLandingPickKeys(ACCOUNT_A)).toEqual(
        new Set([retiredDraftId]),
      );
      const loading = service.loadAccount({
        requestId: "load-account-with-durable-lineage-and-held-file",
        accountId: ACCOUNT_A,
        landingDraftKeysToPrune: () =>
          window.windows.retiredLandingPickKeys(ACCOUNT_A),
        importReport: scan({}),
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      await expect(loading).resolves.not.toBeNull();
      expect(
        await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
      ).toHaveProperty(`state.landingRunSettingsByDraftId.${retiredDraftId}`);

      clock.advance(1_000);
      await held.readStarted;
      expect(
        await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
      ).toHaveProperty(`state.landingRunSettingsByDraftId.${retiredDraftId}`);
      held.releaseRead();
      await service.flush();
      await fs.settled();

      const a = await load(
        service,
        "read-pruned-account-a-after-recovery",
        ACCOUNT_A,
        scan({}),
      );
      const b = await load(
        service,
        "read-retained-account-b-after-recovery",
        ACCOUNT_B,
        scan({}),
      );
      expect(valueOf(a, RUN_KEY)).not.toHaveProperty(
        `state.landingRunSettingsByDraftId.${retiredDraftId}`,
      );
      expect(valueOf(b, RUN_KEY)).toHaveProperty(
        `state.landingRunSettingsByDraftId.${retiredDraftId}.settings.model`,
        "b-retired",
      );
    } finally {
      held.releaseRead();
      window.stopAccounts();
      window.admissions.dispose();
      await window.store.flush();
      await service.flush();
    }
  });

  it("wakes pick pruning after a real ledger recovery rewrites pending lineage markers", async () => {
    const dir = requireDirectory();
    const retiredDraftId = "pending-lineage-draft-a";
    await seedLandingRunSettings(dir, retiredDraftId);
    const ledger = unreadableLedger();
    const harness = startWithFs(dir, ledger.fs, DESKTOP_STATE_ROUTES);
    await harness.service.load();
    const window = await bindAccountLandingWindow(
      dir,
      harness.service,
      ACCOUNT_A,
    );
    const stopLineage = window.windows.onDurableLandingLineage(() =>
      harness.service.pruneRetiredLandingPicks((owner) =>
        window.windows.retiredLandingPickKeysForOwner(owner),
      ),
    );
    try {
      await retireAccountLandingPick(window, retiredDraftId);
      expect(harness.service.sharedAccountRecordsReady()).toBe(false);
      expect(window.windows.retiredLandingPickKeys(ACCOUNT_A)).toEqual(
        new Set(),
      );
      expect(
        await readBody(accountPath(dir, RUN_FILE, ACCOUNT_A)),
      ).toHaveProperty(`state.landingRunSettingsByDraftId.${retiredDraftId}`);

      ledger.recover();
      await clockAdvance(harness.clock, harness.fs);
      expect(harness.service.sharedAccountRecordsReady()).toBe(true);
      await window.store.flush();
      await harness.service.flush();
      await harness.fs.settled();

      expect(window.windows.retiredLandingPickKeys(ACCOUNT_A)).toEqual(
        new Set([retiredDraftId]),
      );
      const a = await load(
        harness.service,
        "read-pruned-account-a-after-lineage-rewrite",
        ACCOUNT_A,
        scan({}),
      );
      const b = await load(
        harness.service,
        "read-retained-account-b-after-lineage-rewrite",
        ACCOUNT_B,
        scan({}),
      );
      expect(valueOf(a, RUN_KEY)).not.toHaveProperty(
        `state.landingRunSettingsByDraftId.${retiredDraftId}`,
      );
      expect(valueOf(b, RUN_KEY)).toHaveProperty(
        `state.landingRunSettingsByDraftId.${retiredDraftId}.settings.model`,
        "b-retired",
      );
    } finally {
      ledger.recover();
      await clockAdvance(harness.clock, harness.fs);
      stopLineage();
      window.stopAccounts();
      window.admissions.dispose();
      await window.store.flush();
      await harness.service.flush();
    }
  });
});

describe("pending landing return run settings", () => {
  const selection = {
    settings: {
      harnessId: "claude",
      model: "sonnet",
      permissionMode: "auto_accept_edits",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    },
    followsDefault: false,
  };
  const expected = pendingLandingRunExpectation({
    settings: { ...selection.settings, ultracode: true },
  });
  if (expected === null) throw new Error("pending run settings are invalid");
  const matches = expected.matches;

  it("writes an absent admitted pick once and refuses a conflicting initializer across reopen", async () => {
    const dir = requireDirectory();
    const { service } = start(dir, new FsControl());
    await service.load();
    await load(service, "account", ACCOUNT_A, scan({}));
    const revision = service.clearFence()?.revision;
    if (revision === undefined) throw new Error("clear fence unavailable");
    let admitted = false;
    await service.ensurePendingLandingRunPick(
      ACCOUNT_A,
      "recovered",
      revision,
      () => admitted,
      expected.selection,
      matches,
    );
    expect(
      service.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matches,
      ),
    ).toBe("absent");
    admitted = true;
    await service.ensurePendingLandingRunPick(
      ACCOUNT_A,
      "recovered",
      revision,
      () => admitted,
      expected.selection,
      matches,
    );
    expect(
      service.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matches,
      ),
    ).toBe("match");
    const other = {
      ...selection,
      settings: { ...selection.settings, model: "other" },
    };
    const matchesOther = (value: unknown): boolean =>
      JSON.stringify(value) === JSON.stringify(other);
    await service.ensurePendingLandingRunPick(
      ACCOUNT_A,
      "recovered",
      revision,
      () => admitted,
      other,
      matchesOther,
    );
    expect(
      service.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matches,
      ),
    ).toBe("match");
    const reopened = start(dir, new FsControl()).service;
    await reopened.load();
    const loaded = await load(reopened, "reopened", ACCOUNT_A, scan({}));
    expect(valueOf(loaded, RUN_KEY)).toMatchObject({
      version: 2,
      state: { landingRunSettingsByDraftId: { recovered: selection } },
    });
    expect(
      reopened.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matchesOther,
      ),
    ).toBe("held");
  });

  it("does not force another write while the service owns a failed pick's retry", async ({
    signal,
  }) => {
    const owner: RunWriteCase = {
      directory: requireDirectory(),
      run: null,
      cleanup: null,
    };
    activeRunCase = owner;
    const run = (async (): Promise<void> => {
      const dir = owner.directory;
      const control = new FsControl();
      const fs = createTrackedFs(control);
      const write = fs.writeFile;
      let writes = 0;
      fs.writeFile = async (path, data) => {
        if (isStoreTemp(path, RUN_FILE)) writes += 1;
        await write(path, data);
      };
      const { service, clock } = startWithFs(dir, fs, routes);
      await service.load();
      signal.throwIfAborted();
      await load(service, "account", ACCOUNT_A, scan({}));
      signal.throwIfAborted();
      const revision = service.clearFence()?.revision;
      if (revision === undefined) throw new Error("clear fence unavailable");
      const hold = holdFirstWrite(control, (path) =>
        isStoreTemp(path, RUN_FILE),
      );
      const guard = guardRunWrite(owner, signal, control, hold, fs);
      const attempt = service.ensurePendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        () => true,
        expected.selection,
        matches,
      );
      await guard.wait(attempt);
      let writesWhileHeld = 0;
      try {
        clock.advance(100);
        writesWhileHeld = writes;
      } finally {
        guard.finish(transientIoError());
      }
      await attempt;
      expect(writesWhileHeld).toBe(1);
      expect(
        service.checkPendingLandingRunPick(
          ACCOUNT_A,
          "recovered",
          revision,
          matches,
        ),
      ).toBe("held");
      await service.ensurePendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        () => true,
        expected.selection,
        matches,
      );
      await service.ensurePendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        () => true,
        expected.selection,
        matches,
      );
      clock.advance(100);
      await fs.settled();
      expect(writes).toBe(1);
      clock.advance(899);
      await fs.settled();
      expect(writes).toBe(1);
      clock.advance(1);
      await fs.settled();
      expect(writes).toBe(2);
      await service.ensurePendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        () => true,
        expected.selection,
        matches,
      );
      expect(writes).toBe(2);
      expect(
        service.checkPendingLandingRunPick(
          ACCOUNT_A,
          "recovered",
          revision,
          matches,
        ),
      ).toBe("match");
    })();
    owner.run = run;
    await run;
  });

  it("does not start a second write when publication already queued the original batch", async ({
    signal,
  }) => {
    const owner: RunWriteCase = {
      directory: requireDirectory(),
      run: null,
      cleanup: null,
    };
    activeRunCase = owner;
    const run = (async (): Promise<void> => {
      const dir = owner.directory;
      const control = new FsControl();
      const fs = createTrackedFs(control);
      const write = fs.writeFile;
      let writes = 0;
      fs.writeFile = async (path, data) => {
        if (isStoreTemp(path, RUN_FILE)) writes += 1;
        await write(path, data);
      };
      const { service, clock } = startWithFs(dir, fs, routes);
      await service.load();
      signal.throwIfAborted();
      await load(service, "account", ACCOUNT_A, scan({}));
      signal.throwIfAborted();
      const revision = service.clearFence()?.revision;
      if (revision === undefined) throw new Error("clear fence unavailable");
      const hold = holdFirstWrite(control, (path) =>
        isStoreTemp(path, RUN_FILE),
      );
      let advanced = false;
      const stop = service.onChange((change) => {
        if (
          !advanced &&
          change.kind === "record" &&
          change.id.key === RUN_KEY &&
          change.applied?.outcome === "applied"
        ) {
          advanced = true;
          clock.advance(100);
        }
      });
      const guard = guardRunWrite(owner, signal, control, hold, fs);
      const attempt = service.ensurePendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        () => true,
        expected.selection,
        matches,
      );
      try {
        await guard.wait(attempt);
        let settledWhileHeld = false;
        try {
          settledWhileHeld = await Promise.race([
            attempt.then(() => true),
            guard.aborted.then(() => false),
          ]);
          clock.advance(100);
        } finally {
          guard.finish(null);
          await attempt.catch(() => undefined);
          await fs.settled();
        }
        expect(settledWhileHeld).toBe(true);
        expect(advanced).toBe(true);
        expect(writes).toBe(1);
        expect(
          service.checkPendingLandingRunPick(
            ACCOUNT_A,
            "recovered",
            revision,
            matches,
          ),
        ).toBe("match");
      } finally {
        stop();
      }
    })();
    owner.run = run;
    await run;
  });

  it("does not accept a pick in a newer run-settings envelope", async () => {
    const dir = requireDirectory();
    const newer = {
      version: 3,
      state: { landingRunSettingsByDraftId: { recovered: selection } },
    };
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, newer);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const before = await readFile(path, "utf8");
    const { service } = start(dir, new FsControl());
    await service.load();
    await load(service, "account", ACCOUNT_A, scan({}));
    const revision = service.clearFence()?.revision;
    if (revision === undefined) throw new Error("clear fence unavailable");
    await service.ensurePendingLandingRunPick(
      ACCOUNT_A,
      "recovered",
      revision,
      () => true,
      expected.selection,
      matches,
    );
    expect(
      service.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matches,
      ),
    ).toBe("held");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("holds a mixed legacy envelope without altering its existing draft map", async () => {
    const dir = requireDirectory();
    const old = {
      version: 1,
      state: { landingRunSettingsByDraftId: { other: selection } },
    };
    await seedAccountRecord(dir, ACCOUNT_A, RUN_KEY, old);
    const path = accountPath(dir, RUN_FILE, ACCOUNT_A);
    const before = await readFile(path, "utf8");
    const { service } = start(dir, new FsControl());
    await service.load();
    await load(service, "account", ACCOUNT_A, scan({}));
    const revision = service.clearFence()?.revision;
    if (revision === undefined) throw new Error("clear fence unavailable");
    await service.ensurePendingLandingRunPick(
      ACCOUNT_A,
      "recovered",
      revision,
      () => true,
      selection,
      matches,
    );
    expect(
      service.checkPendingLandingRunPick(
        ACCOUNT_A,
        "recovered",
        revision,
        matches,
      ),
    ).toBe("held");
    expect(await readFile(path, "utf8")).toBe(before);
  });
});

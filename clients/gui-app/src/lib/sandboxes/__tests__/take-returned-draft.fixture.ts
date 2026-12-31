/**
 * A first message that desktop's real main process returned to a Start-page
 * draft, and the window that takes it into its task's New bot draft.
 */
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { draftRecordImageRoots } from "../../../../../desktop/src/electron-main/desktop-state/draft-record-image-roots";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { hexHashesIn } from "../../../../../desktop/src/electron-main/draft-images/draft-image-store";
import { pendingLandingReturnProposal } from "../../../../../desktop/src/electron-main/ipc/pending-landing-return-proposal";
import {
  realDraftImagesMain,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import {
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { NewConversationModalDraftPatch } from "@/stores/epics/new-conversation-modal-store";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

export const USER = "user-a";
export const SEND = "send-1";
export const EPIC = "epic-1";
export const DRAFT = pendingSandboxRecoveryDraftId(SEND);
export const FIRST = "first message";

export const TARGET: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-1",
  sandboxId: "sandbox-1",
  name: "box",
  configuration: { kind: "personal" },
  verb: "resume",
};

export const MESSAGE = {
  createdAt: 1,
  sendId: SEND,
  userId: USER,
  epicId: EPIC,
  parentId: null,
  placement: null,
  settings: PICKED_SETTINGS,
};

const cleanups: Array<() => unknown> = [];

/** Undo what the test started, the last first. */
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

export function onCleanUp(cleanup: () => unknown): void {
  cleanups.push(cleanup);
}

export function paragraphs(...texts: readonly string[]): JsonContent {
  return {
    type: "doc",
    content: texts.flatMap((text) => composerDoc(text).content),
  };
}

export async function startMain(fs: DesktopStateFs): Promise<Main> {
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createWithSessionAndFs(session, fs);
  onCleanUp(() => main.close());
  main.setSignedIn(USER, "a@example.test");
  const clock = new ManualSendsClock();
  const ledger = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
    [main.service, main.directory, clock, session],
    (windows) => windows.followAccounts(main.admissions),
  );
  onCleanUp(() => ledger.stop());
  main.attachSavedLandingWindows(ledger.windows, ledger.disk);
  const images = await realDraftImagesMain(main.directory, main.service);
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock,
    fs: nodeUndeliveredSendsFs,
  });
  onCleanUp(() => sends.close());
  sends.attachPendingLandingReturn(
    main.admissions,
    ledger.windows,
    images.store,
  );
  // As desktop startup registers them.
  images.store.registerPersistedImageRootSource(() => {
    if (!ledger.disk.loadedAuthoritatively())
      throw new Error("desktop-windows.json has not loaded authoritatively");
    const roots = new Set<string>();
    hexHashesIn(ledger.windows.allSnapshots(), roots);
    hexHashesIn(ledger.disk.getWindowSnapshots(), roots);
    hexHashesIn(ledger.disk.allLandingRoots(), roots);
    return roots;
  });
  images.store.registerPersistedImageRootSource(() =>
    draftRecordImageRoots(main.service),
  );
  return { main, ledger, images, sends };
}

export interface Main {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly images: RealDraftImagesMain;
  readonly sends: UndeliveredSendsTestMain;
}

/** One desktop window, signed in, over its own module graph. */
export async function openWindow(
  { main, ledger, images, sends }: Main,
  windowId: string,
): Promise<Window> {
  // The launch opens this window's preference bridge itself.
  const opened: DesktopStateTestBridge[] = [];
  const open = main.openWindow.bind(main);
  const spy = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const next = open(id);
    opened.push(next);
    return next;
  });
  await launchDesktopDraftWindow(main, windowId, images);
  spy.mockRestore();
  const bridge = opened.at(0);
  if (bridge === undefined) throw new Error("no preference bridge");
  const window = ledger.openWindow(windowId);
  const sendsPort = await import("@/lib/persist/undelivered-sends-port");
  sendsPort.installDesktopUndeliveredSends(
    sends.bridgeForDocument(windowId, window.document),
  );
  const landingPort = await import("@/lib/persist/landing-sends-port");
  landingPort.installDesktopLandingSends(window.landingSends);
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: "a" },
    profile: { userId: USER, userName: "a", email: "a@example.test" },
  });
  const preferences = await import("@/lib/persist/preference-storage");
  preferences.bindAccountPreferences({
    accountId: USER,
    legacyEmail: "a@example.test",
  });
  await vi.waitFor(() =>
    expect(preferences.installedAccountPreferences()).toBe(USER),
  );
  const admission = preferences.desktopWriteAdmission();
  if (admission === null) throw new Error("no write admission");
  expect(
    await ledger.windows.bindLandingAccount(
      windowId,
      USER,
      admission.admissionId,
    ),
  ).toBe(true);
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  onCleanUp(() => projection.dispose());
  const landing = await import("@/stores/home/landing-draft-store");
  projection.setLandingAdmission(null);
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  projection.setLandingAdmission(
    admission.writeAdmissionId ?? admission.admissionId,
  );
  window.onSnapshot(landing.applyLandingDraftDesktopProjection);
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const { takeReturnedDraft } =
    await import("@/lib/sandboxes/take-returned-draft");
  const receipts =
    await import("@/stores/sandboxes/stopped-sandbox-send-receipt-store");
  const pending = await import("@/stores/sandboxes/pending-sandbox-send-store");
  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  await main.flush();
  const startPageDrafts = () => landing.useLandingDraftStore.getState().drafts;
  const editorRuntime = () => {
    const runtime = draftRuntimeRegistry.getOrHydrate(DRAFT);
    if (runtime === null) throw new Error("no editor runtime for the draft");
    return runtime;
  };
  return {
    windowId,
    bridge,
    sendsPort,
    takeReturnedDraft,
    receipts,
    pending,
    startPageDrafts,
    startPageIds: () => startPageDrafts().map(({ id }) => id),
    typeInStartPage: (content: JsonContent) => {
      editorRuntime().setSnapshot(content, null);
    },
    beginWorkInStartPage: () => {
      editorRuntime().beginWork();
    },
    signInAs: (userId: string) => {
      useAuthStore.setState({
        contextMetadata: { userId, username: userId },
      });
    },
    newBot: () =>
      modal.useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC],
    typeInNewBot: (content: JsonContent) => {
      modal.useNewConversationModalStore.getState().setContent(EPIC, content);
      modal.recordNewChatAuthoredEdit(EPIC);
    },
  };
}

export interface Window {
  readonly windowId: string;
  readonly bridge: DesktopStateTestBridge;
  readonly sendsPort: typeof import("@/lib/persist/undelivered-sends-port");
  readonly takeReturnedDraft: typeof import("@/lib/sandboxes/take-returned-draft").takeReturnedDraft;
  readonly receipts: typeof import("@/stores/sandboxes/stopped-sandbox-send-receipt-store");
  readonly pending: typeof import("@/stores/sandboxes/pending-sandbox-send-store");
  readonly startPageDrafts: () => readonly LandingDraftTab[];
  readonly startPageIds: () => readonly string[];
  /** Types in the draft's editor, which writes it to the draft later. */
  readonly typeInStartPage: (content: JsonContent) => void;
  /** Holds the draft busy, as an attachment being read into it does. */
  readonly beginWorkInStartPage: () => void;
  readonly signInAs: (userId: string) => void;
  readonly newBot: () => NewConversationModalDraftPatch | undefined;
  readonly typeInNewBot: (content: JsonContent) => void;
}

/** The message as its window records it while its sandbox starts. */
export function recordedSend(content: JsonContent): PendingSandboxSend {
  return pendingSend({
    id: SEND,
    userId: USER,
    epicId: EPIC,
    content,
    text: FIRST,
    epicConfirmed: false,
    dispatch: null,
    returnRequested: {
      saveInDrafts: true,
      destination: { target: TARGET, clientRequestId: null },
    },
  });
}

/** Main puts the message into the window's closed Start-page draft. */
export function giveBack(
  m: Main,
  windowId: string,
  content: JsonContent,
): Promise<boolean> {
  return giveBackSend(m, windowId, recordedSend(content));
}

/** {@link giveBack} of a send carrying more than its content. */
export async function giveBackSend(
  { main, ledger }: Main,
  windowId: string,
  send: PendingSandboxSend,
): Promise<boolean> {
  const record = pendingLandingReturnRecord(JSON.stringify(send), SEND, USER);
  if (record === null) throw new Error("the send is not one main returns");
  const proposal = pendingLandingReturnProposal(record, DRAFT, Date.now());
  if (proposal === null) throw new Error("main proposes no draft");
  await ledger.disk.flush();
  return ledger.windows.insertPendingLandingReturn(
    windowId,
    USER,
    main.service.publishedClearRevision(),
    proposal.draft,
    () => true,
  );
}

/** Main, one window, and the message already returned to it. */
export async function returned(fs: DesktopStateFs, content: JsonContent) {
  const m = await startMain(fs);
  const w = await openWindow(m, "w1");
  expect(await giveBack(m, w.windowId, content)).toBe(true);
  expect(w.startPageIds()).toEqual([DRAFT]);
  await m.ledger.disk.flush();
  return { m, w };
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Runs `work` to its end. Main batches its writes on a clock that never fires
 * here, and the code under test retries on timers: needs fake `setTimeout`.
 */
export async function during<T>(m: Main, work: Promise<T>): Promise<T> {
  await runMain(m, settledFlag(work), () => 10);
  return work;
}

/**
 * {@link during} for work that runs beside a take still waiting for its draft:
 * the clock goes no further than half that wait, however slow the disk is.
 */
export async function beside<T>(m: Main, work: Promise<T>): Promise<T> {
  let leftMs = 5_000;
  await runMain(m, settledFlag(work), () => {
    const stepMs = Math.min(10, leftMs);
    leftMs -= stepMs;
    return stepMs;
  });
  return work;
}

/** Runs main, and the timers in 10 ms steps, until `reached` holds. */
export function until(m: Main, reached: () => boolean): Promise<void> {
  return runMain(m, reached, () => 10);
}

function settledFlag(work: Promise<unknown>): () => boolean {
  const run = { done: false };
  const settled = (): void => {
    run.done = true;
  };
  void work.then(settled, settled);
  return () => run.done;
}

async function runMain(
  m: Main,
  reached: () => boolean,
  nextStepMs: () => number,
): Promise<void> {
  while (!reached()) {
    await vi.advanceTimersByTimeAsync(nextStepMs());
    await nextTurn();
    await m.main.flush();
    // A write to the real disk takes real time, which these steps don't count.
    await m.ledger.disk.flush();
  }
}

/**
 * Holds main's answer to the window's next durable save, which main decides at
 * once. `answer` delivers it, or rejects the save.
 */
export function holdSave(w: Window) {
  const awaitDurable = w.bridge.awaitDurable.bind(w.bridge);
  const held = { out: false };
  const gate: { answer: (saved: boolean) => void } = {
    answer: () => {
      throw new Error("no save is out");
    },
  };
  vi.spyOn(w.bridge, "awaitDurable").mockImplementationOnce(async (request) => {
    const saved = new Promise<boolean>((resolve) => {
      gate.answer = resolve;
    });
    const reply = await awaitDurable(request);
    held.out = true;
    if (!(await saved)) throw new Error("main rejected the save");
    return reply;
  });
  return {
    out: () => held.out,
    answer: (saved: boolean) => gate.answer(saved),
  };
}

/** What each of main's two files holds of the message. */
export function onDisk(directory: string) {
  const holds = (name: string): boolean => {
    try {
      return readFileSync(join(directory, name), "utf8").includes(FIRST);
    } catch {
      return false;
    }
  };
  return {
    newBot: holds("new-conversation-drafts.json"),
    startPage: holds("desktop-windows.json"),
  };
}

function folderText(directory: string): string {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".tmp"))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path}\n${readFileSync(path, "latin1")}`;
    })
    .join("\n");
}

/**
 * Runs `work` and copies main's folder at every distinct state it is seen in:
 * around each of main's renames and at every turn between them.
 */
export async function everyState(
  m: Main,
  work: () => Promise<unknown>,
): Promise<readonly string[]> {
  const copies: string[] = [];
  const seen = new Set<string>();
  const root = await mkdtemp(join(tmpdir(), "traycer-take-stop-"));
  onCleanUp(() => rm(root, { recursive: true, force: true }));
  const look = (): void => {
    let text: string;
    try {
      text = folderText(m.main.directory);
    } catch {
      // A file moved while it was being read: the next look sees the state.
      return;
    }
    if (seen.has(text)) return;
    seen.add(text);
    const copy = join(root, String(copies.length));
    copies.push(copy);
    cpSync(m.main.directory, copy, { recursive: true });
  };
  const rename = m.ledger.fs.rename.bind(m.ledger.fs);
  m.ledger.fs.rename = (from, to) => {
    look();
    rename(from, to);
    look();
  };
  look();
  const run = { done: false };
  const settled = (): void => {
    run.done = true;
  };
  void work().then(settled, settled);
  let turns = 0;
  while (!run.done) {
    await vi.advanceTimersByTimeAsync(0);
    await nextTurn();
    look();
    turns += 1;
    if (turns % 50 === 0) await m.main.flush();
  }
  await m.main.flush();
  await m.ledger.disk.flush();
  look();
  return copies;
}

/** Where a launch over `directory` finds the message. */
export async function survivors(directory: string) {
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createIn(
    directory,
    session,
    nodeDesktopStateFs,
  );
  main.setSignedIn(USER, "a@example.test");
  const ledger = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
    [main.service, main.directory, new ManualSendsClock(), session],
    (windows) => windows.followAccounts(main.admissions),
  );
  const holds = (value: unknown): boolean =>
    JSON.stringify(value).includes(FIRST);
  const found = {
    newBot: holds(
      main.service.deviceRecordValues([
        "traycer-gui-app:new-conversation-drafts",
      ]),
    ),
    startPage:
      ledger.store.retiredState(DRAFT) === "live" &&
      (holds(ledger.disk.getWindowSnapshots()) ||
        holds(ledger.disk.allLandingRoots())),
  };
  ledger.stop();
  await main.close();
  return found;
}

/** What `captureRecordedReturnAuthority` reads of the signed-in host binding. */
export interface ReturnBinding {
  readonly auth: {
    readonly captureLocalCredentialRemoval: () => {
      readonly pending: null;
      readonly outcome: "none";
    };
    readonly isCommittedLocalIdentityAdmitted: (userId: string) => boolean;
    readonly localCredentialIssueCurrent: () => boolean;
  };
}

export const SIGNED_IN_BINDING: ReturnBinding = {
  auth: {
    captureLocalCredentialRemoval: () => ({ pending: null, outcome: "none" }),
    isCommittedLocalIdentityAdmitted: (userId) => userId === USER,
    localCredentialIssueCurrent: () => true,
  },
};

/**
 * Records the send as one main is to return, held by this window. Answers the
 * record's key and the run of main's real `prepare` and `finish` over it.
 */
export async function recordReturn(w: Window) {
  const { persistKey, STORE_KEYS } = await import("@/lib/persist");
  const { recordMapStorageKey } = await import("@/lib/persist/keys");
  const ownership =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const client = await import("@/lib/sandboxes/pending-landing-return-client");
  w.pending.usePendingSandboxSendStore
    .getState()
    .add(recordedSend(composerDoc(FIRST)));
  const held = ownership.holdPendingSandboxSendOwnership(SEND);
  onCleanUp(() => held.release());
  expect(await held.ready).toBe(true);
  const reservationCurrent =
    ownership.capturePendingSandboxSendReservation(SEND);
  if (reservationCurrent === null) throw new Error("the send is not held");
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    SEND,
  );
  return {
    key,
    finish: () => {
      const send = w.pending.readPendingSandboxSend(SEND);
      const stored = w.sendsPort.readUndeliveredSendAt(key);
      if (send === null || stored.value === null)
        throw new Error("the send has no record");
      return client.finishRecordedPendingLandingReturn({
        id: SEND,
        reservationCurrent,
        priorCurrent: () => true,
        expectedRaw: stored.value,
        expectedRevision: stored.revision,
        expectedSend: send,
      });
    },
  };
}

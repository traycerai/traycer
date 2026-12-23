import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type {
  AuthContextMetadata,
  AuthProfile,
  useAuthStore as AuthStoreHook,
} from "@/stores/auth/auth-store";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  launchDesktopDraftWindow,
  launchDesktopDraftWindowAttachingLate,
} from "./desktop-draft-window";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const NEW_CONVERSATION_KEY = "traycer-gui-app:new-conversation-drafts";
const INTERVIEW_KEY = "traycer-gui-app:interview-drafts-by-task";

const COMPOSER_FILE = "composer-drafts-by-task.json";
const NEW_CONVERSATION_FILE = "new-conversation-drafts.json";
const INTERVIEW_FILE = "interview-drafts-by-task.json";

const ACCT_A = "acct-a";
const ACCT_B = "acct-b";
const EMAIL_A = "a@example.test";
const EMAIL_B = "b@example.test";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const BLOCK_ID = "block-1";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID } as const;
const CHAT_KEY = chatDraftKey(ADDRESS);
const INTERVIEW_ENTRY_KEY = `${encodeURIComponent(EPIC_ID)}:${encodeURIComponent(CHAT_ID)}:${encodeURIComponent(BLOCK_ID)}`;

function authProfile(userId: string, email: string): AuthProfile {
  return { userId, userName: userId, email };
}

function authContext(userId: string, username: string): AuthContextMetadata {
  return { userId, username };
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function stampedKey(owner: string, key: string): string {
  return `@${encodeURIComponent(owner)}/${key}`;
}

function rawComposerRow(draftId: string, text: string): string {
  return JSON.stringify({
    content: typed(text),
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
  });
}

function rawNewChatPatch(draftId: string, text: string): string {
  return JSON.stringify({
    content: typed(text),
    selection: null,
    settings: null,
    workspace: null,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    epicTitle: null,
    ownerHostId: null,
  });
}

function rawInterviewDraft(draftId: string, label: string) {
  return {
    pageIndex: 0,
    answers: [{ selected: [label], otherText: "", otherSelected: false }],
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
  };
}

function makeAnnotation(id: string, comment: string): CanvasAnnotationRecord {
  const hash = id.padEnd(64, "b").slice(0, 64);
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: id,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1_700_000_000_000,
    comment,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: `${id}.png`,
    imageHash: hash,
  });
}

async function readDiskRecordState(
  directory: string,
  fileName: string,
): Promise<Record<string, unknown>> {
  const raw = await readFile(join(directory, fileName), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.body)) return {};
  return isRecord(parsed.body.state) ? parsed.body.state : {};
}

async function seedDeviceDraftRecord(
  main: DesktopStateTestMain,
  key: string,
  state: Record<string, unknown>,
): Promise<void> {
  const value: unknown = structuredClone({ version: 1, state });
  if (!isFieldRecord(value)) {
    throw new Error("expected PreferenceFieldRecord");
  }
  await main.service.setItem({
    requestId: `seed-${key}`,
    id: { key, accountId: null },
    value,
  });
  await main.flush();
}

async function importDesktopStores() {
  const [authMod, composerMod, newChatMod, interviewMod, desktopDraftsMod] =
    await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/stores/epics/new-conversation-modal-store"),
      import("@/stores/composer/interview-draft-store"),
      import("@/lib/persist/desktop-drafts"),
    ]);
  expect(desktopDraftsMod.draftsServedByMainProcess()).toBe(true);
  return {
    authMod,
    composerMod,
    newChatMod,
    interviewMod,
  };
}

function bindVerified(
  main: DesktopStateTestMain,
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  main.setSignedIn(userId, email);
  useAuthStore
    .getState()
    .setSignedIn(authProfile(userId, email), authContext(userId, userId), []);
}

function bindUnverified(
  main: DesktopStateTestMain,
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  main.setUnverified(userId, email);
  useAuthStore
    .getState()
    .setUnverifiedSession(
      authProfile(userId, email),
      authContext(userId, userId),
    );
}

describe("per-account task drafts (desktop main + bridge path)", () => {
  const mains: DesktopStateTestMain[] = [];
  const ledgers: LandingSendsTestMain[] = [];
  const dirs = new Set<string>();

  async function createMainWithSession() {
    const session = new DesktopStateTestAuthSession();
    const main = await DesktopStateTestMain.createWithSession(session);
    mains.push(main);
    dirs.add(main.directory);
    return { session, main };
  }

  async function reopenMainIn(directory: string) {
    const session = new DesktopStateTestAuthSession();
    const main = await DesktopStateTestMain.createIn(
      directory,
      session,
      nodeDesktopStateFs,
    );
    mains.push(main);
    return { session, main };
  }

  afterEach(async () => {
    vi.useRealTimers();
    while (ledgers.length > 0) {
      const ledger = ledgers.pop();
      if (ledger !== undefined) await ledger.close();
    }
    while (mains.length > 0) {
      const main = mains.pop();
      if (main !== undefined) await main.quit();
    }
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true });
    }
    dirs.clear();
    window.localStorage.clear();
    window.sessionStorage.clear();
    Reflect.deleteProperty(globalThis, "runnerHost");
  });

  it("isolates task composer drafts and desktop canvasByWindow per account across switches", async () => {
    const { main } = await createMainWithSession();
    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, composerMod } = await importDesktopStores();
    const annA = makeAnnotation("ann-d-a", "A desktop annotation");
    const annB = makeAnnotation("ann-d-b", "B desktop annotation");

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("A desktop edit 1"), { from: 1, to: 1 });
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("A desktop final"), { from: 2, to: 2 });
    composerMod.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annA);
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);

    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B desktop draft"), { from: 1, to: 1 });
    composerMod.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annB);
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A desktop final"),
    );
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([annA]);

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B desktop draft"),
    );
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([annB]);
    const diskState = await readDiskRecordState(main.directory, COMPOSER_FILE);
    const canvasW1 =
      isRecord(diskState.canvasByWindow) &&
      isRecord(diskState.canvasByWindow.w1)
        ? diskState.canvasByWindow.w1
        : {};
    expect(canvasW1[stampedKey(ACCT_A, CHAT_KEY)]).toBeDefined();
    expect(canvasW1[stampedKey(ACCT_B, CHAT_KEY)]).toBeDefined();
  });

  it("isolates desktop new-conversation drafts per account across switches", async () => {
    const { main } = await createMainWithSession();
    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, newChatMod } = await importDesktopStores();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("A nc 1"));
    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("A nc last"));
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ],
    ).toBeUndefined();

    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("B nc"));
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("A nc last"));

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("B nc"));
  });

  it("isolates desktop interview drafts per account across switches", async () => {
    const { main } = await createMainWithSession();
    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, interviewMod } = await importDesktopStores();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 0,
        answers: [
          { selected: ["A iv 1"], otherText: "", otherSelected: false },
        ],
      });
    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 2,
        answers: [
          { selected: ["A iv final"], otherText: "note", otherSelected: true },
        ],
      });
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();

    interviewMod.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, BLOCK_ID, {
        pageIndex: 0,
        answers: [{ selected: ["B iv"], otherText: "", otherSelected: false }],
      });
    await main.flush();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toMatchObject({
      pageIndex: 2,
      answers: [
        { selected: ["A iv final"], otherText: "note", otherSelected: true },
      ],
    });

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["B iv"]);
  });

  it("survives sign-out, account B's writes and deletes, and DesktopStateTestMain quit/relaunch for all kinds", async () => {
    const annA = makeAnnotation(
      "ann-restart-a",
      "Surviving desktop annotation",
    );
    const annB = makeAnnotation("ann-restart-b", "B temporary annotation");

    const { main } = await createMainWithSession();
    const sharedDir = main.directory;
    await launchDesktopDraftWindow(main, "w1", null);
    {
      const { authMod, composerMod, newChatMod, interviewMod } =
        await importDesktopStores();

      bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("A desktop survive"), { from: 1, to: 1 });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, annA);
      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("A desktop nc survive"));
      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 1,
          answers: [
            {
              selected: ["A desktop iv survive"],
              otherText: "",
              otherSelected: false,
            },
          ],
        });
      await main.flush();

      main.setSignedOut();
      authMod.useAuthStore.getState().setSignedOut();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
      ).toEqual({});
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();

      bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("B scratch"), { from: 1, to: 1 });
      composerMod.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(ADDRESS, annB);
      composerMod.useComposerDraftStore.getState().clearDraft(ADDRESS);

      newChatMod.useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("B nc scratch"));
      newChatMod.useNewConversationModalStore
        .getState()
        .clearDraft(EPIC_ID, null);

      interviewMod.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, {
          pageIndex: 0,
          answers: [
            { selected: ["B iv scratch"], otherText: "", otherSelected: false },
          ],
        });
      interviewMod.useInterviewDraftStore
        .getState()
        .clearDraft(ADDRESS, BLOCK_ID);
      await main.flush();
    }

    await main.quit();
    const { main: restarted } = await reopenMainIn(sharedDir);
    await launchDesktopDraftWindow(restarted, "w1", null);
    const { authMod, composerMod, newChatMod, interviewMod } =
      await importDesktopStores();

    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);
    bindVerified(restarted, authMod.useAuthStore, ACCT_A, EMAIL_A);

    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A desktop survive"),
    );
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([annA]);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("A desktop nc survive"));
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["A desktop iv survive"]);
  });

  it.each([
    { name: "an owner host", ownerHostId: "host-1" },
    { name: "no host", ownerHostId: null },
  ])(
    "deletes a saved desktop composer draft with $name across restart",
    async ({ ownerHostId }) => {
      const { main } = await createMainWithSession();
      await launchDesktopDraftWindow(main, "w1", null);
      const { authMod, composerMod } = await importDesktopStores();
      const { deleteComposerDraftRow } =
        await import("@/lib/drafts/draft-inventory-actions");
      bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
      const content = typed("observed text");
      composerMod.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, content, { from: 1, to: 1 });
      const { draftId, generation } =
        composerMod.readComposerDraftSnapshot(ADDRESS);
      if (draftId === null) throw new Error("the edit minted no draft id");
      if (ownerHostId !== null)
        composerMod.composerDraftRememberSynced(
          draftId,
          1,
          generation,
          ownerHostId,
        );
      await main.flush();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        content,
      );
      expect(composerMod.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
        draftId,
        ownerHostId,
      });

      const outcome = await deleteComposerDraftRow(
        { ...ADDRESS, draftId, ownerHostId, foreign: false },
        null,
      );
      await main.flush();

      expect(outcome.deleted).toBe(true);

      const expectRemoved = (desktop: typeof composerMod): void => {
        const snapshot = desktop.readComposerDraftSnapshot(ADDRESS);
        expect(snapshot.draftId).toBeNull();
        expect(snapshot.content).toEqual(desktop.EMPTY_COMPOSER_DRAFT.content);
        expect(
          Object.values(desktop.useComposerDraftStore.getState().drafts).some(
            (row) => row?.draftId === draftId,
          ),
        ).toBe(false);
        expect(desktop.pendingSubmittedDraftDelete(draftId)).toEqual(
          ownerHostId === null ? null : { hostId: ownerHostId, retract: false },
        );
      };

      expectRemoved(composerMod);
      await main.quit();
      const { main: restarted } = await reopenMainIn(main.directory);
      await launchDesktopDraftWindow(restarted, "w1", null);
      const fresh = await importDesktopStores();
      bindVerified(restarted, fresh.authMod.useAuthStore, ACCT_A, EMAIL_A);
      expectRemoved(fresh.composerMod);
    },
  );

  it("claims pre-update unstamped desktop rows durably on first verified sign-in, blocks B, and respects stamped lease & existing stamped rows", async () => {
    const legacyAnn = makeAnnotation("ann-desk-legacy", "Legacy desktop ann");
    const stampedAnn = makeAnnotation("ann-desk-stamped", "Stamped A ann");
    const { main } = await createMainWithSession();

    await seedDeviceDraftRecord(main, COMPOSER_KEY, {
      drafts: {
        [CHAT_KEY]: rawComposerRow("u-c", "Unstamped desktop composer"),
        "epic-blocked:chat-blocked": rawComposerRow(
          "u-blocked",
          "Zombie composer draft",
        ),
        [stampedKey(ACCT_A, "epic-win:chat-win")]: rawComposerRow(
          "a-win",
          "Stamped A composer wins",
        ),
        "epic-win:chat-win": rawComposerRow(
          "u-lose",
          "Unstamped loses to stamped",
        ),
      },
      pendingSubmittedDraftDeletes: {
        "u-del": { hostId: "host-1", retract: false },
      },
      canvasByWindow: {
        w1: {
          [CHAT_KEY]: JSON.stringify([legacyAnn]),
          "epic-blocked:chat-blocked": JSON.stringify([legacyAnn]),
          [stampedKey(ACCT_A, "epic-win:chat-win")]: JSON.stringify([
            stampedAnn,
          ]),
          "epic-win:chat-win": JSON.stringify([legacyAnn]),
        },
      },
      draftSlotsByAddress: {
        [stampedKey(ACCT_A, "epic-blocked:chat-blocked")]: {
          draftId: "sent-before-update",
          used: true,
        },
      },
    });
    await seedDeviceDraftRecord(main, NEW_CONVERSATION_KEY, {
      draftPatchesByEpicId: {
        [EPIC_ID]: rawNewChatPatch("u-nc", "Unstamped desktop nc"),
        "epic-blocked": rawNewChatPatch("u-nc-blocked", "Zombie nc"),
        [stampedKey(ACCT_A, "epic-win")]: rawNewChatPatch(
          "a-nc-win",
          "Stamped A nc wins",
        ),
        "epic-win": rawNewChatPatch("u-nc-lose", "Unstamped nc loses"),
      },
      draftSlotsByAddress: {
        [stampedKey(ACCT_A, "epic-blocked")]: {
          draftId: "sent-nc-before-update",
          used: true,
        },
      },
    });
    await seedDeviceDraftRecord(main, INTERVIEW_KEY, {
      drafts: {
        [INTERVIEW_ENTRY_KEY]: JSON.stringify(
          rawInterviewDraft("u-iv", "Unstamped desktop iv"),
        ),
      },
    });

    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, composerMod, newChatMod, interviewMod } =
      await importDesktopStores();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);

    await vi.waitFor(async () => {
      await main.flush();
      const composerState = await readDiskRecordState(
        main.directory,
        COMPOSER_FILE,
      );
      const ncState = await readDiskRecordState(
        main.directory,
        NEW_CONVERSATION_FILE,
      );
      const ivState = await readDiskRecordState(main.directory, INTERVIEW_FILE);
      expect(composerState.ownerlessClaim).toBe(ACCT_A);
      expect(ncState.ownerlessClaim).toBe(ACCT_A);
      expect(ivState.ownerlessClaim).toBe(ACCT_A);
    });

    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("Unstamped desktop composer"),
    );
    expect(
      composerMod.readStoredComposerDraftContent({
        epicId: "epic-win",
        chatId: "chat-win",
      }),
    ).toEqual(typed("Stamped A composer wins"));
    expect(
      composerMod.readStoredComposerDraftContent({
        epicId: "epic-blocked",
        chatId: "chat-blocked",
      }),
    ).toBeNull();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([legacyAnn]);
    expect(
      composerMod.readComposerDraftSnapshot({
        epicId: "epic-win",
        chatId: "chat-win",
      }).browserAnnotations,
    ).toEqual([stampedAnn]);
    expect(
      composerMod.readComposerDraftSnapshot({
        epicId: "epic-blocked",
        chatId: "chat-blocked",
      }).browserAnnotations,
    ).toEqual([]);

    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        EPIC_ID
      ]?.content,
    ).toEqual(typed("Unstamped desktop nc"));
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-win"
      ]?.content,
    ).toEqual(typed("Stamped A nc wins"));
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
        "epic-blocked"
      ],
    ).toBeUndefined();

    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
        ?.selected,
    ).toEqual(["Unstamped desktop iv"]);

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
    ).toEqual({});
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();
  });

  it("claims pre-update unstamped desktop drafts on first unverified session admission and keeps them hidden from account B", async () => {
    const { main } = await createMainWithSession();
    await seedDeviceDraftRecord(main, COMPOSER_KEY, {
      drafts: { [CHAT_KEY]: rawComposerRow("uv-c", "Unverified desktop c") },
    });
    await seedDeviceDraftRecord(main, NEW_CONVERSATION_KEY, {
      draftPatchesByEpicId: {
        [EPIC_ID]: rawNewChatPatch("uv-nc", "Unverified desktop nc"),
      },
    });
    await seedDeviceDraftRecord(main, INTERVIEW_KEY, {
      drafts: {
        [INTERVIEW_ENTRY_KEY]: JSON.stringify(
          rawInterviewDraft("uv-iv", "Unverified desktop iv"),
        ),
      },
    });

    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, composerMod, newChatMod, interviewMod } =
      await importDesktopStores();

    bindUnverified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);

    await vi.waitFor(async () => {
      await main.flush();
      const composerState = await readDiskRecordState(
        main.directory,
        COMPOSER_FILE,
      );
      expect(composerState.ownerlessClaim).toBe(ACCT_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("Unverified desktop c"),
      );
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("Unverified desktop nc"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["Unverified desktop iv"]);
    });

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
    ).toEqual({});
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();
  });

  it("recovers cleanly after a desktop crash between composer durable claim and new-conversation/interview claims", async () => {
    const { main } = await createMainWithSession();
    await seedDeviceDraftRecord(main, COMPOSER_KEY, {
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
          "a-crash-c",
          "A claimed composer",
        ),
      },
    });
    await seedDeviceDraftRecord(main, NEW_CONVERSATION_KEY, {
      draftPatchesByEpicId: {
        [EPIC_ID]: rawNewChatPatch("crash-nc", "Unclaimed desktop nc"),
      },
    });
    await seedDeviceDraftRecord(main, INTERVIEW_KEY, {
      drafts: {
        [INTERVIEW_ENTRY_KEY]: JSON.stringify(
          rawInterviewDraft("crash-iv", "Unclaimed desktop iv"),
        ),
      },
    });

    await launchDesktopDraftWindow(main, "w1", null);
    const { authMod, composerMod, newChatMod, interviewMod } =
      await importDesktopStores();

    // B signs in first: claims nothing, sees nothing, unstamped nc/iv remain unclaimed on disk.
    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    await main.flush();
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
    expect(
      newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
    ).toEqual({});
    expect(
      interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
    ).toBeNull();

    const ncBefore = await readDiskRecordState(
      main.directory,
      NEW_CONVERSATION_FILE,
    );
    expect(
      isRecord(ncBefore.draftPatchesByEpicId) &&
        ncBefore.draftPatchesByEpicId[EPIC_ID] !== undefined,
    ).toBe(true);
    const ivBefore = await readDiskRecordState(main.directory, INTERVIEW_FILE);
    expect(
      isRecord(ivBefore.drafts) &&
        ivBefore.drafts[INTERVIEW_ENTRY_KEY] !== undefined,
    ).toBe(true);

    // A signs in next and finishes claiming new-conversation & interview.
    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    await vi.waitFor(async () => {
      await main.flush();
      const ncState = await readDiskRecordState(
        main.directory,
        NEW_CONVERSATION_FILE,
      );
      const ivState = await readDiskRecordState(main.directory, INTERVIEW_FILE);
      expect(ncState.ownerlessClaim).toBe(ACCT_A);
      expect(ivState.ownerlessClaim).toBe(ACCT_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("A claimed composer"),
      );
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("Unclaimed desktop nc"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["Unclaimed desktop iv"]);
    });
  });

  it("loads owner rows both when record is served before owner binds and when owner binds before openDesktopPreferences finishes", async () => {
    const annA = makeAnnotation("ann-arrival", "Arrival annotation");

    // 1. Record served before owner binds.
    {
      const { main } = await createMainWithSession();
      await seedDeviceDraftRecord(main, COMPOSER_KEY, {
        ownerlessClaim: ACCT_A,
        drafts: {
          [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
            "arr-c",
            "Arrival composer",
          ),
        },
        canvasByWindow: {
          w1: { [stampedKey(ACCT_A, CHAT_KEY)]: JSON.stringify([annA]) },
        },
      });
      await seedDeviceDraftRecord(main, NEW_CONVERSATION_KEY, {
        ownerlessClaim: ACCT_A,
        draftPatchesByEpicId: {
          [stampedKey(ACCT_A, EPIC_ID)]: rawNewChatPatch(
            "arr-nc",
            "Arrival modal",
          ),
        },
      });
      await seedDeviceDraftRecord(main, INTERVIEW_KEY, {
        ownerlessClaim: ACCT_A,
        drafts: {
          [stampedKey(ACCT_A, INTERVIEW_ENTRY_KEY)]: JSON.stringify(
            rawInterviewDraft("arr-iv", "Arrival answer"),
          ),
        },
      });

      await launchDesktopDraftWindow(main, "w1", null);
      const { authMod, composerMod, newChatMod, interviewMod } =
        await importDesktopStores();

      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
      expect(
        composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
      ).toEqual([]);
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId,
      ).toEqual({});
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID),
      ).toBeNull();

      bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("Arrival composer"),
      );
      expect(
        composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
      ).toEqual([annA]);
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("Arrival modal"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["Arrival answer"]);
    }

    // 2. Owner bound before openDesktopPreferences finishes attaching (`whenServed`).
    {
      vi.useFakeTimers();
      const { main } = await createMainWithSession();
      await seedDeviceDraftRecord(main, COMPOSER_KEY, {
        ownerlessClaim: ACCT_A,
        drafts: {
          [stampedKey(ACCT_A, CHAT_KEY)]: rawComposerRow(
            "late-c",
            "Late served composer",
          ),
        },
        canvasByWindow: {
          w2: { [stampedKey(ACCT_A, CHAT_KEY)]: JSON.stringify([annA]) },
        },
      });
      await seedDeviceDraftRecord(main, NEW_CONVERSATION_KEY, {
        ownerlessClaim: ACCT_A,
        draftPatchesByEpicId: {
          [stampedKey(ACCT_A, EPIC_ID)]: rawNewChatPatch(
            "late-nc",
            "Late served modal",
          ),
        },
      });
      await seedDeviceDraftRecord(main, INTERVIEW_KEY, {
        ownerlessClaim: ACCT_A,
        drafts: {
          [stampedKey(ACCT_A, INTERVIEW_ENTRY_KEY)]: JSON.stringify(
            rawInterviewDraft("late-iv", "Late served answer"),
          ),
        },
      });

      const lateWindow = await launchDesktopDraftWindowAttachingLate(
        main,
        "w2",
        () => undefined,
      );
      const { authMod, composerMod, newChatMod, interviewMod } =
        await importDesktopStores();

      bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();

      await lateWindow.attach(COMPOSER_KEY);
      await lateWindow.attach(NEW_CONVERSATION_KEY);
      await lateWindow.attach(INTERVIEW_KEY);
      vi.useRealTimers();

      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("Late served composer"),
      );
      expect(
        composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
      ).toEqual([annA]);
      expect(
        newChatMod.useNewConversationModalStore.getState().draftPatchesByEpicId[
          EPIC_ID
        ]?.content,
      ).toEqual(typed("Late served modal"));
      expect(
        interviewMod.readInterviewDraftSnapshot(ADDRESS, BLOCK_ID)?.answers[0]
          ?.selected,
      ).toEqual(["Late served answer"]);
    }
  });

  it("isolates boundChatHandBack and composerShowsHandBack across accounts", async () => {
    const { session, main } = await createMainWithSession();
    const ledger = await LandingSendsTestMain.attachWithDraftAccount(
      main.service,
      main.directory,
      new ManualSendsClock(),
      session,
    );
    ledgers.push(ledger);

    await launchDesktopDraftWindow(main, "w1", null);
    const [{ authMod, composerMod }, portMod] = await Promise.all([
      importDesktopStores(),
      import("@/lib/persist/landing-sends-port"),
    ]);

    const winSends = ledger.openWindow("w1");
    portMod.installDesktopLandingSends(winSends.landingSends);
    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);

    const scopeA = {
      accountId: ACCT_A,
      hostId: "host-1",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    };
    const tracked = winSends.landingSends.call({
      kind: "track-chat-draft-send",
      send: {
        ...scopeA,
        messageId: "msg-a",
        clientActionId: "act-a",
        sandboxReservation: "sbx-a",
        drafts: [
          {
            draftId: "draft-opening-a",
            target: { hostId: "host-1", accountId: ACCT_A },
            source: {
              address: { kind: "new-chat", key: stampedKey(ACCT_A, EPIC_ID) },
              draftId: "draft-opening-a",
              row: rawComposerRow("draft-opening-a", "A draft for handback"),
              clearRevision: 0,
              observedEditId: null,
            },
          },
        ],
      },
    });
    expect(tracked.kind).toBe("chat-draft-send-tracked");
    await main.flush();
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();

    expect(
      portMod.returnDesktopDraftTake(scopeA, "msg-a", {
        clientActionId: "act-a",
        fromChat: true,
      }),
    ).toBe("slot");

    await main.flush();
    await vi.waitFor(() => {
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("A draft for handback"),
      );
    });

    const handBack = portMod.peekMainDraftHandBack("msg-a", "act-a");
    expect(handBack).not.toBeNull();
    if (handBack === null) throw new Error("expected hand-back after refusal");
    expect(handBack.returnedTo?.address.key).toBe(stampedKey(ACCT_A, CHAT_KEY));
    expect(composerMod.composerShowsHandBack(ADDRESS, handBack)).toBe("shown");

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.composerShowsHandBack(ADDRESS, handBack)).toBe("hidden");
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();

    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);
    expect(composerMod.composerShowsHandBack(ADDRESS, handBack)).toBe("shown");
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("A draft for handback"),
    );
  });

  it("upgrades a pre-update unstamped TrackedChatSend so composerShowsHandBack shows the returned draft under Account A after drafts-claim-ownerless", async () => {
    const { session, main } = await createMainWithSession();
    await seedDeviceDraftRecord(main, COMPOSER_KEY, {
      drafts: {},
      draftSlotsByAddress: {
        [CHAT_KEY]: { draftId: "fresh-pre-update", used: false },
      },
    });
    const preUpdateSend = {
      formatVersion: 2,
      generation: 0,
      body: {
        chatSends: [
          {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            messageId: "msg-pre-update",
            clientActionId: "act-pre-update",
            drafts: [
              {
                draftId: "old-pre-update",
                target: { hostId: "host-1", accountId: ACCT_A },
                take: {
                  address: { kind: "chat-composer", key: CHAT_KEY },
                  draftId: "old-pre-update",
                  freshId: "fresh-pre-update",
                  clearRevision: 0,
                  clearGeneration: 0,
                  submitted: rawComposerRow(
                    "old-pre-update",
                    "Pre-update refused prompt",
                  ),
                  kept: null,
                },
              },
            ],
          },
        ],
        restoreReceipts: [],
        deliveries: [],
        deliveryRevision: 0,
        retirements: { sequence: 0, hardCapActive: false, entries: {} },
      },
    };
    await writeFile(
      join(main.directory, "landing-sends.json"),
      `${JSON.stringify(preUpdateSend)}\n`,
      "utf8",
    );

    const ledger = await LandingSendsTestMain.attachWithDraftAccount(
      main.service,
      main.directory,
      new ManualSendsClock(),
      session,
    );
    ledgers.push(ledger);

    await launchDesktopDraftWindow(main, "w1", null);
    const [{ authMod, composerMod }, portMod] = await Promise.all([
      importDesktopStores(),
      import("@/lib/persist/landing-sends-port"),
    ]);

    const winSends = ledger.openWindow("w1");
    portMod.installDesktopLandingSends(winSends.landingSends);
    bindVerified(main, authMod.useAuthStore, ACCT_A, EMAIL_A);

    await vi.waitFor(async () => {
      await main.flush();
      const state = await readDiskRecordState(main.directory, COMPOSER_FILE);
      expect(state.ownerlessClaim).toBe(ACCT_A);
    });

    const scopeA = {
      accountId: ACCT_A,
      hostId: "host-1",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    };
    expect(
      portMod.returnDesktopDraftTake(scopeA, "msg-pre-update", {
        clientActionId: "act-pre-update",
      }),
    ).toBe("slot");

    await vi.waitFor(async () => {
      await main.flush();
      expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
        typed("Pre-update refused prompt"),
      );
    });

    const handBack = portMod.peekMainDraftHandBack(
      "msg-pre-update",
      "act-pre-update",
    );
    expect(handBack).not.toBeNull();
    if (handBack === null) {
      throw new Error("expected hand-back for upgraded pre-update take");
    }
    expect(handBack.returnedTo?.address.key).toBe(stampedKey(ACCT_A, CHAT_KEY));
    expect(composerMod.composerShowsHandBack(ADDRESS, handBack)).toBe("shown");

    bindVerified(main, authMod.useAuthStore, ACCT_B, EMAIL_B);
    expect(composerMod.composerShowsHandBack(ADDRESS, handBack)).toBe("hidden");
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toBeNull();
  });
});

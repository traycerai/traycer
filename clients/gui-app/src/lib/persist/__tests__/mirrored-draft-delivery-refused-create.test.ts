import {
  cleanup,
  installFifoTakeLocks,
  openRecoveryDrafts,
  openRendererBeforeSnapshot,
  start,
} from "./mirrored-draft-delivery.fixture";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FaultyLandingSendsFs } from "./landing-sends-test-main";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  composerDoc,
  holdComposerProjections,
  target,
} from "./mirrored-draft-delivery-test-support";

const FOLDER = "/work/app";
const OTHER = "Typed in the box meanwhile.";

/** A new bot's first message is on its way, and main has emptied the box. */
async function sentNewBot() {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
  });
  cleanup.push(() => void sends.close());
  // Wraps the window's bridge, so it goes in before the window opens.
  const notices = holdComposerProjections(main, "refused-create");
  cleanup.push(() => notices.release());
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "refused-create",
    sends,
  );
  renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const newBot = modal.useNewConversationModalStore;
  const { emptyLandingDraftWorkspaceSnapshot, useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  newBot.getState().setContent(address.epicId, MESSAGE_CONTENT);
  newBot.getState().setSettings(address.epicId, PICKED_SETTINGS);
  newBot
    .getState()
    .addResolvedFolders(address.epicId, emptyLandingDraftWorkspaceSnapshot(), [
      {
        path: FOLDER,
        name: "app",
        repoIdentifier: null,
        hostId: target.hostId,
      },
    ]);
  modal.recordNewChatAuthoredEdit(address.epicId);
  await main.flush();
  const box = () => newBot.getState().draftPatchesByEpicId[address.epicId];
  const patch = box();
  if (patch === undefined || patch.draftId === null)
    throw new Error("the New bot draft is not held");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("the draft has no take source");
  const chatId = "refused-chat";
  const scope = { ...address, ...target, chatId };
  const message = {
    hostId: target.hostId,
    userId: target.accountId,
    epicId: address.epicId,
    chatId,
    messageId: crypto.randomUUID(),
    clientActionId: crypto.randomUUID(),
    content: MESSAGE_CONTENT,
    browserAnnotations: [],
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    createdAt: Date.now(),
    workspace: patch.workspace,
    draftDeliveries: [{ draftId: patch.draftId, target, source }],
  };
  const { registerInitialChatHandoff, useInitialChatHandoffStore } =
    await import("@/stores/epics/initial-chat-handoff-store");
  expect(registerInitialChatHandoff(message)).toBe(true);
  expect(
    renderer.port.trackDesktopChatDraftSend(
      scope,
      message.messageId,
      message.draftDeliveries,
      message,
    ),
  ).toBe(true);
  await main.flush();
  expect(box()?.content ?? null).not.toEqual(MESSAGE_CONTENT);

  const { window } = await openRecoveryDrafts(ledger, "refused-create");
  renderer.port.installDesktopLandingSends(window.landingSends);
  cleanup.push(installFifoTakeLocks().restore);
  const { returnRefusedNewBotMessage } =
    await import("@/lib/epics/returned-new-bot-message");

  return {
    main,
    notices,
    box,
    drafts: () => useLandingDraftStore.getState().drafts,
    savedBox: async () => {
      await main.flush();
      return readFile(
        join(main.directory, "new-conversation-drafts.json"),
        "utf8",
      );
    },
    // Below what the box shows, as typing there does.
    typeBelow: (text: string) => {
      newBot.getState().setContent(address.epicId, {
        type: "doc",
        content: [
          ...(box()?.content?.content ?? []),
          ...composerDoc(text).content,
        ],
      });
      modal.recordNewChatAuthoredEdit(address.epicId);
    },
    typeInBox: (text: string) =>
      newBot.getState().setContent(address.epicId, composerDoc(text)),
    /** As the modal does on a refusal. */
    refuse: () => {
      returnRefusedNewBotMessage(scope, message, patch.draftId);
      useInitialChatHandoffStore
        .getState()
        .markFailedByAction(
          message,
          chatId,
          message.clientActionId,
          "Couldn't create the bot.",
        );
    },
    /** Starts saving what main could not put back, and resolves at its draft. */
    saveDisplaced: async () => {
      const saved = new Promise<void>((resolve) => {
        const stop = useLandingDraftStore.subscribe(({ drafts }) => {
          if (drafts.length === 0) return;
          stop();
          resolve();
        });
        cleanup.push(stop);
      });
      const { startHeldChatDraftTakes } =
        await import("@/lib/epics/held-chat-draft-takes");
      const startDriver = () => {
        cleanup.push(
          startHeldChatDraftTakes({
            clientFor: () => null,
            windowStartedAt: Date.now(),
          }),
        );
      };
      return { start: startDriver, saved };
    },
  };
}

it("puts a refused new bot's message, settings and folder in the box at once and draws an open box again", async () => {
  const o = await sentNewBot();
  const { useNewConversationModalOpenStore } =
    await import("@/stores/epics/new-conversation-modal-open-store");
  const request = {
    epicId: address.epicId,
    tabId: "tab-1",
    placement: null,
    parentId: null,
    hostId: null,
  };
  useNewConversationModalOpenStore.getState().open(request);
  const sent = {
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    workspace: { folders: [FOLDER] },
  };
  o.notices.hold();

  o.refuse();

  expect(o.box()).toMatchObject(sent);
  const reopened = useNewConversationModalOpenStore.getState().request;
  expect(reopened).toMatchObject(request);
  expect(reopened?.box).toBeDefined();

  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  await o.main.flush();

  expect(o.box()).toMatchObject(sent);
});

it.each([
  {
    aside: "folders set aside",
    otherFolder: "/work/other",
    keptWorkspace: { folders: ["/work/other"] },
  },
  {
    aside: "an empty workspace set aside",
    otherFolder: null,
    keptWorkspace: null,
  },
])(
  "keeps workspace null when a refused message with folders returns into a draft with $aside",
  async ({ otherFolder, keptWorkspace }) => {
    const o = await sentNewBot();
    const { useNewConversationModalStore } =
      await import("@/stores/epics/new-conversation-modal-store");
    const { emptyLandingDraftWorkspaceSnapshot } =
      await import("@/stores/home/landing-draft-store");
    const drafts = useNewConversationModalStore.getState();
    if (otherFolder !== null) {
      drafts.addResolvedFolders(
        address.epicId,
        emptyLandingDraftWorkspaceSnapshot(),
        [
          {
            path: otherFolder,
            name: "other",
            repoIdentifier: null,
            hostId: target.hostId,
          },
        ],
      );
    } else {
      drafts.setSettings(address.epicId, {
        ...PICKED_SETTINGS,
        model: "picked-after-send",
      });
    }
    drafts.keepWorkspaceAside(address.epicId);
    await o.main.flush();
    const expectKept = () => {
      expect(o.box()?.workspace).toBeNull();
      if (keptWorkspace === null) expect(o.box()?.keptWorkspace).toBeNull();
      else expect(o.box()?.keptWorkspace).toMatchObject(keptWorkspace);
    };
    expectKept();

    o.notices.hold();
    o.refuse();

    expect(o.box()?.content).toEqual(MESSAGE_CONTENT);
    expectKept();

    await o.main.flush();
    expect(o.notices.count()).toBeGreaterThan(0);
    o.notices.release();
    await o.main.flush();

    expect(o.box()?.content).toEqual(MESSAGE_CONTENT);
    expectKept();
  },
);

it("keeps the folder, the message and what is typed before main's copy of the box arrives", async () => {
  const o = await sentNewBot();
  o.notices.hold();
  o.refuse();
  // A key press comes in a later task than the refusal.
  await new Promise((done) => setImmediate(done));

  o.typeBelow(OTHER);
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  const saved = await o.savedBox();

  expect(o.box()).toMatchObject({
    content: {
      type: "doc",
      content: [
        ...(MESSAGE_CONTENT.content ?? []),
        ...composerDoc(OTHER).content,
      ],
    },
    workspace: { folders: [FOLDER] },
  });
  expect(saved).toContain(FOLDER);
  expect(saved).toContain("fix the login bug");
  expect(saved).toContain(OTHER);
});

it("keeps text in the box that main has not heard of and saves the refused message to Drafts", async () => {
  const o = await sentNewBot();
  const driver = await o.saveDisplaced();
  o.typeInBox(OTHER);

  o.refuse();
  driver.start();
  await driver.saved;
  await o.main.flush();

  expect(o.box()?.content).toEqual(composerDoc(OTHER));
  expect(o.drafts()).toHaveLength(1);
  expect(JSON.stringify(o.drafts()[0]?.content)).toContain("fix the login bug");
});

it.each([
  { computer: "the send's", pickedHost: target.hostId, folders: [FOLDER] },
  { computer: "another", pickedHost: "another-host", folders: [] },
])(
  "ends a waiting take's deadline at the refusal and saves one draft, its folder by whether $computer computer is picked",
  async ({ pickedHost, folders }) => {
    const o = await sentNewBot();
    const { composerSurfaceKey, useSurfaceHostSelectionStore } =
      await import("@/stores/host/surface-host-selection-store");
    const { browserTabId } = await import("@/lib/browser-tab-identity");
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(composerSurfaceKey(browserTabId()), pickedHost);
    const driver = await o.saveDisplaced();
    driver.start();
    // The driver has read the take and waits out the 90 s from the Send.
    await o.main.flush();
    expect(o.drafts()).toEqual([]);
    o.typeInBox(OTHER);

    o.refuse();
    await driver.saved;
    await o.main.flush();

    expect(o.drafts()).toHaveLength(1);
    const draft = o.drafts()[0];
    // On the desktop a Start-page draft's settings are kept beside it.
    const { useComposerRunSettingsStore } =
      await import("@/stores/composer/composer-run-settings-store");
    expect(
      useComposerRunSettingsStore.getState().landingRunSettingsByDraftId[
        draft.id
      ]?.settings,
    ).toEqual(PICKED_SETTINGS);
    expect(draft.workspace.folders).toEqual(folders);
    const content = JSON.stringify(draft.content);
    expect(content).toContain("fix the login bug");
    expect(content).toContain("Unsent — Couldn't create the bot.");
    expect(content).not.toContain("not confirmed after reconnect");
  },
);

import {
  cleanup,
  installFifoTakeLocks,
  openRecoveryDrafts,
  openRendererBeforeSnapshot,
  start,
} from "./mirrored-draft-delivery.fixture";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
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
const PICKED_HOST = { hostId: "picked-host", chosenBy: "person" } as const;

interface NewBotSend {
  /** The draft's own settings at Send; the message carries `PICKED_SETTINGS`. */
  readonly draftSettings: ChatRunSettings | null;
  /** What else the person chose in the draft before the Send. */
  readonly choiceAtSend:
    | "none"
    | "computer"
    | "folders-aside"
    | "default-account";
  /** Whether main's word of the emptied box reaches the window, or is held. */
  readonly mainsWord: "arrives" | "held";
}

/** A new bot's first message is on its way, and main has emptied the box. */
async function sentNewBot({
  draftSettings,
  choiceAtSend,
  mainsWord,
}: NewBotSend) {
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
  const preferences = await import("@/lib/persist/preference-storage");
  const admitted = () =>
    vi.waitFor(() =>
      expect(preferences.installedAccountPreferences()).toBe(target.accountId),
    );
  main.setSignedIn(target.accountId, "tester@example.test");
  preferences.bindAccountPreferences({
    accountId: target.accountId,
    legacyEmail: null,
  });
  await admitted();
  renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const newBot = modal.useNewConversationModalStore;
  const { emptyLandingDraftWorkspaceSnapshot, useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  newBot.getState().setContent(address.epicId, MESSAGE_CONTENT);
  newBot.getState().setSettings(address.epicId, draftSettings);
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
  if (choiceAtSend === "computer")
    newBot.getState().setPlacedHost(address.epicId, PICKED_HOST);
  if (choiceAtSend === "folders-aside")
    newBot.getState().keepWorkspaceAside(address.epicId);
  // No account was chosen for the settings the draft keeps.
  if (choiceAtSend === "default-account")
    newBot.getState().setAccountFollowsDefault(address.epicId, true);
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
    accountContext: { type: "PERSONAL" as const },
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
  if (mainsWord === "held") notices.hold();
  expect(
    renderer.port.trackDesktopChatDraftSend(
      scope,
      message.messageId,
      message.draftDeliveries,
      message,
    ),
  ).toBe(true);
  await main.flush();
  // Held, the window goes on showing the draft the message left in.
  expect(box()?.draftId === patch.draftId).toBe(mainsWord === "held");

  const { window } = await openRecoveryDrafts(ledger, "refused-create");
  renderer.port.installDesktopLandingSends(window.landingSends);
  cleanup.push(installFifoTakeLocks().restore);
  let backs = 0;
  const onBack = (): void => {
    backs += 1;
  };
  const { returnRefusedNewBotMessage } =
    await import("@/lib/epics/returned-new-bot-message");
  const lifetime = preferences.captureAccountWriteLifetime();

  return {
    main,
    notices,
    box,
    draftAtSend: patch,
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
    /** How often the window was told that the message is back. */
    backs: () => backs,
    mainForgotIt: () =>
      renderer.port.readDesktopChatDraftTakes(target.accountId)?.length === 0,
    /** The same account signs out and in again, in the same window. */
    signInAgain: async () => {
      main.setSignedOut();
      await main.flush();
      main.setSignedIn(target.accountId, "tester@example.test");
      await main.flush();
      await admitted();
    },
    /** As the modal does on a refusal. */
    refuse: () => {
      returnRefusedNewBotMessage(
        scope,
        message,
        patch.draftId,
        lifetime,
        onBack,
      );
      useInitialChatHandoffStore
        .getState()
        .markFailedByAction(
          message,
          chatId,
          message.clientActionId,
          "Couldn't create the bot.",
        );
    },
    /** The same account's other window, where the same driver runs. */
    openSibling: async () => {
      await openRendererBeforeSnapshot(main, ledger, "sibling", sends);
      const sibling = await openRecoveryDrafts(ledger, "sibling");
      const port = await import("@/lib/persist/landing-sends-port");
      port.installDesktopLandingSends(sibling.window.landingSends);
      const { startHeldChatDraftTakes } =
        await import("@/lib/epics/held-chat-draft-takes");
      return {
        drafts: () => sibling.landing.useLandingDraftStore.getState().drafts,
        /** Its own word that the message was not sent, before this window's. */
        returns: () =>
          port.returnDesktopDraftTake(scope, message.messageId, {
            clientActionId: message.clientActionId,
          }),
        start: () =>
          void cleanup.push(
            startHeldChatDraftTakes({
              clientFor: () => null,
              windowStartedAt: Date.now(),
            }),
          ),
      };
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

export { FOLDER, OTHER, PICKED_HOST, sentNewBot };

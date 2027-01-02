import {
  FOLDER,
  OTHER,
  sentNewBot,
} from "./mirrored-draft-delivery-refused-create.fixture";
import { expect, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestBridge } from "./desktop-state-test-bridge";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  composerDoc,
  target,
} from "./mirrored-draft-delivery-test-support";

const PICKED_AT_SEND = {
  draftSettings: PICKED_SETTINGS,
  choiceAtSend: "none",
  mainsWord: "arrives",
} as const;

it("puts a refused new bot's message, settings and folder in the box at once and draws an open box again", async () => {
  const o = await sentNewBot(PICKED_AT_SEND);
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

  expect(o.backs()).toBe(1);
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
    const o = await sentNewBot(PICKED_AT_SEND);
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
  const o = await sentNewBot(PICKED_AT_SEND);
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

it.each([
  {
    row: "without settings",
    draftSettings: null,
    choiceAtSend: "none" as const,
    followsDefault: true,
  },
  {
    row: "with settings on the default account",
    draftSettings: PICKED_SETTINGS,
    choiceAtSend: "default-account" as const,
    followsDefault: true,
  },
  {
    row: "with settings on a chosen account",
    draftSettings: PICKED_SETTINGS,
    choiceAtSend: "none" as const,
    followsDefault: false,
  },
])(
  "keeps text in the box that main has not heard of and saves the refused message to Drafts, sent from a row $row",
  async ({ draftSettings, choiceAtSend, followsDefault }) => {
    const o = await sentNewBot({
      draftSettings,
      choiceAtSend,
      mainsWord: "arrives",
    });
    const driver = await o.saveDisplaced();
    o.typeInBox(OTHER);

    o.refuse();
    expect(o.backs()).toBe(0);
    driver.start();
    await driver.saved;
    await o.main.flush();
    await vi.waitFor(() => expect(o.backs()).toBe(1));

    expect(o.box()?.content).toEqual(composerDoc(OTHER));
    expect(o.drafts()).toHaveLength(1);
    const draft = o.drafts()[0];
    expect(JSON.stringify(draft.content)).toContain("fix the login bug");
    const { useComposerRunSettingsStore } =
      await import("@/stores/composer/composer-run-settings-store");
    expect(
      useComposerRunSettingsStore.getState().landingRunSettingsByDraftId[
        draft.id
      ],
    ).toMatchObject({ settings: PICKED_SETTINGS, followsDefault });
  },
);

it.each([
  { computer: "the send's", pickedHost: target.hostId, folders: [FOLDER] },
  { computer: "another", pickedHost: "another-host", folders: [] },
])(
  "ends a waiting take's deadline at the refusal and saves one draft, its folder by whether $computer computer is picked",
  async ({ pickedHost, folders }) => {
    const o = await sentNewBot(PICKED_AT_SEND);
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

it.each([
  { session: "goes on", again: "never", backs: 1 },
  { session: "ended before the refusal", again: "before", backs: 0 },
  { session: "ended before the save", again: "after", backs: 0 },
])(
  "saves the refused message to Drafts once, and says so only in the session it was sent in: it $session",
  async ({ again, backs }) => {
    const o = await sentNewBot(PICKED_AT_SEND);
    const driver = await o.saveDisplaced();
    o.typeInBox(OTHER);
    if (again === "before") await o.signInAgain();
    o.refuse();
    if (again === "after") await o.signInAgain();
    driver.start();
    await driver.saved;
    await o.main.flush();
    await new Promise((done) => setImmediate(done));
    await o.main.flush();

    expect(o.drafts()).toHaveLength(1);
    expect(JSON.stringify(o.drafts())).toContain("fix the login bug");
    expect(o.backs()).toBe(backs);
  },
);

it("tells the window that was refused once the account's other window has saved the message to Drafts", async () => {
  const o = await sentNewBot(PICKED_AT_SEND);
  const driver = await o.saveDisplaced();
  const sibling = await o.openSibling();
  o.typeInBox(OTHER);
  // The sibling asks for the message's lock first.
  sibling.start();
  o.refuse();
  await Promise.resolve();
  driver.start();
  expect(o.backs()).toBe(0);

  await vi.waitFor(() => expect(o.backs()).toBe(1));
  expect(o.drafts()).toEqual([]);
  expect(JSON.stringify(sibling.drafts())).toContain("fix the login bug");
  await o.main.flush();
  expect(o.backs()).toBe(1);
});

it("tells nothing when the person clears the drafts before any window has saved the message", async () => {
  const o = await sentNewBot(PICKED_AT_SEND);
  const driver = await o.saveDisplaced();
  o.typeInBox(OTHER);
  o.refuse();
  await o.main.service.clear({ requestId: "clear-before-save" });
  driver.start();
  await o.main.flush();
  await new Promise((done) => setImmediate(done));

  expect(o.mainForgotIt()).toBe(true);
  expect(o.backs()).toBe(0);
  expect(o.drafts()).toEqual([]);
});

it("tells nothing once main has taken a clear that this window has not heard of", async () => {
  const o = await sentNewBot(PICKED_AT_SEND);
  const driver = await o.saveDisplaced();
  const sibling = await o.openSibling();
  o.typeInBox(OTHER);
  o.refuse();
  sibling.start();
  await vi.waitFor(() => expect(sibling.drafts()).toHaveLength(1));
  await o.main.flush();
  const taken = o.main.bridge.currentClearRevision() + 1;
  const clears = vi
    .spyOn(DesktopStateTestBridge.prototype, "currentClearRevision")
    .mockReturnValue(taken);
  onTestFinished(() => clears.mockRestore());
  driver.start();
  await new Promise((done) => setImmediate(done));

  expect(o.mainForgotIt()).toBe(true);
  expect(o.backs()).toBe(0);
});

it("tells the window that was refused when the account's other window saved the message first", async () => {
  const o = await sentNewBot(PICKED_AT_SEND);
  const sibling = await o.openSibling();
  o.typeInBox(OTHER);
  await o.main.flush();
  expect(sibling.returns()).toBe("displaced");
  sibling.start();
  await vi.waitFor(() => expect(sibling.drafts()).toHaveLength(1));
  await o.main.flush();
  expect(o.backs()).toBe(0);

  o.refuse();

  expect(o.backs()).toBe(1);
  expect(o.box()?.content).toEqual(composerDoc(OTHER));
  await o.main.flush();
  expect(o.backs()).toBe(1);
  expect(o.drafts()).toEqual([]);
  expect(sibling.drafts()).toHaveLength(1);
  expect(JSON.stringify(sibling.drafts())).toContain("fix the login bug");
});

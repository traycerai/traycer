import {
  FOLDER,
  PICKED_HOST,
  sentNewBot,
} from "./mirrored-draft-delivery-refused-create.fixture";
import { expect, it } from "vitest";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, target } from "./mirrored-draft-delivery-test-support";

const NEWER_SETTINGS = { ...PICKED_SETTINGS, model: "picked-after-send" };

interface RefusableSend {
  readonly main: DesktopStateTestMain;
  readonly notices: {
    readonly hold: () => void;
    readonly release: () => void;
    readonly count: () => number;
  };
  readonly refuse: () => void;
}

/** Refuse with main's notices held, check the box, then let them arrive. */
async function refuseAndHearMain(o: RefusableSend, check: () => void) {
  o.notices.hold();
  o.refuse();
  check();

  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  await o.main.flush();

  check();
}

it("keeps the message's settings and computer in a box that had neither at Send, also once main's copy arrives", async () => {
  const o = await sentNewBot({
    draftSettings: null,
    choiceAtSend: "none",
    mainsWord: "arrives",
  });
  expect(o.draftAtSend).toMatchObject({ settings: null, ownerHostId: null });

  await refuseAndHearMain(o, () => {
    expect(o.box()).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      workspace: { folders: [FOLDER] },
      ownerHostId: target.hostId,
    });
  });
});

it("keeps a model and a computer picked after Send that main has not heard of", async () => {
  const o = await sentNewBot({
    draftSettings: PICKED_SETTINGS,
    choiceAtSend: "none",
    mainsWord: "arrives",
  });
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const newBot = useNewConversationModalStore.getState();
  newBot.setSettings(address.epicId, NEWER_SETTINGS);
  newBot.setPlacedHost(address.epicId, PICKED_HOST);

  await refuseAndHearMain(o, () => {
    expect(o.box()).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: NEWER_SETTINGS,
      placedHost: PICKED_HOST,
      workspace: { folders: [FOLDER] },
    });
  });
});

it.each([
  { choice: "computer", choiceAtSend: "computer" as const },
  { choice: "set-aside folders", choiceAtSend: "folders-aside" as const },
])(
  "keeps the message's own $choice beside a model picked after Send",
  async ({ choiceAtSend }) => {
    const o = await sentNewBot({
      draftSettings: PICKED_SETTINGS,
      choiceAtSend,
      mainsWord: "arrives",
    });
    const { useNewConversationModalStore } =
      await import("@/stores/epics/new-conversation-modal-store");
    const kept =
      choiceAtSend === "computer"
        ? { placedHost: PICKED_HOST }
        : { workspace: null, keptWorkspace: o.draftAtSend.keptWorkspace };
    expect(o.draftAtSend).toMatchObject(kept);
    useNewConversationModalStore
      .getState()
      .setSettings(address.epicId, NEWER_SETTINGS);

    await refuseAndHearMain(o, () => {
      expect(o.box()).toMatchObject({
        content: MESSAGE_CONTENT,
        settings: NEWER_SETTINGS,
      });
    });
    // Only main holds these, so they come with its copy.
    expect(o.box()).toMatchObject(kept);
  },
);

it.each([
  {
    choice: "a computer",
    pick: "computer" as const,
    kept: { placedHost: PICKED_HOST },
  },
  {
    choice: "an empty workspace set aside",
    pick: "set-aside" as const,
    kept: { workspace: null, keptWorkspace: null },
  },
])(
  "keeps $choice picked after Send when the box has no settings or folders",
  async ({ pick, kept }) => {
    const o = await sentNewBot({
      draftSettings: PICKED_SETTINGS,
      choiceAtSend: "none",
      mainsWord: "arrives",
    });
    const { useNewConversationModalStore } =
      await import("@/stores/epics/new-conversation-modal-store");
    const newBot = useNewConversationModalStore.getState();
    // Both choices need a draft; setting no settings leaves a bare one.
    newBot.setSettings(address.epicId, NEWER_SETTINGS);
    newBot.setSettings(address.epicId, null);
    if (pick === "computer") newBot.setPlacedHost(address.epicId, PICKED_HOST);
    else newBot.keepWorkspaceAside(address.epicId);
    expect(o.box()).toMatchObject({ settings: null, workspace: null });

    await refuseAndHearMain(o, () => {
      expect(o.box()).toMatchObject({ content: MESSAGE_CONTENT, ...kept });
    });
  },
);

it("does not save the draft the message left in again while the window still shows it", async () => {
  const o = await sentNewBot({
    draftSettings: PICKED_SETTINGS,
    choiceAtSend: "none",
    mainsWord: "held",
  });
  const { readDesktopChatDraftTakes } =
    await import("@/lib/persist/landing-sends-port");

  o.refuse();
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  await o.main.flush();

  // A take main still holds is one the driver saves to Drafts.
  expect(readDesktopChatDraftTakes(target.accountId)).toEqual([]);
  expect(o.box()?.content).toEqual(MESSAGE_CONTENT);
});

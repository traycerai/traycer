import { beforeEach, describe, expect, it } from "vitest";
import { addMessageChoices } from "@/lib/sandboxes/pending-sandbox-send";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  restorePhoneNewChat,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";

const EPIC_ID = "epic-1";
const OWN_PICK = { ...PICKED_SETTINGS, profileId: "picked-since" };

function box() {
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
  return {
    settings: patch?.settings,
    followsDefault: patch?.accountFollowsDefault === true,
  };
}

beforeEach(() => {
  useNewConversationModalStore.getState().resetForTests();
});

describe("a message put back into the New bot box", () => {
  it.each([
    { send: { accountFollowsDefault: true as const }, followsDefault: true },
    { send: {}, followsDefault: false },
  ])(
    "brings its settings, following the default: $followsDefault",
    ({ send, followsDefault }) => {
      addMessageChoices(pendingSend(send), null, undefined);

      expect(box()).toEqual({ settings: PICKED_SETTINGS, followsDefault });
    },
  );

  it("keeps an account the person picked since the Send", () => {
    useNewConversationModalStore.getState().setSettings(EPIC_ID, OWN_PICK);

    addMessageChoices(
      pendingSend({ accountFollowsDefault: true }),
      null,
      undefined,
    );

    expect(box()).toEqual({ settings: OWN_PICK, followsDefault: false });
  });
});

describe("a message put back into the phone's New bot box", () => {
  function restore(mark: { readonly accountFollowsDefault?: true }): void {
    restorePhoneNewChat(EPIC_ID, {
      draftId: "returned-draft",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      ...mark,
      picked:
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
      captures: undefined,
      destination: null,
    });
  }

  it.each([
    { mark: { accountFollowsDefault: true as const }, followsDefault: true },
    { mark: {}, followsDefault: false },
  ])(
    "brings its settings, following the default: $followsDefault",
    ({ mark, followsDefault }) => {
      restore(mark);

      expect(box()).toEqual({ settings: PICKED_SETTINGS, followsDefault });
    },
  );

  it("keeps an account the person picked since the Send", () => {
    useNewConversationModalStore.getState().setSettings(EPIC_ID, OWN_PICK);

    restore({ accountFollowsDefault: true });

    expect(box()).toEqual({ settings: OWN_PICK, followsDefault: false });
  });
});

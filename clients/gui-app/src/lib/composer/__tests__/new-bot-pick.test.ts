import { beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  letGoOfStagedNewBotHost,
  pickNewBotHost,
} from "@/lib/composer/new-bot-pick";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

const EPIC = "epic-pick";
const SLEEPING_SANDBOX = "sbx-sleeping";
const OTHER_HOST = "pc-other";

const TEXT_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function stageSleepingSandbox(): string {
  const surfaceKey = newConversationSurfaceKey(EPIC);
  useStagedSandboxStore.getState().stage(surfaceKey, {
    kind: "existing",
    hostId: SLEEPING_SANDBOX,
    sandboxId: "sbx-1",
    name: "Sleeping sandbox",
    configuration: { kind: "personal" },
    verb: "resume",
  });
  return surfaceKey;
}

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  const drafts = useNewConversationModalStore.getState();
  drafts.setContent(EPIC, TEXT_DOC);
  drafts.setPlacedHost(EPIC, { hostId: SLEEPING_SANDBOX, chosenBy: "person" });
});

describe("pickNewBotHost", () => {
  it("keeps the pick with a draft that has only a model chosen, not with the task", () => {
    useNewConversationModalStore.getState().resetForTests();
    useNewConversationModalStore.getState().setSettings(EPIC, PICKED_SETTINGS);

    pickNewBotHost(EPIC, OTHER_HOST);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC]
        ?.placedHost,
    ).toEqual({ hostId: OTHER_HOST, chosenBy: "person" });
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey(EPIC)
      ],
    ).toBeUndefined();
  });
});

describe("letGoOfStagedNewBotHost", () => {
  it("drops the draft's own sleeping sandbox and keeps the task's pin on another host", () => {
    const surfaceKey = stageSleepingSandbox();
    const pinKey = newBotSurfaceKey(EPIC);
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, OTHER_HOST);

    letGoOfStagedNewBotHost(surfaceKey);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC]
        ?.placedHost,
    ).toBeUndefined();
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      OTHER_HOST,
    );
  });

  it.each([
    { label: "there is no task pin", pin: undefined },
    { label: "the task pin is on the sleeping sandbox", pin: SLEEPING_SANDBOX },
  ])(
    "clears both the draft's host and the task's pin when $label",
    ({ pin }) => {
      const surfaceKey = stageSleepingSandbox();
      const pinKey = newBotSurfaceKey(EPIC);
      if (pin !== undefined) {
        useSurfaceHostSelectionStore.getState().setSelection(pinKey, pin);
      }

      letGoOfStagedNewBotHost(surfaceKey);

      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC]
          ?.placedHost,
      ).toBeUndefined();
      expect(
        useSurfaceHostSelectionStore.getState().selections[pinKey],
      ).toBeUndefined();
    },
  );
});

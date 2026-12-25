import { beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  capturedTaskPin,
  letGoOfStagedNewBotHost,
} from "@/lib/composer/new-bot-pick";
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

describe("capturedTaskPin", () => {
  it("keeps a pin that moved to another host and back after capture", () => {
    const pinKey = newBotSurfaceKey(EPIC);
    const pins = useSurfaceHostSelectionStore.getState();
    pins.setSelection(pinKey, "pc-a");

    const release = capturedTaskPin(EPIC);
    pins.setSelection(pinKey, OTHER_HOST);
    pins.setSelection(pinKey, "pc-a");
    release();

    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      "pc-a",
    );
  });

  it("drops the pin when nothing changed after capture", () => {
    const pinKey = newBotSurfaceKey(EPIC);
    useSurfaceHostSelectionStore.getState().setSelection(pinKey, "pc-a");

    const release = capturedTaskPin(EPIC);
    release();

    expect(
      useSurfaceHostSelectionStore.getState().selections[pinKey],
    ).toBeUndefined();
  });
});

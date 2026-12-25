import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  capturedTaskPin,
  dropEmptyNewBotPick,
  letGoOfStagedNewBotHost,
  pickNewBotHost,
} from "@/lib/composer/new-bot-pick";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  forgetPlacementPick,
  placementPickedSince,
  supersedeReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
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

  it("shares one subscription across repeated captures until the pin changes", () => {
    const pinKey = newBotSurfaceKey(EPIC);
    const pins = useSurfaceHostSelectionStore.getState();
    pins.setSelection(pinKey, "pc-a");

    const subscribe = useSurfaceHostSelectionStore.subscribe;
    let added = 0;
    let ended = 0;
    const spy = vi
      .spyOn(useSurfaceHostSelectionStore, "subscribe")
      .mockImplementation((listener) => {
        added += 1;
        const stop = subscribe(listener);
        return () => {
          ended += 1;
          stop();
        };
      });
    onTestFinished(() => {
      spy.mockRestore();
    });

    capturedTaskPin(EPIC);
    capturedTaskPin(EPIC);
    capturedTaskPin(EPIC);

    expect(added).toBe(1);
    expect(ended).toBe(0);

    pins.setSelection(pinKey, OTHER_HOST);

    expect(ended).toBe(1);
  });

  it("keeps a re-picked same host when an earlier capture releases after it", () => {
    const pinKey = newBotSurfaceKey(EPIC);
    const pins = useSurfaceHostSelectionStore.getState();
    pins.setSelection(pinKey, "pc-a");

    const first = capturedTaskPin(EPIC);
    const second = capturedTaskPin(EPIC);

    first();
    pins.setSelection(pinKey, "pc-a");
    second();

    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      "pc-a",
    );
  });
});

describe("dropEmptyNewBotPick", () => {
  it("clears the task pin and placement pick when the box is closed and empty", () => {
    useNewConversationModalStore.getState().resetForTests();
    const surfaceKey = newConversationSurfaceKey(EPIC);
    const pinKey = newBotSurfaceKey(EPIC);
    const sentAt = Date.now() - 1;
    onTestFinished(() => {
      forgetPlacementPick(surfaceKey);
    });

    pickNewBotHost(EPIC, OTHER_HOST);
    supersedeReturnedSandbox(surfaceKey);
    expect(placementPickedSince(surfaceKey, sentAt)).toBe(true);
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      OTHER_HOST,
    );

    dropEmptyNewBotPick(EPIC);

    expect(placementPickedSince(surfaceKey, sentAt)).toBe(false);
    expect(
      useSurfaceHostSelectionStore.getState().selections[pinKey],
    ).toBeUndefined();
  });

  it.each([
    { why: "the draft is occupied", open: false },
    { why: "the box is open", open: true },
  ])("keeps the placement pick while $why", ({ open }) => {
    const surfaceKey = newConversationSurfaceKey(EPIC);
    const sentAt = Date.now() - 1;
    if (open) {
      useNewConversationModalStore.getState().resetForTests();
      useNewConversationModalOpenStore.getState().open({
        epicId: EPIC,
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    }
    onTestFinished(() => {
      useNewConversationModalOpenStore.getState().close();
      forgetPlacementPick(surfaceKey);
    });

    supersedeReturnedSandbox(surfaceKey);
    dropEmptyNewBotPick(EPIC);

    expect(placementPickedSince(surfaceKey, sentAt)).toBe(true);
  });
});

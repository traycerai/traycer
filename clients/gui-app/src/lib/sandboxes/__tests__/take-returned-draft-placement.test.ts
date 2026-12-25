import { afterEach, describe, expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  EPIC,
  FIRST,
  MESSAGE,
  TARGET,
  USER,
  cleanUp,
  during,
  returned,
} from "./take-returned-draft.fixture";

function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

describe("taking a returned message beside a host already on the New bot draft", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([
    {
      chosenBy: "person" as const,
      hostId: "picked-host",
      outcome:
        "keeps a computer already picked on the draft and drops the message's sandbox",
    },
    {
      chosenBy: "hold" as const,
      hostId: "held-host",
      outcome:
        "replaces a held host on the draft with the message's returned sandbox",
    },
  ])("$outcome", async ({ chosenBy, hostId }) => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const modal = await import("@/stores/epics/new-conversation-modal-store");
    const picked = { ...PICKED_SETTINGS, model: "gpt-6.1-mini" };
    const placedHost = { hostId, chosenBy };
    const drafts = modal.useNewConversationModalStore.getState();
    drafts.setSettings(EPIC, picked);
    drafts.setPlacedHost(EPIC, placedHost);
    await m.main.flush();
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    const box = w.newBot();
    expect(box).toMatchObject({
      content: composerDoc(FIRST),
      settings: picked,
    });
    if (chosenBy === "person") {
      expect(box?.placedHost).toEqual(placedHost);
      expect(box?.returnedSandbox ?? null).toBeNull();
    } else {
      expect(box?.placedHost).toBeUndefined();
      expect(box?.returnedSandbox).toEqual({
        target: TARGET,
        clientRequestId: null,
        userId: USER,
      });
    }
  });
});

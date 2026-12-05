import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";

it("projects sibling retirement into the mounted modal and starts the next edit empty", async () => {
  window.localStorage.clear();
  testState.editorRef = null;
  const main = await DesktopStateTestMain.create();
  onTestFinished(() => main.close());
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  onTestFinished(() => ledger.close());
  const modal = await openModalWindow(
    main,
    {
      install: async () => {
        const port = await import("@/lib/persist/landing-sends-port");
        port.installDesktopLandingSends(ledger.openWindow("w2").landingSends);
      },
    },
    onTestFinished,
  );
  modal.type("send this once");
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const draftId =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.draftId;
  if (draftId === undefined || draftId === null)
    throw new Error("expected a modal draft");
  await main.flush();
  expect(modal.editorText()).toBe("send this once");

  const sibling = ledger.openWindow("w1");
  await modal.act(() => {
    sibling.landingSends.call({
      kind: "retire-draft",
      draftId,
      clearRevision: 0,
      hostDeleted: false,
      hostDelivered: true,
      deleteTarget: { hostId: "host-a", accountId: "user-1" },
    });
    return main.flush();
  });
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(modal.draftText()).toBeNull();
  expect(modal.editorText()).toBe("");
  modal.type("new text");
  expect(modal.draftText()).toBe("new text");
});

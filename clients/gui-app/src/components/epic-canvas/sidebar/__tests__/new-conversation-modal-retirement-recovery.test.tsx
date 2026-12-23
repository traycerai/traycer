import { testState } from "./new-conversation-modal-test-mocks";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";

it("updates a live mounted modal when a held mirrored draft becomes available again", async () => {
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

  const path = join(main.directory, "new-conversation-drafts.json");
  const prior = await readFile(path, "utf8");
  expect(prior).toContain("send this once");
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("temporarily unreadable retirement ledger");
  });
  await modal.act(() => {
    ledger.store.load();
    return main.flush();
  });
  expect(modal.draftText()).toBeNull();
  expect(modal.editorText()).toBe("");

  const held = await readFile(path, "utf8");
  expect.soft(held).toBe(prior);
  read.mockRestore();
  await modal.act(() => {
    ledger.store.load();
    return main.flush();
  });
  expect(ledger.store.retiredState(draftId)).toBe("live");
  const after = await readFile(path, "utf8");
  expect.soft(after).toContain("send this once");
  expect.soft(modal.draftText()).toBe("send this once");
  expect(modal.editorText()).toBe("send this once");
});

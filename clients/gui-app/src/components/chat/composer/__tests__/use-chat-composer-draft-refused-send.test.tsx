import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { typeInto } from "./composer-editor-dom-support";

const ACCOUNT_ID = "acct-a";
const EMAIL = "a@example.test";
const ADDRESS = { epicId: "epic-1", chatId: "chat-1" };
const HOST_ID = "host-1";
const SCOPE = { accountId: ACCOUNT_ID, hostId: HOST_ID, ...ADDRESS };

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  Reflect.deleteProperty(globalThis, "runnerHost");
});

it("shows each refused message in the box it was sent from", async () => {
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createWithSession(session);
  onTestFinished(() => main.quit());
  const ledger = await LandingSendsTestMain.attachWithDraftAccount(
    main.service,
    main.directory,
    new ManualSendsClock(),
    session,
  );
  onTestFinished(() => ledger.close());
  await launchDesktopDraftWindow(main, "w1", null);
  const [{ useAuthStore }, composer, port, { ComposerDraftEditorHarness }] =
    await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/lib/persist/landing-sends-port"),
      import("./composer-draft-test-support"),
    ]);
  const { landingSends } = ledger.openWindow("w1");
  port.installDesktopLandingSends(landingSends);
  main.setSignedIn(ACCOUNT_ID, EMAIL);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: ACCOUNT_ID, userName: ACCOUNT_ID, email: EMAIL },
      { userId: ACCOUNT_ID, username: ACCOUNT_ID },
      [],
    );
  const ready = Promise.withResolvers<void>();
  render(
    <ComposerDraftEditorHarness
      chatId={ADDRESS.chatId}
      epicId={ADDRESS.epicId}
      hostId={HOST_ID}
      editorRef={{ current: null }}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={ready.resolve}
    />,
  );
  await ready.promise;
  const box = screen.getByRole("textbox", { name: "test" });

  const sendAndRefuse = async (messageId: string): Promise<void> => {
    await main.flush();
    const source = composer.composerDraftTakeSource(ADDRESS);
    const { draftId } = composer.readComposerDraftSnapshot(ADDRESS);
    if (source === undefined || draftId === null)
      throw new Error("the box has no draft to send");
    expect(
      landingSends.call({
        kind: "track-chat-draft-send",
        send: {
          ...SCOPE,
          messageId,
          clientActionId: messageId,
          drafts: [
            {
              draftId,
              target: { hostId: HOST_ID, accountId: ACCOUNT_ID },
              source,
            },
          ],
        },
      }).kind,
    ).toBe("chat-draft-send-tracked");
    // The box empties at once, before main's own change to the draft arrives.
    act(() => {
      composer.detachComposerDraftAfterDispatch(ADDRESS);
    });
    expect(box.textContent).toBe("");
    await main.flush();
    expect(
      port.returnDesktopDraftTake(SCOPE, messageId, {
        clientActionId: messageId,
      }),
    ).toBe("slot");
    await main.flush();
  };

  typeInto(box, "First");
  await sendAndRefuse("message-1");
  await waitFor(() => {
    expect(box.textContent).toBe("First");
  });

  typeInto(box, " again");
  await sendAndRefuse("message-2");
  await waitFor(() => {
    expect(box.textContent).toBe("First again");
  });
});

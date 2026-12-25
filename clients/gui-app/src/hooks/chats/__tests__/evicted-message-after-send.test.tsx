import { act, render, renderHook, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  boxText,
  CARDS,
  otherChat,
  PUT_IN,
  typeInto,
  windowAfterSend,
} from "@/lib/persist/__tests__/filled-after-send.fixture";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  target,
} from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";

vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const { requireTeamHostClient } =
    await import("@/components/settings/environment/__tests__/team-configuration-test-support");
  return { useHostClientForHostId: () => requireTeamHostClient() };
});

const harness = createMirroredDraftDeliveryHarness();

/** A chat tile of the window opened last, holding a message for a chat its computer unloaded. */
async function tileHoldingMessage() {
  const page =
    await import("@/components/settings/environment/__tests__/team-configuration-test-support");
  const { useEvictedChatSend } =
    await import("@/hooks/chats/use-evicted-chat-send");
  const { Toaster } = await import("@/components/ui/sonner");
  const { auth, Wrapper } = page.mountTeamPage(page.poolSource("owner"), {
    "epic.hydrateChat": () => new Promise(() => undefined),
  });
  act(() => {
    auth.applyExternalSession(
      page.authSessionForUser(target.accountId, "evicted-message-session"),
    );
  });
  onTestFinished(render(<Toaster />).unmount);
  const { result, unmount } = renderHook(
    () =>
      useEvictedChatSend({
        ...address,
        hostId: mockLocalHostEntry.hostId,
        served: true,
        held: true,
        reopenRefusedHost: null,
      }),
    { wrapper: Wrapper },
  );
  const content = composerDoc(PUT_IN);
  act(() => {
    expect(
      result.current.park(
        {
          content,
          files: NO_FILES,
          contentText: PUT_IN,
          attachments: [],
          settings: PICKED_SETTINGS,
          deliveryPolicy: "auto",
          restartConfirmed: false,
          restore: { content, browserAnnotations: CARDS },
        },
        { type: "user", userId: target.accountId },
      ),
    ).toBe(true);
  });
  return { close: unmount };
}

it("after a send, keeps a message its closed tile gave back, cards included, through a draft change in another chat", async () => {
  const { main, renderer } = await windowAfterSend(harness);
  const tile = await tileHoldingMessage();

  tile.close();
  await main.flush();
  typeInto(renderer, otherChat, "Typed on in the other chat");
  await main.flush();

  expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: composerDoc(PUT_IN),
    browserAnnotations: CARDS,
  });
});

it("keeps text another window typed that this one has not heard of, and quotes the message in a notice", async () => {
  const { main, ledger, renderer: sibling } = await windowAfterSend(harness);
  const projections = holdComposerProjections(main, "w2");
  harness.cleanup.push(() => projections.release());
  const renderer = await harness.openRenderer(main, ledger, "w2");
  const tile = await tileHoldingMessage();
  projections.hold();
  typeInto(sibling, address, "Newer text");
  await main.flush();
  expect(boxText(renderer, address)).not.toContain("Newer text");

  tile.close();
  expect(
    await screen.findByText(/It was not put back in the composer/),
  ).toBeTruthy();
  expect(screen.getByText(new RegExp(PUT_IN))).toBeTruthy();
  projections.release();
  await main.flush();
  for (const window of [renderer, sibling]) {
    expect(boxText(window, address)).toContain("Newer text");
    expect(boxText(window, address)).not.toContain(PUT_IN);
  }
});

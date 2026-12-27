import { expect, it, vi } from "vitest";
import {
  address,
  composerDoc,
  target,
} from "./mirrored-draft-delivery-test-support";
import {
  createSharedDraftRaceHarness,
  textOf,
  typeInWindow,
} from "./chat-draft-send-mirror-race.fixture";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";

const { harness, createHost } = createSharedDraftRaceHarness();

it.each(["same edit", "different edit"] as const)(
  "retires only the submitted desktop edit after an unanswered save and a sibling sends the %s",
  async (submitted) => {
    const { main, ledger, renderer: first } = await harness.start();
    const host = createHost(null, target.hostId);
    const { session } = await host.attach(first, "w1", harness.cleanup);
    const bridge = vi.spyOn(first.landingSends, "call");
    harness.cleanup.push(() => bridge.mockRestore());
    ledger.loseNextReply("w1", "claim-composer-save");

    const local = "Keep these notes here";
    typeInWindow(first, local);
    await main.flush();
    const before = first.composer.readComposerDraftSnapshot(address);
    if (before.draftId === null) throw new Error("expected an unsaved draft");
    await session.flush([before.draftId]);
    expect(bridge).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "claim-composer-save",
        draftId: before.draftId,
      }),
    );
    expect(host.writes).toEqual([]);

    const second = await harness.openRenderer(main, ledger, "w2");
    const text = submitted === "same edit" ? local : "Send just this message";
    if (submitted === "different edit") {
      typeInWindow(second, text);
      await main.flush();
    }
    sendFromWindow(second);
    await main.flush();
    expect(
      second.session.sent.filter((frame) => frame.kind === "send"),
    ).toMatchObject([{ content: composerDoc(text) }]);
    expect(textOf(first)).toBe(submitted === "same edit" ? "" : local);
    if (submitted === "different edit") {
      sendFromWindow(first);
      await main.flush();
      expect(
        first.session.sent.filter((frame) => frame.kind === "send"),
      ).toMatchObject([{ content: composerDoc(local) }]);
      expect(textOf(first)).toBe("");
    }
  },
);

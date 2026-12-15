import { expect, it, onTestFinished, vi } from "vitest";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  installDesktopLandingSends,
  desktopLandingDraftPresentation,
  useLandingSendStamps,
} from "../landing-sends-port";

it.each([false, true])(
  "opens delivery state before hydration with lost retirement reply = %s",
  async (lost) => {
    const main = await LandingSendsTestMain.start(null);
    onTestFinished(() => main.remove());
    const first = main.openWindow("writer").landingSends;
    const draftId = "previous-draft";
    first.call({
      kind: "retire-draft",
      draftId,
      clearRevision: 0,
      hostDeleted: false,
      deleteTarget: { accountId: "person", hostId: "host" },
    });
    const reader = main.openWindow("reader").landingSends;
    const calls = vi.spyOn(reader, "call");
    if (lost) main.loseNextReply("reader", "retirement-view");
    installDesktopLandingSends(reader);
    expect(desktopLandingDraftPresentation(draftId, undefined)).toBe(
      lost ? "unavailable" : "retired",
    );
    expect(useLandingSendStamps.getState().view?.deliveries).toContainEqual(
      expect.objectContaining({ draftId }),
    );
    expect(calls.mock.calls.map(([request]) => request.kind)).toEqual(
      lost ? ["retirement-view", "list"] : ["retirement-view"],
    );
  },
);

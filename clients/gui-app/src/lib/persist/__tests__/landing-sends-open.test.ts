import { expect, it, onTestFinished, vi } from "vitest";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  installDesktopLandingSends,
  desktopLandingDraftPresentation,
  useLandingSendStamps,
} from "../landing-sends-port";

it("opens both retirement and delivery state in a single main call before store hydration", async () => {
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
  installDesktopLandingSends(reader);
  expect(desktopLandingDraftPresentation(draftId, undefined)).toBe("retired");
  expect(useLandingSendStamps.getState().view?.deliveries).toContainEqual(
    expect.objectContaining({ draftId }),
  );
  expect(calls).toHaveBeenCalledTimes(1);
});

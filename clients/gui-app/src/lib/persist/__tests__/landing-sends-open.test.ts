import { expect, it, onTestFinished, vi } from "vitest";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  installDesktopLandingSends,
  desktopLandingDraftPresentation,
  useLandingSendStamps,
} from "../landing-sends-port";

it.each(["combined", "lost", "snapshot only", "held"])(
  "opens delivery state before hydration with a %s retirement reply",
  async (mode) => {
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
    const call = reader.call.bind(reader);
    const calls = vi.spyOn(reader, "call");
    if (mode === "snapshot only" || mode === "held")
      calls.mockImplementationOnce((request) => {
        const answer = call(request);
        if (answer.kind !== "retirement-view")
          throw new Error("expected snapshot");
        if (mode === "held") return { ...answer, deliveries: null };
        return { kind: answer.kind, snapshot: answer.snapshot };
      });
    if (mode === "lost") main.loseNextReply("reader", "retirement-view");
    installDesktopLandingSends(reader);
    expect(desktopLandingDraftPresentation(draftId, undefined)).toBe(
      mode === "lost" ? "unavailable" : "retired",
    );
    if (mode === "held")
      expect(useLandingSendStamps.getState().view).toBeNull();
    else
      expect(useLandingSendStamps.getState().view?.deliveries).toContainEqual(
        expect.objectContaining({ draftId }),
      );
    expect(calls.mock.calls.map(([request]) => request.kind)).toEqual(
      mode === "lost" || mode === "snapshot only"
        ? ["retirement-view", "list"]
        : ["retirement-view"],
    );
  },
);

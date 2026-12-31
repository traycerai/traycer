import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { setupLandingComposerActions } from "./use-landing-composer-actions.fixture";
import { ACCOUNT, DESTINATION } from "./marked-draft-move-desktop.fixture";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

setupLandingComposerActions();

it("announces only the active landing id before projection and releases it on leaving", async ({
  signal,
}) => {
  const bound = await openBoundLandingWindow(signal, {
    accountId: ACCOUNT,
    windowId: DESTINATION,
    directory: null,
    bindSends: true,
  });
  const calls = vi.spyOn(bound.sends, "call");
  const actions = useLandingDraftStore.getState();
  const first = actions.createDraft(null);
  actions.setDraftContent(first, typed("private text"), null);
  const second = actions.createDraft(null);
  actions.clearActiveDraft();
  expect(
    calls.mock.calls
      .map(([request]) => request)
      .filter(({ kind }) => kind === "landing-view"),
  ).toEqual([
    { kind: "landing-view", draftId: first },
    { kind: "landing-view", draftId: second },
    { kind: "landing-view", draftId: null },
  ]);
});

import { afterEach, expect, it } from "vitest";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  projectLandingDraftForDesktop,
  resetLandingDraftsForTests,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  draft,
  openWorld,
} from "../../../../../../desktop/src/electron-main/ipc/__tests__/pending-landing-return-main-retire-recheck.test-support";
import type { JsonContent } from "@traycer/protocol/common/registry";

afterEach(() => {
  setLandingDraftDesktopProjectionBridge(null);
  resetLandingDraftsForTests();
  useAuthStore.getState().setSignedOut();
});

it("removes a returned draft after the GUI reopens and projects an edit", async () => {
  let world = await openWorld("late", draft);
  try {
    await world.remove();
    await world.openSibling();
    world = await world.reload();
    expect(world.absence()).toBe("source-absent");
    const prepared = await world.prepareReturn();
    expect(prepared).toMatchObject({ kind: "prepared" });
    expect(world.finishReturn(prepared)).toBe("committed");
    const [returned] = world.drafts();
    expect(returned.returnedMirror).toBeDefined();

    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "alice", userName: "Alice", email: "alice@example.test" },
        { userId: "alice", username: "alice" },
        [],
      );
    let writing = Promise.resolve();
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        writing = writing.then(() => world.writeWriter(patch));
        return writing;
      },
      flush: () => writing,
      dispose: () => undefined,
    });
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: world.drafts(),
      activeLandingDraftId: null,
    });
    useLandingDraftStore.getState().openDraft(returned.id);
    const editedContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited after return" }],
        },
      ],
    };
    useLandingDraftStore
      .getState()
      .setDraftContent(returned.id, editedContent, null);
    await flushLandingDraftProjection();

    const live = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === returned.id);
    if (live === undefined) throw new Error("returned draft did not hydrate");
    const projected = projectLandingDraftForDesktop(live);
    expect(projected).not.toHaveProperty("returnedMirror");
    expect(world.drafts()[0].returnedMirror).toEqual(returned.returnedMirror);
    expect(
      await world.removeReturnedSource({
        ...projected,
        content: returned.content,
      }),
    ).toBe(false);
    expect(await world.removeReturnedSource(projected)).toBe(true);
    expect(world.drafts()).toEqual([]);
    expect(world.siblingDrafts()).toEqual([]);
  } finally {
    await world.close();
  }
});

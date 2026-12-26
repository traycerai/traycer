/**
 * Typed text whose returned message went to another window, or whose account
 * ended while it waited for the message.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  ROUND_MS,
  TYPED,
  TYPED_DRAFT,
  giveMessageBack,
  opened,
  pass,
  within,
} from "./returned-draft-gone.fixture";
import {
  DRAFT,
  FIRST,
  USER,
  cleanUp,
  during,
  giveBack,
  onCleanUp,
  openWindow,
} from "./take-returned-draft.fixture";

describe("a returned message that came back in another window", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  /**
   * The task has no tab left in this window, and main gave the message to
   * the Start page of another one.
   */
  async function sentBackElsewhere(overrides: Partial<PendingSandboxSend>) {
    const o = await opened(overrides, composerDoc(TYPED));
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    await openWindow(o.m, "w2");
    await expect(
      during(o.m, giveBack(o.m, "w2", composerDoc(FIRST))),
    ).resolves.toBe(true);
    expect(
      useEpicCanvasStore.getState().discardTabState("tab-1"),
    ).not.toBeNull();
    o.endSend();
    return o;
  }

  it("puts the typed text in the task's New bot draft within one round of looking", async () => {
    const o = await sentBackElsewhere({});

    await within(o.m, ROUND_MS, () => o.record() === null);

    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.w.startPageIds()).toEqual([]);
  });

  it("puts the typed text in a Start-page draft of its own within one round of looking when its task was never confirmed", async () => {
    const o = await sentBackElsewhere({ epicConfirmed: false });

    await within(o.m, ROUND_MS, () => o.record() === null);

    expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
    expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
      content: composerDoc(TYPED),
      closed: true,
    });
    expect(o.w.newBot()).toBeUndefined();
  });
});

describe("a wait for a returned message that its account ends", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each(["before", "after"] as const)(
    "writes nothing for local app state cleared %s the held send is gone",
    async (order) => {
      const o = await opened({}, composerDoc(TYPED));
      if (order === "after") {
        o.endSend();
        await pass(o.m, 1_000);
        expect(o.record()?.ended).toBe("returning");
      }

      await during(o.m, o.m.main.service.clear({ requestId: "clear" }));
      // At once, not at the end of a wait or of the send.
      expect(o.record()).toBeNull();
      if (order === "before") o.endSend();
      // Main binds the window's Start page anew for the cleared state.
      const preferences = await import("@/lib/persist/preference-storage");
      await during(
        o.m,
        vi.waitFor(() =>
          expect(preferences.desktopWriteAdmission()).not.toBeNull(),
        ),
      );
      const admission = preferences.desktopWriteAdmission();
      if (admission === null) throw new Error("no write admission");
      await expect(
        during(
          o.m,
          o.m.ledger.windows.bindLandingAccount(
            o.w.windowId,
            USER,
            admission.admissionId,
          ),
        ),
      ).resolves.toBe(true);
      await giveMessageBack(o.m, o.w);
      await pass(o.m, 2 * ROUND_MS);

      expect(o.w.newBot()).toBeUndefined();
      expect(o.w.startPageDrafts()).toMatchObject([
        { id: DRAFT, content: composerDoc(FIRST) },
      ]);
      expect(o.w.startPageIds()).toEqual([DRAFT]);
    },
  );

  /**
   * Counts how often the next window asks to take the returned draft. A caller
   * that asks without pause never yields, so it is stopped after a few.
   */
  function countTakes(): { count: number } {
    const takes = { count: 0 };
    vi.doMock("@/lib/sandboxes/take-returned-draft", async (importOriginal) => {
      const actual =
        await importOriginal<
          typeof import("@/lib/sandboxes/take-returned-draft")
        >();
      return {
        ...actual,
        takeReturnedDraft: (
          message: Parameters<typeof actual.takeReturnedDraft>[0],
        ) => {
          takes.count += 1;
          if (takes.count > 20) throw new Error("asked over and over");
          return actual.takeReturnedDraft(message);
        },
      };
    });
    onCleanUp(() => {
      vi.doUnmock("@/lib/sandboxes/take-returned-draft");
    });
    return takes;
  }

  it("stops asking for the draft once another account is signed in", async () => {
    const takes = countTakes();
    const o = await opened({}, composerDoc(TYPED));
    o.endSend();
    await pass(o.m, 1_000);

    o.w.signInAs("user-b");
    await pass(o.m, 3 * ROUND_MS);

    expect(takes.count).toBe(1);
    expect(o.record()).toBeNull();
    expect(o.w.newBot()).toBeUndefined();
    expect(o.w.startPageIds()).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";

/** Main's per-window state as `PerWindowState.update` keeps it, acknowledging each applied patch. */
function mainWindowState(): {
  readonly state: Record<string, unknown>;
  readonly sent: DesktopPerWindowStatePatch[];
  refuseNext: boolean;
  readonly update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>;
} {
  const target = {
    state: {} as Record<string, unknown>,
    sent: [] as DesktopPerWindowStatePatch[],
    refuseNext: false,
    update: (patch: DesktopPerWindowStatePatch): Promise<unknown> => {
      target.sent.push(patch);
      if (target.refuseNext) {
        target.refuseNext = false;
        return Promise.reject(new Error("projection refused"));
      }
      for (const [key, value] of Object.entries(patch)) {
        if (key === "canvasByTabId") {
          target.state.canvasByTabId = {
            ...(target.state.canvasByTabId as Record<string, unknown>),
            ...(value as Record<string, unknown>),
          };
        } else {
          target.state[key] = value;
        }
      }
      return Promise.resolve({ revision: target.sent.length });
    },
  };
  return target;
}

describe("createDesktopPerWindowProjectionBridge", () => {
  it("sends a patch when the task that made it ends, with no timer", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);

    const first = bridge.update({ activeLandingDraftId: "draft-a" });
    const second = bridge.update({ activeTabId: "tab-a" });
    expect(main.sent).toEqual([]);
    await Promise.resolve();

    expect(main.sent).toEqual([
      { activeTabId: "tab-a", activeLandingDraftId: "draft-a" },
    ]);
    await expect(Promise.all([first, second])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    bridge.dispose();
  });

  it("resends a refused value on flush, so a later flush never answers for an edit main lost", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);

    main.refuseNext = true;
    await expect(
      bridge.update({ activeLandingDraftId: "draft-typed" }),
    ).rejects.toThrow("projection refused");
    await expect(bridge.flush()).resolves.toBeUndefined();

    expect(main.state.activeLandingDraftId).toBe("draft-typed");
    bridge.dispose();
  });

  it("treats an answer without an acknowledgement as not applied", async () => {
    const main = mainWindowState();
    const update = main.update;
    let unacknowledged = true;
    const bridge = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        if (!unacknowledged) return update(patch);
        unacknowledged = false;
        return Promise.resolve(undefined);
      },
    });

    await expect(bridge.update({ activeTabId: "tab-a" })).rejects.toThrow(
      "main did not apply",
    );
    await bridge.flush();
    expect(main.state.activeTabId).toBe("tab-a");
    bridge.dispose();
  });

  it("does not resend an acknowledged value that main has changed since", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);
    await bridge.update({
      landingDrafts: [],
      canvasByTabId: { "tab-a": { layout: "acknowledged" } },
    });
    // Main moves the window's last draft elsewhere and prunes its row.
    main.state.landingDrafts = ["pruned-by-main"];

    main.refuseNext = true;
    await expect(
      bridge.update({ canvasByTabId: { "tab-b": { layout: "refused" } } }),
    ).rejects.toThrow("projection refused");
    await bridge.flush();

    expect(main.state.landingDrafts).toEqual(["pruned-by-main"]);
    expect(main.state.canvasByTabId).toEqual({
      "tab-a": { layout: "acknowledged" },
      "tab-b": { layout: "refused" },
    });
    expect(main.sent.at(-1)).toEqual({
      canvasByTabId: { "tab-b": { layout: "refused" } },
    });
    bridge.dispose();
  });
});

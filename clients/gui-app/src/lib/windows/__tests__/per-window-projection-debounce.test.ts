import { describe, expect, it } from "vitest";
import {
  createDesktopPerWindowProjectionBridge,
  drainActiveDesktopPerWindowProjection,
  setActiveDesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";

/**
 * Main's per-window state as `PerWindowState.update` keeps it: a patch is
 * applied before its write, so a failed write rejects an applied patch, and
 * an unknown window answers nothing and applies nothing.
 */
function mainWindowState(): {
  readonly state: Record<string, unknown>;
  readonly sent: DesktopPerWindowStatePatch[];
  ignoreNext: boolean;
  failWrites: number;
  readonly update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>;
} {
  const target = {
    state: {} as Record<string, unknown>,
    sent: [] as DesktopPerWindowStatePatch[],
    ignoreNext: false,
    failWrites: 0,
    update: (patch: DesktopPerWindowStatePatch): Promise<unknown> => {
      target.sent.push(patch);
      if (target.ignoreNext) {
        target.ignoreNext = false;
        return Promise.resolve(undefined);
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
      if (target.failWrites > 0) {
        target.failWrites -= 1;
        return Promise.reject(new Error("write failed"));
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

  it("keeps draft operations ordered across coalescing and unapplied sends", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);

    const remove = {
      kind: "remove",
      draftId: "draft-a",
      ownershipEpoch: null,
    } as const;
    const observe = { kind: "observe-delete", draftId: "draft-a" } as const;
    const link = {
      kind: "link",
      draftId: "draft-b",
      predecessor: "draft-a",
    } as const;
    main.ignoreNext = true;
    await expect(
      Promise.all([
        bridge.update({
          landingDraftEdits: [remove],
          landingLineageEdits: [observe],
        }),
        bridge.update({ landingLineageEdits: [link] }),
      ]),
    ).rejects.toThrow("main did not apply");
    await bridge.flush();
    await bridge.flush();

    expect(main.sent).toEqual([
      { landingDraftEdits: [remove], landingLineageEdits: [observe, link] },
      { landingDraftEdits: [remove], landingLineageEdits: [observe, link] },
    ]);
    bridge.dispose();
  });

  it("does not resend a value main applied but could not write; flush answers with main's next write", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);

    main.failWrites = 1;
    await expect(
      bridge.update({ activeLandingDraftId: "draft-b" }),
    ).rejects.toThrow("write failed");
    // Main moves draft-b to another window and points this one elsewhere.
    main.state.activeLandingDraftId = "draft-a";

    main.failWrites = 1;
    await expect(bridge.flush()).rejects.toThrow("write failed");
    await expect(bridge.flush()).resolves.toBeUndefined();

    expect(main.state.activeLandingDraftId).toBe("draft-a");
    expect(main.sent.slice(1)).toEqual([{}, {}]);
    await bridge.flush();
    expect(main.sent).toHaveLength(3);
    bridge.dispose();
  });

  it("keeps only recovery confirmation owed after a rejected mixed patch", async () => {
    const sent: DesktopPerWindowStatePatch[] = [];
    const bridge = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        sent.push(patch);
        return sent.length <= 2
          ? Promise.reject(new Error("main did not receive the confirmation"))
          : Promise.resolve({ revision: 1 });
      },
    });
    const confirm = {
      kind: "confirm-recovery",
      draftId: "draft-a",
      token: "token-a",
      clearRevision: 0,
    } as const;
    const remove = {
      kind: "remove",
      draftId: "draft-a",
      ownershipEpoch: null,
    } as const;
    const original = { landingDraftEdits: [confirm, remove] };
    await expect(bridge.update(original)).rejects.toThrow(
      "main did not receive the confirmation",
    );
    await expect(bridge.flush()).rejects.toThrow(
      "main did not receive the confirmation",
    );
    await bridge.flush();
    await bridge.flush();
    expect(sent).toEqual([
      original,
      { landingDraftEdits: [confirm] },
      { landingDraftEdits: [confirm] },
    ]);
    bridge.dispose();
  });

  it("lets a later same-admission flush proceed after a refused recovery create and concurrent flush", async () => {
    const main = mainWindowState();
    const sent: DesktopPerWindowStatePatch[] = [];
    let refuseCreate = true;
    const bridge = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        sent.push(patch);
        if (refuseCreate) {
          refuseCreate = false;
          return Promise.resolve({ revision: 1, landingRejected: true });
        }
        return main.update(patch);
      },
    });
    bridge.setLandingAdmission(17);
    const create = {
      kind: "create",
      draft: {
        id: "draft-a",
        content: { type: "doc" },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
      },
      clearRevision: 0,
      recovery: {
        scope: {
          hostId: "synthetic-host",
          accountId: "synthetic-account",
          epicId: "synthetic-epic",
          chatId: "synthetic-chat",
        },
        actionId: "synthetic-action",
        complete: true,
      },
    } as const;

    const refused = bridge.update({ landingDraftEdits: [create] });
    const concurrentFlush = bridge.flush();
    await expect(refused).rejects.toThrow(
      "main refused the landing projection",
    );
    await expect(concurrentFlush).rejects.toThrow(
      "landing projection admission changed or was refused",
    );
    expect(main.state).toEqual({});

    await bridge.update({ activeTabId: "tab-a" });
    await expect(bridge.flush()).resolves.toBeUndefined();
    expect(sent).toEqual([
      { landingAdmissionId: 17, landingDraftEdits: [create] },
      { landingAdmissionId: 17, activeTabId: "tab-a" },
    ]);
    expect(main.state.activeTabId).toBe("tab-a");
    bridge.dispose();
  });

  it("drops a stale tab and draft patch when its admission changes", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);
    bridge.setLandingAdmission(17);
    const draft = {
      id: "draft-a",
      content: { type: "doc" },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
    } as const;

    main.ignoreNext = true;
    await expect(
      bridge.update({
        epicTabs: [
          { id: "tab-neutral", epicId: "epic-neutral", name: "Neutral" },
        ],
        activeTabId: "tab-neutral",
        canvasByTabId: { "tab-neutral": { layout: "kept" } },
        landingDrafts: [draft],
        activeLandingDraftId: draft.id,
      }),
    ).rejects.toThrow("main did not apply the projection");

    bridge.setLandingAdmission(18);
    await bridge.flush();

    expect(main.sent).toEqual([
      {
        landingAdmissionId: 17,
        epicTabs: [
          { id: "tab-neutral", epicId: "epic-neutral", name: "Neutral" },
        ],
        activeTabId: "tab-neutral",
        canvasByTabId: { "tab-neutral": { layout: "kept" } },
        landingDrafts: [draft],
        activeLandingDraftId: draft.id,
      },
    ]);
    expect(main.state).not.toHaveProperty("epicTabs");
    expect(main.state).not.toHaveProperty("landingDrafts");
    expect(main.state).not.toHaveProperty("activeLandingDraftId");
    bridge.dispose();
  });

  it("refuses every account-scoped projection while the window is unadmitted", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);
    try {
      bridge.setLandingAdmission(null);
      await expect(
        bridge.update({
          epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
          activeTabId: "tab-a",
          landingDrafts: [],
          activeLandingDraftId: null,
        }),
      ).rejects.toThrow("The window has no admitted account");
      expect(main.sent).toEqual([]);
      expect(main.state).not.toHaveProperty("epicTabs");
    } finally {
      bridge.dispose();
    }
  });

  it.each([false, true])(
    "blocks Clear only if ordinary changes remain unapplied (%s)",
    async (withOrdinaryChange) => {
      const bridge = createDesktopPerWindowProjectionBridge({
        update: () => Promise.resolve(undefined),
      });
      setActiveDesktopPerWindowProjectionBridge(bridge);
      try {
        await expect(
          bridge.update({
            ...(withOrdinaryChange ? { activeTabId: "tab-a" } : {}),
            landingDraftEdits: [
              {
                kind: "confirm-recovery",
                draftId: "draft-a",
                token: "token-a",
                clearRevision: 0,
              },
            ],
          }),
        ).rejects.toThrow("main did not apply the projection");
        await expect(bridge.flush()).rejects.toThrow(
          "main did not apply the projection",
        );
        if (withOrdinaryChange)
          await expect(drainActiveDesktopPerWindowProjection()).rejects.toThrow(
            "main did not apply the projection",
          );
        else
          await expect(
            drainActiveDesktopPerWindowProjection(),
          ).resolves.toBeUndefined();
      } finally {
        setActiveDesktopPerWindowProjectionBridge(null);
        bridge.dispose();
      }
    },
  );

  it("resends a value main did not apply, and only its latest version", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);
    await bridge.update({
      landingDrafts: [],
      canvasByTabId: { "tab-a": { layout: "acknowledged" } },
    });
    main.state.landingDrafts = ["pruned-by-main"];
    const sentBefore = main.sent.length;

    // Main refuses each version separately before the next one is sent.
    main.ignoreNext = true;
    await expect(
      bridge.update({ canvasByTabId: { "tab-b": { layout: "older" } } }),
    ).rejects.toThrow("main did not apply");
    main.ignoreNext = true;
    await expect(
      bridge.update({ canvasByTabId: { "tab-b": { layout: "latest" } } }),
    ).rejects.toThrow("main did not apply");
    expect(main.sent.slice(sentBefore)).toEqual([
      { canvasByTabId: { "tab-b": { layout: "older" } } },
      { canvasByTabId: { "tab-b": { layout: "latest" } } },
    ]);
    await bridge.flush();

    expect(main.state.landingDrafts).toEqual(["pruned-by-main"]);
    expect(main.state.canvasByTabId).toEqual({
      "tab-a": { layout: "acknowledged" },
      "tab-b": { layout: "latest" },
    });
    expect(main.sent.slice(sentBefore)).toEqual([
      { canvasByTabId: { "tab-b": { layout: "older" } } },
      { canvasByTabId: { "tab-b": { layout: "latest" } } },
      { canvasByTabId: { "tab-b": { layout: "latest" } } },
    ]);
    bridge.dispose();
  });

  it("coalesces canvas changes in one task and keeps explicit deletions", async () => {
    const main = mainWindowState();
    const bridge = createDesktopPerWindowProjectionBridge(main);
    try {
      const first = bridge.update({
        activeTabId: "tab-a",
        canvasByTabId: { one: { tiles: ["A"] } },
      });
      const second = bridge.update({
        activeTabId: "tab-b",
        canvasByTabId: { two: null },
      });
      await Promise.all([first, second]);
      expect(main.sent).toEqual([
        {
          activeTabId: "tab-b",
          canvasByTabId: { one: { tiles: ["A"] }, two: null },
        },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("keeps a newer explicit deletion when an earlier acknowledgement arrives last", async () => {
    const main = mainWindowState();
    const ack = Promise.withResolvers<void>();
    const bridge = createDesktopPerWindowProjectionBridge({
      update: async (patch) => {
        const result = await main.update(patch);
        if (main.sent.length === 1) await ack.promise;
        return result;
      },
    });
    try {
      const first = bridge.update({ canvasByTabId: { tab: { tile: "C" } } });
      await Promise.resolve();
      await bridge.update({
        canvasByTabId: { tab: null, other: { tile: "D" } },
      });
      ack.resolve();
      await first;
      await bridge.flush();
      expect(main.sent).toEqual([
        { canvasByTabId: { tab: { tile: "C" } } },
        { canvasByTabId: { tab: null, other: { tile: "D" } } },
      ]);
    } finally {
      ack.resolve();
      bridge.dispose();
    }
  });
});

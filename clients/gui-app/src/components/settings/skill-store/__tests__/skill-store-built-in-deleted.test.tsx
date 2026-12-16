import {
  FILED_BY_TRAYCER,
  changedSkill,
  shellWith,
  deletedBuiltIn,
  ordinaryRemovedSkill,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  pendingRemovedShell,
  openBuiltIn,
  openShippedSkill,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  answered,
  byBot,
  byPerson,
  deletedSkill,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  pageTab,
  SIGNED_IN_USER,
  waitingChange,
  whenQueryState,
} from "./skill-store-test-support";

describe("the Built-in tab", () => {
  it("declines a pending restore for a removed built-in, then restores it from Deleted", async () => {
    const pending = listedSkill({
      skillId: "copy-removed",
      builtIn: { name: "traycer-removed", settled: "marker-v1" },
      shared: "gone-v1",
      inUse: null,
      waiting: [
        waitingChange({
          version: "restore-v1",
          name: "traycer-removed",
          by: byBot("Scribe"),
        }),
      ],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "gone-v1",
      { "SKILL.md": "The deleted built-in copy.\n" },
      { name: "traycer-removed", gone: true },
    );
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    shell.onWrite = (operation) => {
      if (operation.kind === "reconcile") {
        expect(operation).toMatchObject({
          skillId: "copy-removed",
          base: "gone-v1",
          replaced: ["restore-v1"],
          result: { version: "gone-v1" },
          reason: "Declined",
        });
        shell.skills = [];
        shell.deleted = [
          {
            ...removed,
            deleted: {
              ...removed.deleted,
              version: "declined-gone-v2",
            },
            restore: "marker-v1",
          },
        ];
        return answered({
          outcome: "live",
          skillId: "copy-removed",
          version: "declined-gone-v2",
        });
      }
      shell.skills = [
        listedSkill({
          skillId: "copy-removed",
          builtIn: { name: "traycer-removed", settled: "marker-v1" },
          shared: "restored-v3",
          inUse: null,
          waiting: [],
        }),
      ];
      shell.deleted = [];
      return answered({
        outcome: "live",
        skillId: "copy-removed",
        version: "restored-v3",
      });
    };
    const releaseDeleted = shell.hold("deleted");
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("button", { name: "traycer-removed" }),
    );
    await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    releaseDeleted();

    const review = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(review).getByText(/Change from Scribe/)).toBeTruthy();
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const waitingDeleted = await screen.findByLabelText("Deleted skills");
    expect(
      within(waitingDeleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const pendingStrip = await screen.findByRole("region", {
      name: "Needs approval",
    });
    await user.click(
      within(pendingStrip).getByRole("button", { name: "traycer-removed" }),
    );
    const decision = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    const decline = within(decision).getByRole("button", { name: "Decline" });
    await waitFor(() => {
      if (decline.hasAttribute("disabled"))
        throw new Error("Approval decision is not ready");
    });
    await user.click(decline);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(deleted.textContent).toContain("traycer-removed");
    expect(deleted.textContent).toContain("Built-in");
    const restore = within(deleted).getByRole("button", { name: "Restore" });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "reconcile",
        "restore",
      ]);
    });
    expect(shell.writes().at(-1)).toMatchObject({
      kind: "restore",
      skillId: "copy-removed",
      base: "declined-gone-v2",
      version: "marker-v1",
    });
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const restored = await openShippedSkill(user, "traycer-removed");
    expect(within(restored).getByText("Follows Traycer")).toBeTruthy();
  });

  it("waits for the current Deleted answer before opening a pending built-in restore", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        ),
      ).toMatchObject({ status: "success", data: [] });
    });

    const waitingRestore = waitingChange({
      version: "restore-v2",
      name: "traycer-removed",
      reason: "Restored",
    });
    shell.skills = [
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "marker-v1" },
        shared: "gone-v1",
        frozen: true,
        inUse: null,
        waiting: [waitingRestore],
      }),
    ];
    shell.deleted = [
      {
        ...deletedBuiltIn({
          skillId: "copy-removed",
          name: "traycer-removed",
        }),
        deleted: {
          version: "gone-v1",
          by: byBot("Scribe"),
          at: minutesAgo(30),
        },
        restore: null,
      },
    ];
    const releaseDeleted = shell.hold("deleted");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
      expect(shell.callsTo("deleted")).toHaveLength(2);
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("fetching");
    });
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    try {
      await user.click(
        within(strip).getByRole("button", { name: "traycer-removed" }),
      );
      expect(
        screen.queryByRole("dialog", { name: "traycer-removed" }),
      ).toBeNull();
    } finally {
      releaseDeleted();
    }

    const review = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(review).getByText(/Change from Scribe/)).toBeTruthy();
  });

  it("opens a pending built-in comparison when its newer Deleted tombstone arrives before Skills", async () => {
    const first = waitingChange({
      version: "first-v1",
      name: "traycer-removed",
      by: byBot("First agent"),
      at: minutesAgo(20),
    });
    const second = waitingChange({
      version: "restore-v2",
      name: "traycer-removed",
      reason: "Restored",
      by: byPerson("Second submitter"),
      at: minutesAgo(5),
    });
    const pending = listedSkill({
      skillId: "copy-removed",
      builtIn: { name: "traycer-removed", settled: "marker-v1" },
      shared: "gone-v1",
      frozen: true,
      inUse: null,
      waiting: [first, second],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "gone-v1",
      { "SKILL.md": "Instructions before the newer removal.\n" },
      { name: "traycer-removed", gone: true },
    );
    shell.addVersion(
      "first-v1",
      { "SKILL.md": "First proposal instructions.\n" },
      { name: "traycer-removed" },
    );
    shell.addVersion(
      "restore-v2",
      { "SKILL.md": "Second proposal instructions.\n" },
      { name: "traycer-removed" },
    );
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Needs approval" });
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));

    shell.deleted = [
      {
        ...deletedBuiltIn({ skillId: "copy-removed", name: "traycer-removed" }),
        deleted: {
          version: "gone-v2",
          by: byBot("Scribe"),
          at: minutesAgo(5),
        },
        restore: null,
      },
    ];
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    const releaseList = shell.hold("list");
    const releaseDeleted = shell.hold("deleted");
    const listStarted = whenQueryState(
      harness,
      listKey,
      () =>
        harness.queryClient.getQueryState(listKey)?.fetchStatus === "fetching",
    );
    const deletedStarted = whenQueryState(
      harness,
      deletedKey,
      () =>
        harness.queryClient.getQueryState(deletedKey)?.fetchStatus ===
        "fetching",
    );
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listStarted, deletedStarted]);
      const strip = screen.getByRole("region", { name: "Needs approval" });
      const secondLine = within(strip)
        .getByText(/Second submitter/)
        .closest("div");
      if (secondLine === null) throw new Error("No row for Second submitter");
      await user.click(
        within(secondLine).getByRole("button", { name: "traycer-removed" }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      releaseDeleted();
      await whenQueryState(
        harness,
        deletedKey,
        () =>
          harness.queryClient.getQueryState(deletedKey)?.fetchStatus === "idle",
      );
      const review = await screen.findByRole("dialog", {
        name: "traycer-removed",
      });
      const comparison = await within(review).findByTestId("diff-patch");
      expect(
        within(review).getByText(/Change from Second submitter/),
      ).toBeTruthy();
      expect(comparison.textContent).toContain("Second proposal instructions.");
      expect(comparison.textContent).not.toContain(
        "First proposal instructions.",
      );
      expect(screen.queryByText("Follows Traycer")).toBeNull();
    } finally {
      releaseDeleted();
      releaseList();
    }
  });

  it.each([
    {
      condition: "the host does not serve built-in skills",
      options: { listNotServed: true },
      holdDeleted: true,
    },
    {
      condition: "no viewing computer is available",
      options: { hosts: [] },
      holdDeleted: false,
    },
  ])(
    "opens the clicked waiting built-in comparison when $condition",
    async ({ options, holdDeleted }) => {
      const shell = pendingRemovedShell();
      const releaseDeleted = holdDeleted ? shell.hold("deleted") : null;
      const harness = mountBuiltInPageWithOptions(
        shell,
        true,
        "admin",
        options,
      );
      const user = userEvent.setup();
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );
      const expectSecondProposalShown = async (
        review: HTMLElement,
      ): Promise<void> => {
        expect(
          await within(review).findByText(/Change from Second submitter/),
        ).toBeTruthy();
        const comparison = await within(review).findByTestId("diff-patch");
        expect(comparison.textContent).toContain(
          "Second proposal instructions.",
        );
        expect(comparison.textContent).not.toContain(
          "First proposal instructions.",
        );
      };
      const deletedStarted = whenQueryState(
        harness,
        deletedKey,
        () =>
          harness.queryClient.getQueryState(deletedKey)?.fetchStatus ===
          "fetching",
      );
      try {
        if (holdDeleted) await deletedStarted;
        else {
          await user.click(
            await screen.findByRole("tab", { name: /^Deleted/ }),
          );
          expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
          await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
        }

        const strip = await screen.findByRole("region", {
          name: "Needs approval",
        });
        if (holdDeleted)
          expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
            status: "pending",
            fetchStatus: "fetching",
            data: undefined,
          });
        const secondLine = within(strip)
          .getByText(/Second submitter/)
          .closest("div");
        if (secondLine === null) throw new Error("No row for Second submitter");
        await user.click(
          within(secondLine).getByRole("button", {
            name: "traycer-removed",
          }),
        );

        await expectSecondProposalShown(
          await screen.findByRole("dialog", { name: "traycer-removed" }),
        );
        if (releaseDeleted !== null) {
          expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
            status: "pending",
            fetchStatus: "fetching",
            data: undefined,
          });
          const listKey = skillStoreQueryKeys.list(
            SIGNED_IN_USER,
            ENVIRONMENT_ID,
          );
          shell.failing.set("deleted", {
            kind: "answered",
            status: 403,
            text: JSON.stringify({ code: "environment_action_forbidden" }),
          });
          const deletedRefused = whenQueryState(harness, deletedKey, () => {
            const state = harness.queryClient.getQueryState(deletedKey);
            return state?.fetchStatus === "idle" && state.data === null;
          });
          await act(async () => {
            releaseDeleted();
            await deletedRefused;
          });
          expect(screen.queryByRole("dialog")).toBeNull();
          expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
          const retryButton = screen.getByRole("button", { name: "Retry" });
          expect(retryButton.hasAttribute("disabled")).toBe(false);

          shell.failing.delete("deleted");
          const deletedRecovered = whenQueryState(harness, deletedKey, () => {
            const state = harness.queryClient.getQueryState(deletedKey);
            return state?.fetchStatus === "idle" && Array.isArray(state.data);
          });
          await user.click(retryButton);
          await deletedRecovered;
          await whenQueryState(
            harness,
            listKey,
            () =>
              harness.queryClient.getQueryState(listKey)?.fetchStatus ===
              "idle",
          );
          await expectSecondProposalShown(
            await screen.findByRole("dialog", { name: "traycer-removed" }),
          );

          shell.failing.set("deleted", {
            kind: "answered",
            status: 403,
            text: JSON.stringify({ code: "environment_action_forbidden" }),
          });
          const deletedRefusedAfterSettle = whenQueryState(
            harness,
            deletedKey,
            () => {
              const state = harness.queryClient.getQueryState(deletedKey);
              return state?.fetchStatus === "idle" && state.data === null;
            },
          );
          await act(async () => {
            window.dispatchEvent(new Event("focus"));
            await deletedRefusedAfterSettle;
            await whenQueryState(
              harness,
              listKey,
              () =>
                harness.queryClient.getQueryState(listKey)?.fetchStatus ===
                "idle",
            );
          });
          await expectSecondProposalShown(
            screen.getByRole("dialog", { name: "traycer-removed" }),
          );
        }
      } finally {
        releaseDeleted?.();
      }
    },
  );

  it("does not promote a cached Deleted answer to a settled review while its refetch is refused", async () => {
    const shell = pendingRemovedShell();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      listNotServed: true,
    });
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
    await screen.findByRole("region", { name: "Needs approval" });

    const releaseDeleted = shell.hold("deleted");
    try {
      shell.failing.set("deleted", {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      const refetching = whenQueryState(harness, deletedKey, () => {
        const state = harness.queryClient.getQueryState(deletedKey);
        return state?.fetchStatus === "fetching" && Array.isArray(state.data);
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await refetching;
      const strip = screen.getByRole("region", { name: "Needs approval" });
      const secondLine = within(strip)
        .getByText(/Second submitter/)
        .closest("div");
      if (secondLine === null) throw new Error("No row for Second submitter");
      await user.click(
        within(secondLine).getByRole("button", { name: "traycer-removed" }),
      );
      const review = await screen.findByRole("dialog", {
        name: "traycer-removed",
      });
      expect(
        await within(review).findByText(/Change from Second submitter/),
      ).toBeTruthy();

      const refused = whenQueryState(harness, deletedKey, () => {
        const state = harness.queryClient.getQueryState(deletedKey);
        return state?.fetchStatus === "idle" && state.data === null;
      });
      await act(async () => {
        releaseDeleted();
        await refused;
      });

      expect(
        await screen.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(
        screen.queryByRole("dialog", { name: "traycer-removed" }),
      ).toBeNull();
      const retry = screen.getByRole("button", { name: "Retry" });
      expect(retry.hasAttribute("disabled")).toBe(false);
    } finally {
      releaseDeleted();
    }
  });

  it("lets a member restore a built-in after the idle list confirms no wait", async () => {
    const waiting = waitingChange({
      version: "pending-v1",
      name: "traycer-removed",
    });
    const shell = shellWith(
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "marker-v1" },
        shared: "gone-v1",
        frozen: true,
        inUse: null,
        waiting: [waiting],
      }),
    );
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    const releaseInitialList = shell.hold("list");
    shell.onWrite = () => {
      const restore = waitingChange({
        version: "restore-pending-v2",
        name: "traycer-removed",
        reason: "Restored",
        by: { person: "Me", bot: null },
      });
      shell.skills = [
        listedSkill({
          skillId: "copy-removed",
          builtIn: { name: "traycer-removed", settled: "marker-v1" },
          shared: "gone-v1",
          frozen: true,
          reviewer: false,
          inUse: null,
          waiting: [restore],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-removed",
        version: "restore-pending-v2",
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");

    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    expect(within(deleted).queryByText("A change is waiting.")).toBeNull();
    releaseInitialList();

    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();

    shell.skills = [];
    const releaseRefetch = shell.hold("list");
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));
    expect(within(deleted).queryByText("A change is waiting.")).toBeNull();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    releaseRefetch();

    const restore = await within(deleted).findByRole("button", {
      name: "Restore",
    });
    await user.click(restore);

    await findNotice("Sent for approval");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "copy-removed",
        base: "gone-v1",
        version: "marker-v1",
        reason: "Restored",
      },
    ]);
    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(
      within(strip).getByRole("button", { name: "traycer-removed" }),
    ).toBeTruthy();
    expect(harness.queryClient.isFetching()).toBe(0);
  });

  it("keeps a built-in Deleted row when the Skills read fails, but withholds Restore", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    shell.failing.set("list", { kind: "no_response" });
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(await screen.findByText("traycer-removed")).toBeTruthy();
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    pageTab("Deleted", 1);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("keeps an ordinary Deleted skill restorable when the Skills read fails", async () => {
    const shell = shellWith();
    shell.deleted = [ordinaryRemovedSkill()];
    shell.failing.set("list", { kind: "no_response" });
    shell.onWrite = () => {
      shell.failing.delete("list");
      shell.deleted = [];
      shell.skills = [
        listedSkill({
          skillId: "ordinary-removed",
          shared: "ordinary-restored-v3",
          inUse: {
            version: "ordinary-restored-v3",
            name: "ordinary-removed",
            description: "Restored ordinary skill.",
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
            usedInstead: null,
          },
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "ordinary-removed",
        version: "ordinary-restored-v3",
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    expect(await screen.findByText("ordinary-removed")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "ordinary-removed",
          base: "ordinary-gone-v2",
          version: "ordinary-live-v1",
          reason: "Restored",
        },
      ]);
    });
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
  });

  it.each(["list", "deleted"] as const)(
    "clears Deleted on %s access refusal and recovers it through Retry",
    async (route) => {
      const shell = shellWith();
      shell.deleted = [ordinaryRemovedSkill()];
      const harness = mountBuiltInPage(shell, false, "editor");
      const user = userEvent.setup();
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(1);
        expect(shell.callsTo("deleted")).toHaveLength(1);
      });
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.status,
        ).toBe("success");
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.status,
        ).toBe("success");
      });
      await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
      const panel = within(screen.getByRole("tabpanel", { name: /^Deleted/ }));
      expect(await panel.findByText("ordinary-removed")).toBeTruthy();
      pageTab("Deleted", 1);

      shell.failing.set(route, {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => {
        expect(shell.callsTo(route)).toHaveLength(2);
      });
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(
            route === "list"
              ? skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID)
              : skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.fetchStatus,
        ).toBe("idle");
      });

      expect(
        await panel.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      const retry = panel.getByRole("button", { name: "Retry" });
      expect(panel.queryByText("ordinary-removed")).toBeNull();
      expect(panel.queryByRole("button", { name: "Restore" })).toBeNull();
      pageTab("Skills", 0);
      pageTab("Deleted", 0);

      shell.failing.delete(route);
      await user.click(retry);
      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(3);
        expect(shell.callsTo("deleted")).toHaveLength(3);
        expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          data: { skills: [] },
        });
        expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          data: [expect.objectContaining({ skillId: "ordinary-removed" })],
        });
      });
      expect(await panel.findByText("ordinary-removed")).toBeTruthy();
      expect(
        panel.getByRole("button", { name: "Restore" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(panel.queryByText("Couldn't read Acme's skills.")).toBeNull();
      expect(panel.queryByRole("button", { name: "Retry" })).toBeNull();
      pageTab("Deleted", 1);
    },
  );

  it("shows ordinary and built-in Deleted rows beside Retry after a Skills transport failure, with Restore only for the ordinary row", async () => {
    const shell = shellWith();
    shell.deleted = [
      deletedBuiltIn({
        skillId: "copy-removed",
        name: "traycer-removed",
      }),
      ordinaryRemovedSkill(),
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(1);
      expect(shell.callsTo("deleted")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    shell.failing.set("list", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    pageTab("Deleted", 2);
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).getByText("traycer-removed")).toBeTruthy();
    expect(within(deleted).getByText("ordinary-removed")).toBeTruthy();
    expect(
      within(deleted).getAllByRole("button", { name: "Restore" }),
    ).toHaveLength(1);
    const builtInRow = within(deleted)
      .getByText("traycer-removed")
      .closest("div.grid");
    if (!(builtInRow instanceof HTMLElement))
      throw new Error("the built-in Deleted row was not rendered");
    expect(
      within(builtInRow).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
  });

  it("keeps ordinary Deleted rows beside Retry and omits a stale built-in that conflicts with the cached live list", async () => {
    const shell = shellWith(changedSkill({ frozen: true }));
    shell.deleted = [
      deletedBuiltIn({
        skillId: "copy-changed",
        name: "traycer-changed",
      }),
      deletedSkill({
        skillId: "ordinary-removed",
        name: "ordinary-removed",
        deleted: {
          version: "ordinary-gone-v2",
          by: { person: "Dana", bot: null, traycer: false },
          at: minutesAgo(60),
        },
        restore: "ordinary-live-v1",
      }),
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(1);
      expect(shell.callsTo("deleted")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    shell.failing.set("list", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });
    shell.onWrite = () => {
      shell.deleted = shell.deleted.filter(
        (skill) => skill.skillId !== "ordinary-removed",
      );
      shell.skills = [
        ...shell.skills,
        listedSkill({
          skillId: "ordinary-removed",
          shared: "ordinary-restored-v3",
          inUse: {
            version: "ordinary-restored-v3",
            name: "ordinary-removed",
            description: "Restored ordinary skill.",
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
            usedInstead: null,
          },
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "ordinary-removed",
        version: "ordinary-restored-v3",
      });
    };
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).queryByText("traycer-changed")).toBeNull();

    const ordinaryRow = within(deleted)
      .getByText("ordinary-removed")
      .closest("div.grid");
    if (!(ordinaryRow instanceof HTMLElement))
      throw new Error("the ordinary Deleted row was not rendered");
    await user.click(
      within(ordinaryRow).getByRole("button", { name: "Restore" }),
    );

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "ordinary-removed",
          base: "ordinary-gone-v2",
          version: "ordinary-live-v1",
          reason: "Restored",
        },
      ]);
    });
  });

  it.each([
    { action: "Reset", menu: "Reset" },
    { action: "Remove", menu: "Remove" },
  ])(
    "disables an open $action confirmation while the list refreshes",
    async ({ action, menu }) => {
      const shell = shellWith(changedSkill({ frozen: true }));
      const waiting = waitingChange({
        version: "traycer-next-v1",
        name: "traycer-changed",
        by: FILED_BY_TRAYCER,
      });
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      await openBuiltIn(user);
      const detail = await openShippedSkill(user, "traycer-changed");
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: menu }));
      const confirmation = await screen.findByRole("dialog", {
        name: `${action} traycer-changed?`,
      });

      shell.skills = [changedSkill({ frozen: true, waiting: [waiting] })];
      const releaseList = shell.hold("list");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() =>
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.fetchStatus,
        ).toBe("fetching"),
      );

      try {
        const confirm = within(confirmation).getByRole("button", {
          name: action,
        });
        expect(confirm.hasAttribute("disabled")).toBe(true);
        await user.click(confirm);
        expect(shell.writes()).toEqual([]);
      } finally {
        releaseList();
      }

      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", {
            name: `${action} traycer-changed?`,
          }),
        ).toBeNull(),
      );
      expect(shell.writes()).toEqual([]);
      expect(
        within(
          screen.getByRole("dialog", { name: "traycer-changed" }),
        ).getByText("Traycer has an update."),
      ).toBeTruthy();
    },
  );

  it("withholds Deleted Restore while a current list refresh is still in flight", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "settled-v1",
      },
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(
      await within(deleted).findByRole("button", { name: "Restore" }),
    ).toBeTruthy();

    shell.skills = [
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "settled-v1" },
        shared: "gone-v1",
        inUse: null,
        waiting: [
          waitingChange({
            version: "restore-waiting-v1",
            name: "traycer-removed",
            reason: "Restored",
          }),
        ],
      }),
    ];
    const releaseList = shell.hold("list");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("fetching"),
    );
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    releaseList();

    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  it("shows a failed Deleted refresh beside the live built-in row and withholds stale Restore", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-changed",
      name: "traycer-changed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "settled-v1",
      },
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success"),
    );

    shell.skills = [changedSkill({ frozen: true })];
    shell.failing.set("deleted", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(2));
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("idle"),
    );
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error"),
    );

    expect(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    ).toBeTruthy();
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("traycer-changed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("withholds History Restore until the list and Deleted reads are current", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "earlier-v1",
      { "SKILL.md": "Earlier copy.\n" },
      { name: "traycer-changed" },
    );
    shell.histories.set("copy-changed", [
      historyVersion({ version: "copy-v2", reason: "Current copy" }),
      historyVersion({ version: "earlier-v1", reason: "Earlier copy" }),
    ]);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    await user.click(within(detail).getByRole("tab", { name: "History" }));
    await user.click(
      await within(detail).findByRole("button", { name: /Earlier copy/ }),
    );
    const restore = (): HTMLElement =>
      within(detail).getByRole("button", { name: "Restore this version" });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    const listReads =
      harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0;
    const deletedReads =
      harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount ?? 0;
    const releaseDeleted = shell.hold("deleted");
    const listCompleted = waitFor(() => {
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(listKey)?.dataUpdateCount,
      ).toBeGreaterThan(listReads);
    });
    const deletedHeld = waitFor(() =>
      expect(harness.queryClient.getQueryState(deletedKey)?.fetchStatus).toBe(
        "fetching",
      ),
    );
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listCompleted, deletedHeld]);
      expect(restore().hasAttribute("disabled")).toBe(true);
      expect(shell.writes()).toEqual([]);
    } finally {
      releaseDeleted();
    }
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount,
      ).toBeGreaterThan(deletedReads);
    });
    expect(restore().hasAttribute("disabled")).toBe(false);

    const refreshedListReads =
      harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0;
    const refreshedDeletedReads =
      harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount ?? 0;
    const releaseList = shell.hold("list");
    const listHeld = waitFor(() =>
      expect(harness.queryClient.getQueryState(listKey)?.fetchStatus).toBe(
        "fetching",
      ),
    );
    const deletedCompleted = waitFor(() => {
      expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount,
      ).toBeGreaterThan(refreshedDeletedReads);
    });
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listHeld, deletedCompleted]);
      expect(restore().hasAttribute("disabled")).toBe(true);
      expect(shell.writes()).toEqual([]);
    } finally {
      releaseList();
    }
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(listKey)?.dataUpdateCount,
      ).toBeGreaterThan(refreshedListReads);
    });
    expect(restore().hasAttribute("disabled")).toBe(false);
  });

  it("restores the current Traycer marker from History after Keep yours", async () => {
    const update = waitingChange({
      version: "traycer-v1",
      name: "traycer-changed",
      by: FILED_BY_TRAYCER,
    });
    const shell = shellWith(
      changedSkill({
        frozen: true,
        shared: "ours-v1",
        inUse: {
          version: "ours-v1",
          name: "traycer-changed",
          description: "Changed copy.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(20),
          usedInstead: null,
        },
        builtIn: { name: "traycer-changed", settled: "app-v0" },
        waiting: [update],
      }),
    );
    shell.addVersion(
      "app-v0",
      { "SKILL.md": "First app version.\n" },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "Changed copy.\n" },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "traycer-v1",
      { "SKILL.md": "New shipped instructions.\n" },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "decline-v2",
      { "SKILL.md": "Changed copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "reconcile") {
        expect(operation).toMatchObject({
          skillId: "copy-changed",
          base: "ours-v1",
          replaced: ["traycer-v1"],
          result: { version: "ours-v1" },
          reason: "Declined",
        });
        shell.histories.set("copy-changed", [
          historyVersion({
            version: "app-v0",
            reason: "First app version",
            at: minutesAgo(240),
          }),
          historyVersion({
            version: "ours-v1",
            reason: "Our current copy",
            at: minutesAgo(120),
          }),
          historyVersion({
            version: "traycer-v1",
            by: FILED_BY_TRAYCER,
            shared: false,
            reason: "Traycer's version",
            at: minutesAgo(60),
          }),
          historyVersion({
            version: "decline-v2",
            reason: "Declined",
            settled: { took: "nothing" },
            at: minutesAgo(1),
          }),
        ]);
        shell.skills = [
          changedSkill({
            frozen: true,
            shared: "decline-v2",
            inUse: {
              version: "decline-v2",
              name: "traycer-changed",
              description: "Changed copy.",
              places: [{ kind: "environment" }],
              changedAt: minutesAgo(20),
              usedInstead: null,
            },
            builtIn: { name: "traycer-changed", settled: "traycer-v1" },
            waiting: [],
          }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-changed",
          version: "decline-v2",
        });
      }
      shell.skills = [
        changedSkill({
          shared: "restored-v2",
          builtIn: { name: "traycer-changed", settled: "traycer-v1" },
          inUse: null,
          waiting: [],
        }),
      ];
      shell.addVersion(
        "restored-v2",
        { "SKILL.md": "Traycer marker.\n" },
        { name: "traycer-changed" },
      );
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "restored-v2",
      });
    };
    const user = userEvent.setup();
    mountBuiltInPage(shell, true, "admin");
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(within(strip).getByRole("button", { name: "Review" }));
    const review = await screen.findByRole("dialog");
    const keep = within(review).getByRole("button", { name: "Keep yours" });
    await waitFor(() => expect(keep.hasAttribute("disabled")).toBe(false));
    await user.click(keep);

    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    await user.click(within(detail).getByRole("tab", { name: "History" }));
    const teamVersion = await within(detail).findByRole("button", {
      name: /Our current copy/,
    });
    await user.click(teamVersion);
    const teamDiff = await within(detail).findByTestId("diff-patch");
    expect(teamDiff.textContent).toContain("-First app version.");
    expect(teamDiff.textContent).toContain("+Changed copy.");
    expect(teamDiff.textContent).not.toContain("New shipped instructions.");
    expect(within(teamVersion).getByText("Current")).toBeTruthy();
    const marker = await within(detail).findByRole("button", {
      name: /Traycer.*Traycer's version/,
    });
    expect(within(marker).getByText("Traycer's version")).toBeTruthy();
    expect(within(marker).getByText("Traycer")).toBeTruthy();
    await user.click(marker);
    await user.click(
      await within(detail).findByRole("button", {
        name: "Restore this version",
      }),
    );

    await waitFor(() => {
      expect(shell.writes().at(-1)).toMatchObject({
        kind: "restore",
        skillId: "copy-changed",
        base: "decline-v2",
        version: "traycer-v1",
        reason: "Restored",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const following = await openShippedSkill(user, "traycer-changed");
    expect(within(following).getByText("Follows Traycer")).toBeTruthy();
  });
});

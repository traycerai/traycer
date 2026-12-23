import {
  RELEASE,
  VIEWING_HOST,
  OLD_HOST,
  NEW_HOST,
  FILED_BY_TRAYCER,
  SHIPPED,
  type BuiltInFile,
  type BuiltInCatalogEntry,
  builtInFiles,
  changedSkill,
  ordinarySkill,
  shellWith,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  hostQueryKey,
  openShippedSkill,
  openPendingBuiltIn,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import {
  SkillStoreShell,
  ENVIRONMENT_ID,
  answered,
  byBot,
  deletedSkill,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  needsApprovalRowButton,
  noticeIsShown,
  queryNeedsApprovalRowButton,
  SIGNED_IN_USER,
  waitingChange,
  whenQueryState,
} from "./skill-store-test-support";

afterEach(() => {
  resetSettingsOpenIntentForTests();
});

/** What the built-in group says, in place of built-ins, while no computer can be read from. */
const BUILT_INS_SHOW_WHEN_ONLINE =
  "Built-in skills show when a computer in Acme is online.";

const CHANGED = "This changed while you were looking.";

/** The page reads built-ins from a computer it picks itself, and names none. */
function expectNoHostChoice(): void {
  expect(screen.queryByText(/as reported by/)).toBeNull();
  expect(
    screen.queryByRole("combobox", { name: "Use another host" }),
  ).toBeNull();
}

describe("built-ins on the Skills tab", () => {
  it("lists the shipped skills and joins a changed copy whose built-in is no longer shipped, while hiding one removed by its owner", async () => {
    const removedCopy = {
      ...deletedSkill({ skillId: "traycer-removed" }),
      builtIn: true,
    };
    const retiredCopy = changedSkill({
      skillId: "copy-retired",
      builtIn: { name: "traycer-retired", settled: "settled-old" },
      inUse: {
        version: "retired-v1",
        name: "traycer-retired",
        description: "A retired shipped copy.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(20),
      },
    });
    const followingOnly = listedSkill({
      skillId: "copy-following",
      builtIn: { name: "traycer-following-only", settled: "old-marker" },
      inUse: null,
      waiting: [],
    });
    const pendingCopy = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
      shared: "marker-v1",
    });
    const shell = shellWith(
      changedSkill(undefined),
      retiredCopy,
      followingOnly,
      pendingCopy,
    );
    shell.deleted = [removedCopy];
    mountBuiltInPage(shell, true, "admin");

    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-retired/ }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("tabpanel", { name: /^Skills/ })).getByRole(
        "button",
        { name: /^A change is waiting\..*traycer-pending/ },
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^traycer-following-only/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^traycer-removed/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }).textContent,
    ).toContain("Changed copy description.");
  });

  it("shows the recorded Traycer marker when a pending copy is no longer shipped", async () => {
    const pending = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
      shared: "marker-v1",
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Recorded Traycer marker content.\n" },
      { name: "traycer-pending" },
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();

    const dialog = await openPendingBuiltIn(user, "traycer-pending");

    expect(
      await within(dialog).findByText("Recorded Traycer marker content."),
    ).toBeTruthy();
  });

  it("keeps a recorded marker preview and offers Retry after a not-found host read fails", async () => {
    const failure = { enabled: false };
    const pending = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      shared: "marker-v1",
      mode: "auto_update",
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Recorded Traycer marker content.\n" },
      { name: "traycer-pending" },
    );
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      failRead: failure,
    });
    const user = userEvent.setup();
    const dialog = await openPendingBuiltIn(user, "traycer-pending");
    expect(
      await within(dialog).findByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1);
    });
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.read");
    expect(harness.queryClient.getQueryState(queryKey)?.status).toBe("success");

    failure.enabled = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
    });

    expect(
      within(dialog).getByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    failure.enabled = false;
    await user.click(retry);

    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "success",
        fetchStatus: "idle",
      });
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(3);
    });
    expect(
      within(dialog).getByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Couldn't read this skill.")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("opens a changed built-in's stored detail over the host-needed card", async () => {
    const waiting = waitingChange({
      version: "change-v1",
      name: "traycer-changed",
      by: byBot("Scribe"),
    });
    const shell = shellWith(changedSkill({ waiting: [waiting] }));
    mountBuiltInPageWithOptions(shell, true, "admin", { hosts: [] });
    await screen.findByRole("region", { name: "Needs approval" });
    const user = userEvent.setup();

    await user.click(await findListRow("traycer-changed"));

    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();
  });

  it("opens a following built-in's waiting change from its row when there is no computer to read Traycer's text from", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        mode: "auto_update",
        inUse: null,
        waiting: [
          waitingChange({
            version: "change-v1",
            name: "traycer-new",
            by: byBot("Scribe"),
          }),
        ],
      }),
    );
    mountBuiltInPageWithOptions(shell, true, "admin", { hosts: [] });
    const user = userEvent.setup();
    const panel = await screen.findByRole("tabpanel", { name: /^Skills/ });

    await user.click(
      await within(panel).findByRole("button", {
        name: /^A change is waiting\..*traycer-new/,
      }),
    );

    const review = await screen.findByRole("dialog", { name: "traycer-new" });
    expect(within(review).getByText(/Change from Scribe/)).toBeTruthy();
    expect(within(review).queryByText("Follows Traycer")).toBeNull();
  });

  describe("accepting its waiting change with no computer to read Traycer's text from", () => {
    /**
     * The built-in's change is first on Needs approval and an ordinary skill's
     * follows it. Opening the waiting built-in as a skill while Deleted is
     * being read again (with the page still holding the answer before it)
     * opens its review provisionally; Accept is pressed with the write held.
     */
    async function acceptWhileDeletedIsRead(): Promise<{
      readonly shell: SkillStoreShell;
      readonly harness: TeamPageHarness;
      readonly releaseDeleted: () => void;
      readonly releaseWrite: () => void;
    }> {
      const builtIn = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        mode: "auto_update",
        inUse: null,
        waiting: [
          waitingChange({
            version: "change-v1",
            name: "traycer-new",
            by: byBot("Scribe"),
            at: minutesAgo(60),
          }),
        ],
      });
      const ordinary = ordinarySkill([
        waitingChange({
          version: "ordinary-w",
          name: "ordinary-skill",
          by: byBot("Scribe"),
          at: minutesAgo(30),
        }),
      ]);
      const shell = shellWith(builtIn, ordinary);
      shell.addVersion(
        "marker-v1",
        { "SKILL.md": "Recorded marker.\n" },
        { name: "traycer-new" },
      );
      shell.addVersion(
        "ordinary-v1",
        { "SKILL.md": "Ordinary.\n" },
        { name: "ordinary-skill" },
      );
      shell.onWrite = () => {
        shell.skills = [
          { ...builtIn, waiting: [], shared: "change-v1" },
          ordinary,
        ];
        return answered({
          outcome: "live",
          skillId: "copy-new",
          version: "change-v1",
        });
      };
      const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
        hosts: [],
      });
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Needs approval" });
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );
      const releaseDeleted = shell.hold("deleted");
      const rereading = whenQueryState(harness, deletedKey, () => {
        const state = harness.queryClient.getQueryState(deletedKey);
        return state?.fetchStatus === "fetching" && Array.isArray(state.data);
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await rereading;
      act(() =>
        armSkillReviewOpenIntent({
          environmentId: ENVIRONMENT_ID,
          skillId: "copy-new",
          opens: { kind: "skill" },
        }),
      );
      const review = await screen.findByRole("dialog", { name: "traycer-new" });
      const accept = await waitFor(() => {
        const found = within(review).getByRole("button", { name: "Accept" });
        if (found.hasAttribute("disabled")) throw new Error("Accept is off");
        return found;
      });
      const releaseWrite = shell.hold("write");

      await user.click(accept);

      await waitFor(() => {
        expect(shell.writes()).toHaveLength(1);
      });
      return { shell, harness, releaseDeleted, releaseWrite };
    }

    it("moves on to the next change once Deleted is read, though the page changed what it called the review meanwhile", async () => {
      const { harness, releaseDeleted, releaseWrite } =
        await acceptWhileDeletedIsRead();
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );

      releaseDeleted();
      await whenQueryState(
        harness,
        deletedKey,
        () =>
          harness.queryClient.getQueryState(deletedKey)?.fetchStatus === "idle",
      );
      expect(screen.getByRole("dialog", { name: "traycer-new" })).toBeTruthy();
      releaseWrite();

      expect(
        await screen.findByRole("dialog", { name: "ordinary-skill" }),
      ).toBeTruthy();
    });

    /** The write has taken the change out of the list; Deleted is still being read. */
    async function afterTheWriteTookItsChange(): Promise<HTMLElement> {
      await waitFor(() => {
        const strip = screen.getByRole("region", {
          name: "Needs approval",
          hidden: true,
        });
        expect(
          queryNeedsApprovalRowButton(strip, "traycer-new", true),
        ).toBeNull();
      });
      return screen.getByRole("dialog", { name: "traycer-new" });
    }

    it("holds the review through the write's re-read, then moves on to the next change once Deleted answers", async () => {
      const { shell, harness, releaseDeleted, releaseWrite } =
        await acceptWhileDeletedIsRead();

      releaseWrite();

      const held = await afterTheWriteTookItsChange();
      for (const choice of ["Accept", "Decline"]) {
        expect(
          within(held)
            .getByRole("button", { name: choice })
            .hasAttribute("disabled"),
        ).toBe(true);
      }
      releaseDeleted();
      expect(
        await screen.findByRole("dialog", { name: "ordinary-skill" }),
      ).toBeTruthy();
      await waitFor(() => {
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      expect(
        screen.getByRole("dialog", { name: "ordinary-skill" }),
      ).toBeTruthy();
      expect(noticeIsShown(CHANGED)).toBe(false);
      expect(shell.writes()).toHaveLength(1);
    });

    it("closes the review cleanly when Deleted is refused as the decision lands, and says nothing when it recovers", async () => {
      const { shell, harness, releaseDeleted, releaseWrite } =
        await acceptWhileDeletedIsRead();
      releaseWrite();
      await afterTheWriteTookItsChange();
      shell.failing.set("deleted", {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });

      releaseDeleted();

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      await waitFor(() => {
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      expect(
        await screen.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(noticeIsShown(CHANGED)).toBe(false);

      shell.failing.delete("deleted");
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });

      await waitFor(() => {
        expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(noticeIsShown(CHANGED)).toBe(false);
      expect(shell.writes()).toHaveLength(1);
    });
  });

  it("keeps a customized built-in's detail open after its viewing host disappears", async () => {
    const hosts = [VIEWING_HOST];
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      hosts,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    );
    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();

    hosts.splice(0, 1);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.host.list",
          { environmentId: ENVIRONMENT_ID },
          SIGNED_IN_USER,
          [],
        ).queryKey,
      });
    });

    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
    const stillOpen = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(stillOpen).findByText("Changed copy.")).toBeTruthy();
  });

  it("moves an open customized built-in's detail to Built-in alone after a refreshed list", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    );
    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();
    expect(within(detail).getByText("Customized")).toBeTruthy();

    shell.skills = [
      changedSkill({
        shared: "reset-v3",
        builtIn: { name: "traycer-changed", settled: "settled-v1" },
        inUse: null,
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        within(
          screen.getByRole("dialog", { name: "traycer-changed" }),
        ).queryByText("Customized"),
      ).toBeNull();
    });
    expect(
      within(screen.getByRole("dialog", { name: "traycer-changed" })).getByText(
        "Built-in",
      ),
    ).toBeTruthy();
  });

  it("keeps the selected stored file when the in-use version is reread", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "copy-v2",
      {
        "SKILL.md": "Changed copy.\n",
        "guide.txt": "Guide from the first version.\n",
      },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "copy-v3",
      {
        "SKILL.md": "Changed copy, revised.\n",
        "guide.txt": "Guide from the reread version.\n",
      },
      { name: "traycer-changed" },
    );
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-changed");
    const guide = within(detail).getByRole("button", { name: "guide.txt" });
    await user.click(guide);
    expect(
      await within(detail).findByText("Guide from the first version."),
    ).toBeTruthy();

    shell.skills = [
      changedSkill({
        shared: "copy-v3",
        inUse: {
          version: "copy-v3",
          name: "traycer-changed",
          description: "Changed copy description, revised.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(2),
        },
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(
      await within(detail).findByText("Guide from the reread version."),
    ).toBeTruthy();
    expect(
      within(detail)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("keeps an ordinary detail closed after removal and restore arrive through page reads", async () => {
    const request = waitingChange({
      version: "ordinary-waiting",
      name: "ordinary-skill",
    });
    const shell = new SkillStoreShell();
    shell.skills = [ordinarySkill([request])];
    shell.addVersion(
      "ordinary-v1",
      { "SKILL.md": "Ordinary copy.\n" },
      { name: "ordinary-skill" },
    );
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Needs approval" });
    await user.click(await findListRow("ordinary-skill"));
    expect(
      await screen.findByRole("dialog", { name: "ordinary-skill" }),
    ).toBeTruthy();

    shell.skills = [];
    shell.deleted = [
      deletedSkill({
        skillId: "ordinary-skill",
        name: "ordinary-skill",
        restore: "ordinary-restored-v1",
      }),
    ];
    await act(async () => {
      await Promise.all([
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
      ]);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");

    shell.skills = [ordinarySkill([])];
    shell.deleted = [];
    await act(async () => {
      await Promise.all([
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
      ]);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("says when built-in skills show when no computer serves them", async () => {
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      listNotServed: true,
    });

    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
  });

  it("names no computer and offers no host choice while built-ins are listed from a computer, with another one reachable", async () => {
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      hosts: [OLD_HOST, NEW_HOST],
    });

    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expectNoHostChoice();
  });

  it("says when built-ins show without offering to pick a computer, though another host is reachable", async () => {
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      hosts: [OLD_HOST, NEW_HOST],
      listNotServed: true,
    });

    expect(await screen.findByText(BUILT_INS_SHOW_WHEN_ONLINE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pick one." })).toBeNull();
    expectNoHostChoice();
  });

  it("shows Retry and no host choice when the chosen computer does not support built-in skills, though another host is reachable", async () => {
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      hosts: [OLD_HOST, NEW_HOST],
      unsupportedRequester: "viewing",
    });

    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expectNoHostChoice();
  });

  it("shows Retry beside cached Built-in rows after a catalog refresh fails, then replaces the catalog on retry", async () => {
    const catalog: {
      failed: boolean;
      release: string;
      skills: readonly BuiltInCatalogEntry[];
    } = {
      failed: false,
      release: RELEASE,
      skills: SHIPPED,
    };
    const harness = mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      catalog,
    });
    const user = userEvent.setup();
    const builtIn = within(
      await screen.findByRole("tabpanel", { name: /^Skills/ }),
    );
    expect(
      await builtIn.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.builtInSkills.list",
      ),
    ).toHaveLength(1);
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.list");

    catalog.failed = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
      status: "error",
      fetchStatus: "idle",
    });
    expect(builtIn.getByRole("button", { name: /^traycer-new/ })).toBeTruthy();
    const retry = await builtIn.findByRole("button", { name: "Retry" });

    catalog.failed = false;
    catalog.release = "app-v2";
    catalog.skills = [
      ...SHIPPED.filter((skill) => skill.name !== "traycer-new"),
      { name: "traycer-later", description: "Added in the next release." },
    ];
    await user.click(retry);

    expect(
      await builtIn.findByRole("button", { name: /^traycer-later/ }),
    ).toBeTruthy();
    expect(builtIn.queryByRole("button", { name: /^traycer-new/ })).toBeNull();
    expect(builtIn.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("retries an independent failed shipped-file read", async () => {
    const failure = { enabled: true };
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      failRead: failure,
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    expect(
      await within(dialog).findByText("Couldn't read this skill."),
    ).toBeTruthy();

    failure.enabled = false;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(
      await within(dialog).findByRole("button", { name: "guide.txt" }),
    ).toBeTruthy();
  });

  it("keeps the selected shipped file and cached preview with Retry after a same-key read fails, then refreshes it", async () => {
    const failure = { enabled: false };
    let guideText = "Initial cached guide.";
    const readFiles = (name: string): BuiltInFile[] =>
      builtInFiles(name).map((file) =>
        file.path === "guide.txt"
          ? { ...file, content: btoa(`${guideText}\n`) }
          : file,
      );
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        inUse: null,
        waiting: [],
      }),
    );
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      failRead: failure,
      readFiles,
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    const guide = await within(dialog).findByRole("button", {
      name: "guide.txt",
    });
    await user.click(guide);
    expect(
      await within(dialog).findByText("Initial cached guide."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1);
    });
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.read");

    failure.enabled = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
    });

    expect(
      within(dialog)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(dialog).getByText("Initial cached guide.")).toBeTruthy();
    const retry = await within(dialog).findByRole("button", {
      name: "Retry",
    });
    guideText = "Refreshed guide.";
    failure.enabled = false;
    await user.click(retry);

    expect(await within(dialog).findByText("Refreshed guide.")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("shows no preview for undecodable and NUL files with a readable file between", async () => {
    const shell = shellWith();
    mountBuiltInPageWithOptions(shell, true, "admin", {
      readFiles: (name) => [
        ...builtInFiles(name),
        { path: "broken.dat", content: btoa(String.fromCharCode(255)) },
        { path: "nul.txt", content: btoa("\u0000binary data") },
      ],
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.click(
      within(dialog).getByRole("button", { name: "broken.dat" }),
    );
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "guide.txt" }));
    expect(
      await within(dialog).findByText(
        "Detailed built-in guide for traycer-new.",
      ),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "nul.txt" }));
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
  });

  it("opens an untouched shipped skill, shows its files, and only offers History once it has a stored copy", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.histories.set("copy-changed", [
      historyVersion({
        version: "copy-v2",
        reason: "Saved updated instructions.",
      }),
    ]);
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();

    const following = await openShippedSkill(user, "traycer-new");
    expect(within(following).getByText("Built-in")).toBeTruthy();
    expect(
      within(following).getByRole("button", { name: "guide.txt" }),
    ).toBeTruthy();
    await user.click(
      within(following).getByRole("button", { name: "guide.txt" }),
    );
    expect(
      await within(following).findByText(
        "Detailed built-in guide for traycer-new.",
      ),
    ).toBeTruthy();
    expect(
      within(following).queryByRole("tab", { name: "History" }),
    ).toBeNull();
    await user.click(within(following).getByRole("button", { name: "Close" }));

    const changed = await openShippedSkill(user, "traycer-changed");
    await user.click(within(changed).getByRole("tab", { name: "History" }));
    expect(
      await within(changed).findByText("Saved updated instructions."),
    ).toBeTruthy();
  });

  it("does not offer widening from a changed built-in", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).queryByRole("button", { name: "Team" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: "Widen" })).toBeNull();
  });

  it("opens a waiting built-in from Needs approval over the Skills tab", async () => {
    const update = waitingChange({
      version: "update-v1",
      name: "traycer-changed",
      by: FILED_BY_TRAYCER,
    });
    const shell = shellWith(
      changedSkill({
        shared: "ours-v1",
        inUse: {
          version: "ours-v1",
          name: "traycer-changed",
          description: "Changed copy.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(20),
        },
        builtIn: { name: "traycer-changed", settled: "app-v0" },
        waiting: [update],
      }),
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "traycer-changed", false));

    const dialog = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(within(dialog).getByText("Customized")).toBeTruthy();
  });

  it("reuses the open dialog's version read after returning from History", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.histories.set("copy-changed", [
      historyVersion({ version: "copy-v2", reason: "Current copy" }),
    ]);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-changed");
    await within(detail).findByText("Changed copy.");
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const versionReads = shell
      .callsTo("version")
      .filter((call) => call.body.version === "copy-v2").length;
    expect(versionReads).toBe(1);

    await user.click(within(detail).getByRole("tab", { name: "History" }));
    expect(
      await within(detail).findByRole("button", { name: /Current/ }),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const readsBeforeReturning = shell
      .callsTo("version")
      .filter((call) => call.body.version === "copy-v2").length;
    await user.click(within(detail).getByRole("tab", { name: "Skill" }));
    await within(detail).findByText("Changed copy.");
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(
      shell
        .callsTo("version")
        .filter((call) => call.body.version === "copy-v2"),
    ).toHaveLength(readsBeforeReturning);
  });

  it("closes a changed built-in's detail when Deleted is refused and recovers its row through Retry", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await openShippedSkill(user, "traycer-changed");

    shell.failing.set("deleted", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    const refused = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && state.data === null;
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await refused;
    });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "traycer-changed" }),
    ).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.hasAttribute("disabled")).toBe(false);

    shell.failing.delete("deleted");
    const recovered = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && Array.isArray(state.data);
    });
    await user.click(retry);
    await recovered;
    expect(
      await screen.findByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("keeps a changed built-in's detail open when Deleted fails to answer", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await openShippedSkill(user, "traycer-changed");

    shell.failing.set("deleted", { kind: "no_response" });
    const failed = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && state.status === "error";
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await failed;
    });

    expect(
      screen.getByRole("dialog", { name: "traycer-changed" }),
    ).toBeTruthy();
  });
});

import {
  RELEASE,
  FILED_BY_TRAYCER,
  changedSkill,
  deletedBuiltIn,
  ordinarySkill,
  shellWith,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  openShippedSkill,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { RELEASE_BOT } from "./skill-list-world";
import {
  SkillStoreShell,
  ENVIRONMENT_ID,
  byBot,
  findListRow,
  listedSkill,
  minutesAgo,
  modeSelectOf,
  SIGNED_IN_USER,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

describe("an opened built-in", () => {
  it("opens the built-in a copy was derived from when its Derived from mark is clicked", async () => {
    const shell = shellWith(ordinarySkill([]));
    shell.derivations.set("ordinary-skill", {
      kind: "built_in",
      name: "traycer-new",
      release: RELEASE,
    });
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("ordinary-skill"));
    const copy = await screen.findByRole("dialog", { name: "ordinary-skill" });

    await user.click(
      await within(copy).findByRole("button", {
        name: "Derived from traycer-new",
      }),
    );

    const source = await screen.findByRole("dialog", { name: "traycer-new" });
    expect(within(source).getByText("Built-in")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "ordinary-skill" })).toBeNull();
  });

  it.each([
    {
      why: "no computer ships it",
      options: { catalog: { failed: false, release: RELEASE, skills: [] } },
      removed: [],
      source: "traycer-new",
    },
    {
      why: "no computer serves built-ins",
      options: { listNotServed: true },
      removed: [],
      source: "traycer-new",
    },
    {
      why: "it was removed here",
      options: {},
      removed: [deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" })],
      source: "traycer-new",
    },
    {
      why: "it was removed here under its fixed id after a rename",
      options: {
        catalog: {
          failed: false,
          release: RELEASE,
          skills: [
            {
              id: "traycer-review",
              name: "traycer-code-review",
              description: "Review code",
            },
          ],
        },
      },
      removed: [
        {
          ...deletedBuiltIn({ skillId: "copy-review", name: "traycer-review" }),
          builtInId: "traycer-review",
        },
      ],
      source: "traycer-code-review",
    },
  ])(
    "shows Derived from as a plain mark, not a link, when $why",
    async ({ options, removed, source }) => {
      const shell = shellWith(ordinarySkill([]));
      shell.derivations.set("ordinary-skill", {
        kind: "built_in",
        name: source,
        release: RELEASE,
      });
      shell.deleted = removed;
      mountBuiltInPageWithOptions(shell, true, "admin", options);
      const user = userEvent.setup();
      await user.click(await findListRow("ordinary-skill"));
      const copy = await screen.findByRole("dialog", {
        name: "ordinary-skill",
      });

      const mark = await within(copy).findByText(`Derived from ${source}`);
      expect(
        within(copy).queryByRole("button", { name: `Derived from ${source}` }),
      ).toBeNull();
      await user.click(mark);

      expect(screen.getByRole("dialog", { name: "ordinary-skill" })).toBe(copy);
    },
  );

  /** A copy of the ordinary skill, derived from the built-in traycer-new, which a change by Scribe waits on. */
  function derivedFromWaitingBuiltIn(): SkillStoreShell {
    const shell = shellWith(
      ordinarySkill([]),
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        frozen: true,
        inUse: null,
        waiting: [
          waitingChange({
            version: "scribe-v1",
            name: "traycer-new",
            by: byBot("Scribe"),
          }),
        ],
      }),
    );
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Saved Traycer marker.\n" },
      { name: "traycer-new" },
    );
    shell.derivations.set("ordinary-skill", {
      kind: "built_in",
      name: "traycer-new",
      release: RELEASE,
    });
    return shell;
  }

  it("opens the built-in a copy was derived from with its waiting change, as its row does", async () => {
    mountBuiltInPage(derivedFromWaitingBuiltIn(), true, "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("ordinary-skill"));
    const copy = await screen.findByRole("dialog", { name: "ordinary-skill" });

    await user.click(
      await within(copy).findByRole("button", {
        name: "Derived from traycer-new",
      }),
    );

    const source = await screen.findByRole("dialog", { name: "traycer-new" });
    expect(
      within(source).getByText("Scribe wants to change this."),
    ).toBeTruthy();
    expect(within(source).getByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "ordinary-skill" })).toBeNull();
  });

  it("opens the waiting change itself when no computer can show the built-in a copy was derived from", async () => {
    mountBuiltInPageWithOptions(derivedFromWaitingBuiltIn(), true, "admin", {
      listNotServed: true,
    });
    const user = userEvent.setup();
    await user.click(await findListRow("ordinary-skill"));
    const copy = await screen.findByRole("dialog", { name: "ordinary-skill" });

    await user.click(
      await within(copy).findByRole("button", {
        name: "Derived from traycer-new",
      }),
    );

    const review = await screen.findByRole("dialog", { name: "traycer-new" });
    expect(await within(review).findByText(/Change from Scribe/)).toBeTruthy();
    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "ordinary-skill" })).toBeNull();
  });

  it("shows Built-in alone while it follows the app, with its tooltip, and offers no Reset", async () => {
    mountBuiltInPage(shellWith(), true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");

    expect(
      within(dialog).getByText("The current shipped instructions."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Customized")).toBeNull();
    await user.hover(within(dialog).getByText("Built-in"));
    expect(await screen.findByText("Shipped with the app.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(
      await screen.findByRole("menuitem", { name: "Remove" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Reset to Traycer's" }),
    ).toBeNull();
  });

  it("shows Customized beside Built-in once the environment changed it, with its tooltip", async () => {
    mountBuiltInPage(shellWith(changedSkill(undefined)), true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).getByText("Changed copy description.")).toBeTruthy();
    expect(within(dialog).getByText("Built-in")).toBeTruthy();
    await user.hover(within(dialog).getByText("Customized"));
    expect(
      await screen.findByText(
        "This environment has its own version. Traycer's updates wait for approval.",
      ),
    ).toBeTruthy();
  });

  it("says Traycer has an update on a customized built-in, and Review opens the update with Keep yours and Take Traycer's", async () => {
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
        },
        builtIn: { name: "traycer-changed", settled: "app-v0" },
        waiting: [
          waitingChange({
            version: "traycer-v1",
            name: "traycer-changed",
            by: FILED_BY_TRAYCER,
          }),
        ],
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
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).getByText("Traycer has an update.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Review" }));

    const review = await screen.findByRole("dialog");
    expect(
      await within(review).findByRole("button", { name: "Keep yours" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Take Traycer's" }),
    ).toBeTruthy();
  });
});

describe("an opened built-in beside a team's changed copy", () => {
  /** The team's changed copy of traycer-changed, in use on `places`. */
  function changedCopyOn(places: readonly Place[]): ListedSkill {
    return changedSkill({
      inUse: {
        version: "copy-v2",
        name: "traycer-changed",
        description: "Changed copy description.",
        places,
        changedAt: minutesAgo(20),
      },
    });
  }

  /** Both rows named traycer-changed: the copy's, under its bot, and Traycer's own. */
  async function copyAndOwnRows(): Promise<{
    readonly copyRow: HTMLElement;
    readonly ownRow: HTMLElement;
  }> {
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^traycer-changed/ }),
      ).toHaveLength(2),
    );
    const rows = screen.getAllByRole("button", { name: /^traycer-changed/ });
    const copyRow = rows.find((row) =>
      row.textContent.includes("Only Release bot"),
    );
    const ownRow = rows.find((row) => row !== copyRow);
    if (copyRow === undefined || ownRow === undefined)
      throw new Error("expected the copy's row and Traycer's own");
    return { copyRow, ownRow };
  }

  it("opens Traycer's own from its row with the shipped text, and offers no setting change, Remove or Applies to there", async () => {
    mountBuiltInPage(shellWith(changedCopyOn([RELEASE_BOT])), true, "admin");
    const user = userEvent.setup();
    await user.click((await copyAndOwnRows()).ownRow);
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });

    expect(within(dialog).getByText("Built-in")).toBeTruthy();
    expect(within(dialog).queryByText("Customized")).toBeNull();
    await user.click(
      await within(dialog).findByRole("button", { name: "guide.txt" }),
    );
    expect(
      await within(dialog).findByText(
        "Detailed built-in guide for traycer-changed.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Changed copy.")).toBeNull();
    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(true);
    // Read before the menu opens: its modal layer hides the dialog from role
    // queries, and a missing button would then read as a disabled one.
    expect(
      within(dialog)
        .getByRole("button", { name: /^Applies to/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(
      (await screen.findByRole("menuitem", { name: "Remove" })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("opens the copy as a skill from its row under its bot, with the team's text and its controls", async () => {
    mountBuiltInPage(shellWith(changedCopyOn([RELEASE_BOT])), true, "admin");
    const user = userEvent.setup();
    await user.click((await copyAndOwnRows()).copyRow);
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });

    expect(await within(dialog).findByText("Changed copy.")).toBeTruthy();
    expect(within(dialog).getByText("Customized")).toBeTruthy();
    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false);
    expect(
      within(dialog).getByRole("button", { name: /^Applies to/ }),
    ).toBeTruthy();
  });

  it("opens Traycer's own from a derived skill's mark, not the copy that covers one bot", async () => {
    const shell = shellWith(changedCopyOn([RELEASE_BOT]), ordinarySkill([]));
    shell.derivations.set("ordinary-skill", {
      kind: "built_in",
      name: "traycer-changed",
      release: RELEASE,
    });
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("ordinary-skill"));
    const derived = await screen.findByRole("dialog", {
      name: "ordinary-skill",
    });

    await user.click(
      await within(derived).findByRole("button", {
        name: "Derived from traycer-changed",
      }),
    );

    const source = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(within(source).getByText("Built-in")).toBeTruthy();
    expect(within(source).queryByText("Customized")).toBeNull();
    expect(modeSelectOf(source).hasAttribute("disabled")).toBe(true);
  });

  /**
   * traycer-new is open as the app's own and active: read, setting and Applies
   * to enabled. Then the list gains a changed copy of it on `places`.
   */
  async function openActiveOwnThenGainCopyOn(
    places: readonly Place[],
  ): Promise<void> {
    const shell = shellWith();
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const own = await openShippedSkill(user, "traycer-new");
    await waitFor(() =>
      expect(modeSelectOf(own).hasAttribute("disabled")).toBe(false),
    );
    expect(
      within(own)
        .getByRole("button", { name: /^Applies to/ })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(within(own).queryByText("Customized")).toBeNull();

    shell.skills = [
      changedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "settled-v1" },
        inUse: {
          version: "copy-v2",
          name: "traycer-new",
          description: "Changed copy description.",
          places,
          changedAt: minutesAgo(20),
        },
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
  }

  const openTraycerNew = () =>
    within(screen.getByRole("dialog", { name: "traycer-new" }));

  it("moves an open built-in to a changed copy that covers the whole environment, with Applies to still on", async () => {
    await openActiveOwnThenGainCopyOn([{ kind: "environment" }]);

    await waitFor(() =>
      expect(openTraycerNew().getByText("Customized")).toBeTruthy(),
    );
    expect(
      openTraycerNew()
        .getByRole("button", { name: /^Applies to/ })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("turns an open built-in read-only, staying on Traycer's own, when the changed copy covers only one bot", async () => {
    await openActiveOwnThenGainCopyOn([RELEASE_BOT]);

    await waitFor(() =>
      expect(
        modeSelectOf(
          screen.getByRole("dialog", { name: "traycer-new" }),
        ).hasAttribute("disabled"),
      ).toBe(true),
    );
    expect(
      openTraycerNew()
        .getByRole("button", { name: /^Applies to/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(openTraycerNew().queryByText("Customized")).toBeNull();
    expect(openTraycerNew().getByText("Built-in")).toBeTruthy();
  });
});

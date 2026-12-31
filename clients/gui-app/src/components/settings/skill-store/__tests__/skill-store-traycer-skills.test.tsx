import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import {
  RELEASE_BOT,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import {
  binOf,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  drawnIn,
  findListRow,
  findNotice,
  minutesAgo,
  modeSelectOf,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  noticeIsShown,
  rowAround,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  whoGetsItButtonName,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const CHANGED = "This changed while you were looking.";
const REFUSED = {
  kind: "answered",
  status: 403,
  text: JSON.stringify({ code: "environment_action_forbidden" }),
} as const;

function shellWithTraycers(
  ...traycerSkills: SkillStoreShell["traycerSkills"]
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.traycerSkills = traycerSkills;
  return shell;
}

async function openSkill(user: UserEvent, name: string): Promise<HTMLElement> {
  await user.click(await findListRow(name));
  return screen.findByRole("dialog", { name });
}

/** The switch of one of Traycer's skills, in its row or over it when it is open. */
function switchIn(container: HTMLElement): HTMLElement {
  return within(container).getByRole("switch", { name: /^traycer-/ });
}

function isOn(control: HTMLElement): boolean {
  return control.getAttribute("aria-checked") === "true";
}

/** The bodies of the calls that turned one of Traycer's skills on or off. */
function switched(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("traycer-skill").map((call) => call.body);
}

/** Waits until the store has taken `count` changes and the list has been read after the last. */
async function settled(shell: SkillStoreShell, count: number): Promise<void> {
  await waitFor(() => {
    expect(switched(shell)).toHaveLength(count);
    expect(screen.queryByTestId("pending-spinner")).toBeNull();
  });
}

describe("Traycer's skills on the Skills page", () => {
  it.each(["team", "personal"] as const)(
    "are listed from the cloud in %s with no computer there to read them from",
    async (environment) => {
      const shell = shellWithTraycers(
        traycerSkill({ name: "traycer-debate" }),
        traycerSkill({ name: "traycer-housekeeping" }),
      );
      mountSkillsPageWithHandlers(shell, environment, "owner", {
        "environment.host.list": () => ({ hosts: [] }),
      });

      for (const name of ["traycer-debate", "traycer-housekeeping"]) {
        const row = within(await findListRow(name));
        expect(row.getByText("Traycer built-in")).toBeTruthy();
        // The mode of a skill the app updates.
        expect(row.getByText(skillModeLabel("auto_update"))).toBeTruthy();
      }
      const list = screen.getByRole("tabpanel", { name: /^Shared/ });
      expect(within(list).queryByText(/computer|online/i)).toBeNull();
    },
  );

  it("open on their text, marked Built-in, with no description under the name, their mode said and nothing to set but the switch", async () => {
    mountSkillsPage(
      shellWithTraycers(traycerSkill({ name: "traycer-review" })),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    const dialog = await openSkill(user, "traycer-review");

    expect(
      await within(dialog).findByText("traycer-review's text."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("What traycer-review does.")).toBeNull();
    expect(within(dialog).getByText("Traycer built-in")).toBeTruthy();
    expect(within(dialog).queryByText("Edited here")).toBeNull();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: whoGetsItButtonName() }),
    ).toBeNull();
    expect(within(dialog).queryByRole("tab", { name: "History" })).toBeNull();
    expect(
      await tooltipOf(within(dialog).getByText(skillModeLabel("auto_update"))),
    ).toBe("Updates with the app.");
    expect(await tooltipOf(switchIn(dialog))).toBe("On. Agents use it.");
    const bin = binOf(dialog, "traycer-review");
    expect(await tooltipOf(bin)).toBe(
      "Comes with Traycer. Turn it off instead.",
    );
    await user.click(bin);
    expect(
      screen.queryByRole("dialog", { name: "Delete traycer-review?" }),
    ).toBeNull();
  });

  it("can be turned off and on by a member, at once, and stay in Shared and open, with nothing left waiting", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-review");
    const release = shell.hold("traycer-skill");

    await user.click(switchIn(dialog));

    // It shows what was pressed before the store has answered.
    expect(isOn(switchIn(dialog))).toBe(false);
    expect(switchIn(dialog).getAttribute("aria-disabled")).toBe("true");
    release();
    await settled(shell, 1);
    await waitFor(() =>
      expect(switchIn(dialog).getAttribute("aria-disabled")).toBeNull(),
    );
    expect(await tooltipOf(switchIn(dialog))).toBe("Off. Me turned it off.");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    const row = await findListRow("traycer-review");
    expect(isOn(switchIn(row))).toBe(false);
    // Nothing waits: the tab has no number.
    expect(screen.getByRole("tab", { name: "Needs approval" })).toBeTruthy();

    await user.click(switchIn(row));

    await settled(shell, 2);
    expect(await tooltipOf(switchIn(row))).toBe("On. Agents use it.");
    expect(switched(shell)).toEqual(
      [false, true].map((enabled) => ({
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        name: "traycer-review",
        enabled,
      })),
    );
    expect(shell.writes()).toEqual([]);
  });

  it("list one that arrived off, or that a person turned off, to be turned on", async () => {
    const shell = shellWithTraycers(
      traycerSkill({ name: "traycer-arrived", off: { by: null, at: null } }),
      traycerSkill({
        name: "traycer-review",
        off: { by: "Dana", at: minutesAgo(60) },
      }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    expect(isOn(switchIn(await findListRow("traycer-review")))).toBe(false);
    const arrived = switchIn(await findListRow("traycer-arrived"));
    expect(isOn(arrived)).toBe(false);
    await user.click(arrived);

    await settled(shell, 1);
    expect(isOn(arrived)).toBe(true);
  });

  it.each([
    { to: "off", off: null },
    { to: "on", off: { by: "Dana", at: 1 } },
  ])(
    "say what failed when turning one $to is refused, and keep it as it was",
    async ({ to, off }) => {
      const shell = shellWithTraycers(
        traycerSkill({ name: "traycer-review", off }),
      );
      shell.failing.set("traycer-skill", REFUSED);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openSkill(user, "traycer-review");

      await user.click(switchIn(dialog));

      await findNotice(`Couldn't turn traycer-review ${to}.`);
      await waitFor(() => {
        expect(isOn(switchIn(dialog))).toBe(off === null);
      });
    },
  );

  it("stay open when someone else turns off the one that is open, and the switch follows", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-review");
    expect(isOn(switchIn(dialog))).toBe(true);

    shell.traycerSkills = [
      traycerSkill({
        name: "traycer-review",
        off: { by: "Dana", at: minutesAgo(1) },
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(isOn(switchIn(dialog))).toBe(false));
    expect(dialog.isConnected).toBe(true);
    expect(noticeIsShown(CHANGED)).toBe(false);
  });

  it("offer Retry when their text cannot be read", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    shell.failing.set("traycer-files", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-review");
    expect(
      await within(dialog).findByText("Couldn't read this skill."),
    ).toBeTruthy();

    shell.failing.delete("traycer-files");
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(
      await within(dialog).findByText("traycer-review's text."),
    ).toBeTruthy();
  });
});

describe("a copy of one of Traycer's skills", () => {
  /** The rows of Shared for `name`, top to bottom. */
  function rowsNamed(name: string): HTMLElement[] {
    return screen.getAllByRole("button", { name }).map(rowAround);
  }

  const derived = { kind: "traycer_skill", name: "traycer-review" } as const;

  /** A copy under a name of its own, History saying it was drafted from Traycer's. */
  function shellWithCopy(
    traycers: SkillStoreShell["traycerSkills"][number],
  ): SkillStoreShell {
    const shell = shellWithTraycers(traycers);
    shell.skills = [
      skillOn(TEAM_OWNER, "review-for-acme", [WHOLE_ENVIRONMENT]),
    ];
    shell.derivations.set("review-for-acme", derived);
    return shell;
  }

  it.each([
    { state: "on", off: null },
    { state: "off", off: { by: "Dana", at: 1 } },
  ])(
    "opens Traycer's from its Derived from mark while that is $state",
    async ({ off }) => {
      mountSkillsPage(
        shellWithCopy(traycerSkill({ name: "traycer-review", off })),
        "team",
        "admin",
      );
      const user = userEvent.setup();
      const copy = await openSkill(user, "review-for-acme");

      await user.click(
        await within(copy).findByRole("button", {
          name: "Derived from traycer-review",
        }),
      );

      const source = await screen.findByRole("dialog", {
        name: "traycer-review",
      });
      expect(within(source).getByText("Traycer built-in")).toBeTruthy();
    },
  );

  it("under the same name for a bot is that bot's skill: both are listed, and deleting it leaves Traycer's", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    shell.skills = [skillOn(TEAM_OWNER, "traycer-review", [RELEASE_BOT])];
    shell.addVersion(
      "traycer-review-v1",
      { "SKILL.md": "The bot's own text." },
      { name: "traycer-review" },
    );
    shell.onWrite = () => {
      shell.skills = [];
      return {
        status: 200,
        body: { outcome: "live", skillId: "traycer-review", version: "gone" },
      };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await waitFor(() => expect(rowsNamed("traycer-review")).toHaveLength(2));
    // Newest first, so Traycer's, which has no time, stands last.
    const [own, traycers] = rowsNamed("traycer-review");
    expect(drawnIn(own, "Release bot")).toBeTruthy();
    expect(drawnIn(traycers, "All of Acme")).toBeTruthy();

    await user.click(own);
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(await within(dialog).findByText("The bot's own text.")).toBeTruthy();
    expect(modeSelectOf(dialog)).toBeTruthy();
    await user.click(binOf(dialog, "traycer-review"));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Delete traycer-review?" }),
      ).getByRole("button", { name: "Delete" }),
    );

    await findNotice("Deleted");
    await waitFor(() => expect(rowsNamed("traycer-review")).toHaveLength(1));
    expect(
      within(rowsNamed("traycer-review")[0]).getByText("Traycer built-in"),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([
      {
        kind: "delete",
        skillId: "traycer-review",
        base: "traycer-review-v1",
        reason: "Deleted",
      },
    ]);
    expect(switched(shell)).toEqual([]);
  });
});

import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  findListRow,
  findNotice,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageForPick,
  mountSkillsPageWithHandlers,
  openMoreMenu,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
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

/** Removes the open skill through its ⋯ menu and the question it asks. */
async function removeOpenSkill(
  user: UserEvent,
  dialog: HTMLElement,
  name: string,
): Promise<void> {
  const menu = await openMoreMenu(user, dialog);
  await user.click(within(menu).getByRole("menuitem", { name: "Remove" }));
  const question = await screen.findByRole("dialog", {
    name: `Remove ${name}?`,
  });
  await user.click(within(question).getByRole("button", { name: "Remove" }));
}

/** The bodies of the calls that turned one of Traycer's skills on or off. */
function switched(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("traycer-skill").map((call) => call.body);
}

function rowUnderDeleted(name: string): HTMLElement {
  const row = within(screen.getByLabelText("Deleted skills"))
    .getByText(name)
    .closest("div.grid");
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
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

      expect(await findListRow("traycer-debate")).toBeTruthy();
      expect(await findListRow("traycer-housekeeping")).toBeTruthy();
      const list = screen.getByRole("tabpanel", { name: /^Skills/ });
      expect(within(list).getByText("From Traycer · built-in")).toBeTruthy();
      expect(within(list).queryByText(/computer|online/i)).toBeNull();
    },
  );

  it("open on their text, marked Built-in, with no description under the name and nothing to set, only Remove", async () => {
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
    expect(within(dialog).getByText("Built-in")).toBeTruthy();
    expect(within(dialog).queryByText("Customized")).toBeNull();
    expect(
      within(dialog).queryByRole("combobox", { name: "Skill setting" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /^Applies to/ }),
    ).toBeNull();
    expect(within(dialog).queryByRole("tab", { name: "History" })).toBeNull();
    const menu = await openMoreMenu(user, dialog);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Remove"]);
  });

  it("can be removed and restored by a member, at once, with nothing left waiting", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-review");

    const menu = await openMoreMenu(user, dialog);
    await user.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    const question = await screen.findByRole("dialog", {
      name: "Remove traycer-review?",
    });
    expect(
      within(question).getByText(
        "Agents stop using it. It stays under Deleted.",
      ),
    ).toBeTruthy();
    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await findNotice("Removed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const removed = rowUnderDeleted("traycer-review");
    expect(within(removed).getByText("Built-in")).toBeTruthy();
    expect(await tooltipOf(within(removed).getByText("Me"))).toMatch(
      /^Removed by Me/,
    );
    // Nothing waits: the tab has no number.
    expect(screen.getByRole("tab", { name: "Needs approval" })).toBeTruthy();

    await user.click(within(removed).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    expect(await findListRow("traycer-review")).toBeTruthy();
    expect(switched(shell)).toEqual(
      [false, true].map((enabled) => ({
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        name: "traycer-review",
        enabled,
      })),
    );
    expect(shell.writes()).toEqual([]);
  });

  it("list one that arrived off, or whose remover's account is gone, under Deleted to be restored", async () => {
    const shell = shellWithTraycers(
      traycerSkill({ name: "traycer-arrived", off: { by: null, at: null } }),
      traycerSkill({
        name: "traycer-erased",
        off: { by: null, at: minutesAgo(60) },
      }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await screen.findByText("Nothing here yet.");
    expect(screen.queryByRole("button", { name: /^traycer-/ })).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));

    const erased = rowUnderDeleted("traycer-erased");
    expect(await tooltipOf(within(erased).getByText("Someone"))).toBe(
      "Removed by Someone, 1h ago. A deleted account.",
    );
    // Nobody removed the one that arrived off, so it names nobody.
    const arrived = rowUnderDeleted("traycer-arrived");
    expect(within(arrived).queryByText("Someone")).toBeNull();
    await user.click(within(arrived).getByRole("button", { name: "Restore" }));

    await findNotice("Restored");
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    expect(await findListRow("traycer-arrived")).toBeTruthy();
  });

  it("say what failed when removing is refused, and keep the skill and its dialog", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    shell.failing.set("traycer-skill", REFUSED);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-review");

    await removeOpenSkill(user, dialog, "traycer-review");

    await findNotice("Couldn't remove traycer-review.");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(await findListRow("traycer-review")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Deleted" }));
    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
  });

  it("say what failed when restoring is refused, and keep the skill under Deleted", async () => {
    const shell = shellWithTraycers(
      traycerSkill({ name: "traycer-review", off: { by: "Dana", at: 1 } }),
    );
    shell.failing.set("traycer-skill", REFUSED);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));

    await user.click(
      within(rowUnderDeleted("traycer-review")).getByRole("button", {
        name: "Restore",
      }),
    );

    await findNotice("Couldn't restore traycer-review.");
    expect(rowUnderDeleted("traycer-review")).toBeTruthy();
  });

  it("close when someone else removes the one that is open, and say it changed", async () => {
    const shell = shellWithTraycers(traycerSkill({ name: "traycer-review" }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openSkill(user, "traycer-review");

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

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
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

  it("opens Traycer's from its Derived from mark", async () => {
    mountSkillsPage(
      shellWithCopy(traycerSkill({ name: "traycer-review" })),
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
    expect(within(source).getByText("Built-in")).toBeTruthy();
  });

  it("shows Derived from as a plain mark while Traycer's is removed here", async () => {
    mountSkillsPage(
      shellWithCopy(
        traycerSkill({ name: "traycer-review", off: { by: "Dana", at: 1 } }),
      ),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const copy = await openSkill(user, "review-for-acme");

    expect(
      await within(copy).findByText("Derived from traycer-review"),
    ).toBeTruthy();
    expect(
      within(copy).queryByRole("button", {
        name: "Derived from traycer-review",
      }),
    ).toBeNull();
  });

  it("under the same name for a bot is that bot's skill: it replaces Traycer's there, and removing it leaves Traycer's", async () => {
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
    mountSkillsPageForPick(shell, RELEASE_BOT_PICK, "admin", {});
    const user = userEvent.setup();
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^traycer-review/ }),
      ).toHaveLength(2);
    });
    // The bot's own group comes before what reaches it from outside.
    const [own, traycers] = screen.getAllByRole("button", {
      name: /^traycer-review/,
    });
    expect(within(own).queryByText("not in use")).toBeNull();
    expect(within(traycers).getByText("not in use")).toBeTruthy();

    await user.click(own);
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(await within(dialog).findByText("The bot's own text.")).toBeTruthy();
    expect(
      within(dialog).getByRole("combobox", { name: "Skill setting" }),
    ).toBeTruthy();
    await removeOpenSkill(user, dialog, "traycer-review");

    await findNotice("Removed");
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", { name: /^traycer-review/ }),
      ).toHaveLength(1);
    });
    expect(
      screen.getByRole("button", { name: /^traycer-review/ }).textContent,
    ).toContain("Built-in");
    expect(shell.writes()).toEqual([
      {
        kind: "delete",
        skillId: "traycer-review",
        base: "traycer-review-v1",
        reason: "Removed",
      },
    ]);
    expect(switched(shell)).toEqual([]);
  });
});

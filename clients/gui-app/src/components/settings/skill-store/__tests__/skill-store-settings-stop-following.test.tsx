import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOnlyRepository,
  writableRepository,
} from "./skill-repository-world";
import {
  NEW_FROM_AGENTS,
  NO_ANSWER,
  TRAYCER_SOURCE,
  changesAsked,
  followedSkill,
  isSpinning,
  moreFor,
  openSources,
  pickMore,
  picker,
  shellWith,
  sourceNames,
  REFUSED,
} from "./skill-settings-test-support";
import {
  ENVIRONMENT_ID,
  findNotice,
  noticeIsShown,
  unmountSkillsPage,
  type SkillStoreShell,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const HANDLE = "acme/skills";

/** `acme/skills` followed, with two skills here: one on Auto-update and one Frozen. */
function shellFollowing(): SkillStoreShell {
  const shell = shellWith([writableRepository()]);
  shell.skills = [
    followedSkill("held-1", "auto_update", HANDLE, ""),
    followedSkill("held-2", "frozen", HANDLE, ""),
  ];
  return shell;
}

/** The question asked before a repository is no longer followed. */
async function askToStop(user: UserEvent, name: string): Promise<HTMLElement> {
  await pickMore(user, name, "Stop following…");
  return screen.findByRole("dialog", { name: `Stop following ${name}?` });
}

function radio(dialog: HTMLElement, label: string): HTMLElement {
  return within(dialog).getByRole("radio", { name: new RegExp(`^${label}`) });
}

function stop(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Stop following" });
}

async function closed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}

function stopSent(shell: SkillStoreShell): unknown[] {
  return shell.callsTo("repository/stop").map(({ body }) => ({
    caller: body.caller,
    sourceId: body.sourceId,
    skills: body.skills,
  }));
}

const PERSON = { as: "person", environmentId: ENVIRONMENT_ID };

describe("ST: Stop following", () => {
  it("asks keep or delete with keep picked, in one question with no mode to choose and nothing about Frozen ones", async () => {
    await openSources(shellFollowing(), "admin");
    const user = userEvent.setup();

    const dialog = await askToStop(user, HANDLE);

    expect(dialog.textContent).toContain("2 skills");
    expect(
      radio(dialog, "Keep a copy in Traycer").getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      radio(dialog, "Delete its skills").getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(dialog.textContent).not.toMatch(/frozen|supervised/i);
  });

  it.each([
    { choice: "Keep a copy in Traycer", word: "keep" },
    { choice: "Delete its skills", word: "delete" },
  ])(
    "sends $word as a plain word in one request, then the row is gone and the keyboard is on the tab",
    async ({ choice, word }) => {
      const shell = shellFollowing();
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const dialog = await askToStop(user, HANDLE);
      await user.click(radio(dialog, choice));

      await user.click(stop(dialog));

      await findNotice(`Stopped following ${HANDLE}.`);
      await closed();
      expect(stopSent(shell)).toEqual([
        { caller: PERSON, sourceId: "repo-writable", skills: word },
      ]);
      // Keeping is one step for all of them: no mode is set, no skill written.
      expect(changesAsked(shell)).toEqual(["repository/stop"]);
      await waitFor(() => {
        expect(sourceNames()).toEqual(["Made here", TRAYCER_SOURCE]);
      });
      expect(document.activeElement).toBe(
        screen.getByRole("tab", { name: "Sources" }),
      );
    },
  );

  it("asks nothing about skills of a repository that has none here", async () => {
    const shell = shellWith([
      { ...writableRepository(), skills: [], skillsHeld: 0 },
    ]);
    await openSources(shell, "admin");
    const user = userEvent.setup();

    const dialog = await askToStop(user, HANDLE);

    expect(within(dialog).queryByRole("radio")).toBeNull();
    await user.click(stop(dialog));
    await findNotice(`Stopped following ${HANDLE}.`);
    expect(shell.callsTo("repository/stop")).toHaveLength(1);
  });

  it.each([
    { goTo: "that repository", goes: { sourceId: "repo-writable" } },
    { goTo: "Traycer", goes: null },
  ])(
    "says that new skills start as Supervised again only where they went there as pull requests: $goTo",
    async ({ goes }) => {
      const shell = shellFollowing();
      shell.newSkillsIn = goes;
      await openSources(shell, "admin");
      const user = userEvent.setup();

      const dialog = await askToStop(user, HANDLE);

      expect(/start as Supervised again/.test(dialog.textContent)).toBe(
        goes !== null,
      );
    },
  );

  it("shows that new skills start as Supervised once it has stopped following where they went", async () => {
    const shell = shellFollowing();
    shell.newSkillsIn = { sourceId: "repo-writable" };
    await openSources(shell, "admin");
    const user = userEvent.setup();
    expect(picker(NEW_FROM_AGENTS).textContent).toBe(
      "a pull request in acme/skills",
    );

    await user.click(stop(await askToStop(user, HANDLE)));

    await waitFor(() => {
      expect(picker(NEW_FROM_AGENTS).textContent).toBe("Supervised");
    });
  });

  it("names the branch where two of one repository are followed, and stops that one", async () => {
    const shell = shellWith([
      writableRepository(),
      { ...writableRepository(), sourceId: "repo-next", ref: "next" },
      readOnlyRepository(),
    ]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    expect(sourceNames()).toEqual([
      "Made here",
      "acme/skills · main",
      "acme/skills · next",
      "acme/handbook",
      TRAYCER_SOURCE,
    ]);

    await user.click(stop(await askToStop(user, "acme/skills · next")));

    await findNotice("Stopped following acme/skills · next.");
    expect(
      shell.callsTo("repository/stop").map(({ body }) => body.sourceId),
    ).toEqual(["repo-next"]);
  });

  it.each([
    {
      way: "Cancel",
      leave: (user: UserEvent, dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Cancel" })),
    },
    { way: "Escape", leave: (user: UserEvent) => user.keyboard("{Escape}") },
  ])(
    "does nothing on $way, and the keyboard is back on that row's menu button",
    async ({ leave }) => {
      const shell = shellWith([writableRepository(), readOnlyRepository()]);
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const dialog = await askToStop(user, "acme/handbook");

      await leave(user, dialog);

      await closed();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: moreFor("acme/handbook") }),
      );
      expect(shell.callsTo("repository/stop")).toEqual([]);
    },
  );

  it("is under way once it is pressed: the window stays, and nothing can be pressed twice", async () => {
    const shell = shellFollowing();
    const release = shell.hold("repository/stop");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, HANDLE);

    await user.click(stop(dialog));

    await waitFor(() => {
      expect(isSpinning(stop(dialog))).toBe(true);
    });
    expect(
      [
        stop(dialog),
        within(dialog).getByRole("button", { name: "Cancel" }),
        radio(dialog, "Keep a copy in Traycer"),
        radio(dialog, "Delete its skills"),
      ].filter((control) => !control.hasAttribute("disabled")),
    ).toEqual([]);
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: `Stop following ${HANDLE}?` }),
    ).toBeTruthy();
    release();

    await closed();
    expect(shell.callsTo("repository/stop")).toHaveLength(1);
  });

  it("says why it couldn't stop, keeps the repository and the choice, and puts the keyboard back on the button", async () => {
    const shell = shellFollowing();
    shell.failing.set("repository/stop", REFUSED);
    const release = shell.hold("repository/stop");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, HANDLE);
    await user.click(radio(dialog, "Delete its skills"));
    await user.click(stop(dialog));
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    dialog.focus();

    release();

    const notice = await findNotice(`Couldn't stop following ${HANDLE}.`);
    expect(within(notice).getByText("Only an admin can do this.")).toBeTruthy();
    expect(noticeIsShown(`Stopped following ${HANDLE}.`)).toBe(false);
    expect(
      radio(dialog, "Delete its skills").getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() => {
      expect(document.activeElement).toBe(stop(dialog));
    });
    await user.keyboard("{Escape}");
    await closed();
    expect(sourceNames()).toContain(HANDLE);
  });
});

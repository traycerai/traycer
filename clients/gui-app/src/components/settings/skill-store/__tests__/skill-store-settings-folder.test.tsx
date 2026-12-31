import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import { openSkillsNeedsApproval } from "@/components/settings/skill-store/open-skills-page";
import { folderRepository, writableRepository } from "./skill-repository-world";
import {
  FOLDER,
  NO_ANSWER,
  isSpinning,
  moreFor,
  openMore,
  openSources,
  pickMore,
  settingsSent,
  shellWith,
} from "./skill-settings-test-support";
import { MAY_BE_MADE, NO_REACH } from "./skill-store-lost-answers-test-support";
import {
  ENVIRONMENT_ID,
  findNotice,
  noticeIsShown,
  unmountSkillsPage,
  type SkillStoreShell,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const HANDLE = "acme/skills";
const ITEM = "Folder for new skills…";

/** A team whose agents' new skills go to `acme/skills` as pull requests, into `folder`. */
function shellRaisingIn(folder: string | null): SkillStoreShell {
  const shell = shellWith([writableRepository()]);
  shell.newSkillsIn = { sourceId: "repo-writable", folder };
  return shell;
}

async function openFolder(user: UserEvent): Promise<HTMLElement> {
  await pickMore(user, HANDLE, ITEM);
  return screen.findByRole("dialog", { name: FOLDER });
}

function field(dialog: HTMLElement): HTMLInputElement {
  const input = within(dialog).getByRole("textbox", { name: FOLDER });
  if (!(input instanceof HTMLInputElement)) throw new Error("Not a field.");
  return input;
}

async function typeFolder(
  user: UserEvent,
  dialog: HTMLElement,
  typed: string,
): Promise<void> {
  await user.clear(field(dialog));
  if (typed !== "") await user.paste(typed);
}

function apply(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Apply" });
}

async function closed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}

function sentFolder(folder: string): object {
  return {
    setting: "new_skills",
    start: { as: "pull_request", sourceId: "repo-writable", folder },
  };
}

describe("SO3: the folder new skills go to", () => {
  it.each([
    {
      goTo: "that repository",
      goes: { sourceId: "repo-writable" },
      mayPropose: true,
      offered: [true, false],
    },
    {
      goTo: "Traycer",
      goes: null,
      mayPropose: true,
      offered: [false, false],
    },
    {
      goTo: "that repository, which Traycer can no longer write to",
      goes: { sourceId: "repo-writable" },
      mayPropose: false,
      offered: [false, false],
    },
  ])(
    "is in the menu only of the repository new skills go to, where they go to $goTo",
    async ({ goes, mayPropose, offered }) => {
      const shell = shellWith([
        { ...writableRepository(), mayPropose },
        { ...folderRepository(), sourceId: "repo-playbooks" },
      ]);
      shell.newSkillsIn = goes;
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const has = async (name: string) => {
        const menu = await openMore(user, name);
        const found = within(menu).queryByRole("menuitem", { name: ITEM });
        await user.keyboard("{Escape}");
        await waitFor(() => {
          expect(screen.queryByRole("menu")).toBeNull();
        });
        return found !== null;
      };

      expect([
        await has(HANDLE),
        await has("acme/playbooks/playbooks"),
      ]).toEqual(offered);
    },
  );

  it("saves the folder typed on Apply, and opens with it the next time", async () => {
    const shell = shellRaisingIn(null);
    await openSources(shell, "admin");
    const user = userEvent.setup();

    const dialog = await openFolder(user);
    // Beside the skills already there until another is typed.
    expect(field(dialog).value).toBe("skills");
    await typeFolder(user, dialog, "/team/skills/");
    await user.click(apply(dialog));

    await closed();
    expect(settingsSent(shell)).toEqual([sentFolder("team/skills")]);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: moreFor(HANDLE) }),
    );
    await waitFor(() => {
      expect(shell.calls.at(-1)?.route).not.toBe("settings");
    });
    expect(field(await openFolder(user)).value).toBe("team/skills");
  });

  it("takes the top of the followed folder for an empty field, and stands the followed folder before what is typed", async () => {
    const shell = shellWith([folderRepository()]);
    shell.newSkillsIn = { sourceId: "repo-writable", folder: "ops" };
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await pickMore(user, "acme/playbooks/playbooks", ITEM);
    const dialog = await screen.findByRole("dialog", { name: FOLDER });
    expect(within(dialog).getByText("acme/playbooks/playbooks/")).toBeTruthy();
    expect(field(dialog).value).toBe("ops");
    await typeFolder(user, dialog, "");
    await user.click(apply(dialog));

    await closed();
    expect(settingsSent(shell)).toEqual([sentFolder("")]);
  });

  it.each([
    {
      way: "Cancel",
      leave: (user: UserEvent, dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Cancel" })),
    },
    { way: "Escape", leave: (user: UserEvent) => user.keyboard("{Escape}") },
  ])(
    "leaves it on $way, which closes the window alone, and the keyboard is back on the menu button",
    async ({ leave }) => {
      const shell = shellRaisingIn(null);
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const dialog = await openFolder(user);
      await typeFolder(user, dialog, "elsewhere");

      await leave(user, dialog);

      await closed();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: moreFor(HANDLE) }),
      );
      expect(settingsSent(shell)).toEqual([]);
    },
  );

  it("leaves the keyboard on the open tab when its row goes while the window is open", async () => {
    const shell = shellRaisingIn(null);
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();
    await openFolder(user);
    // Somebody else stops following it.
    shell.repositories = [];
    shell.newSkillsIn = null;

    await act(() => harness.queryClient.invalidateQueries());

    await closed();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("tab", { name: "Sources" }),
      );
    });
    expect(settingsSent(shell)).toEqual([]);
  });

  it("sends nothing for a folder left as it was, also where another admin chose one meanwhile", async () => {
    const shell = shellRaisingIn("team/skills");
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await openFolder(user);
    shell.newSkillsIn = { sourceId: "repo-writable", folder: "ops" };
    await act(() => harness.queryClient.invalidateQueries());

    await user.click(apply(dialog));

    await closed();
    expect(settingsSent(shell)).toEqual([]);
  });

  it("is under way once Apply is pressed: the window stays, and a second press sends nothing", async () => {
    const shell = shellRaisingIn(null);
    const release = shell.hold("settings");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await openFolder(user);
    await typeFolder(user, dialog, "ops");

    await user.click(apply(dialog));

    await waitFor(() => {
      expect(isSpinning(apply(dialog))).toBe(true);
    });
    expect(apply(dialog).hasAttribute("disabled")).toBe(true);
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await user.keyboard("{Enter}");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: FOLDER })).toBeTruthy();
    expect(settingsSent(shell)).toHaveLength(1);
    release();

    await closed();
    expect(settingsSent(shell)).toEqual([sentFolder("ops")]);
  });

  it.each([
    {
      refused: "a folder GitHub acts on",
      repository: writableRepository(),
      name: HANDLE,
      typed: ".github/workflows",
      said: ".github/workflows",
      body: { code: "skill_new_skills_folder_refused" },
    },
    {
      refused: "a path no repository has",
      repository: writableRepository(),
      name: HANDLE,
      typed: "team//skills",
      said: "team//skills",
      body: { error: "Bad Request" },
    },
    {
      refused: "a folder inside the one followed",
      repository: folderRepository(),
      name: "acme/playbooks/playbooks",
      typed: "x",
      said: "playbooks/x",
      body: { code: "skill_new_skills_folder_refused" },
    },
  ])(
    "says under the field that $refused can't hold skills, puts the keyboard back there, and saves the next one",
    async ({ repository, name, typed, said, body }) => {
      const shell = shellWith([repository]);
      shell.newSkillsIn = { sourceId: "repo-writable" };
      await openSources(shell, "admin");
      const user = userEvent.setup();
      await pickMore(user, name, ITEM);
      const dialog = await screen.findByRole("dialog", { name: FOLDER });
      await typeFolder(user, dialog, typed);
      shell.failing.set("settings", {
        kind: "answered",
        status: 400,
        text: JSON.stringify(body),
      });

      await user.click(apply(dialog));

      const alert = await within(dialog).findByRole("alert");
      expect(alert.textContent).toContain(said);
      expect(noticeIsShown("Couldn't change how new skills start.")).toBe(
        false,
      );
      await waitFor(() => {
        expect(document.activeElement).toBe(field(dialog));
      });

      shell.failing.delete("settings");
      await typeFolder(user, dialog, "team/skills");
      expect(within(dialog).queryByRole("alert")).toBeNull();
      await user.click(apply(dialog));
      await closed();
    },
  );

  it("tells of a refused folder in a notice where its window has gone by then", async () => {
    const shell = shellRaisingIn(null);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await openFolder(user);
    await typeFolder(user, dialog, ".github");
    const release = shell.hold("settings");
    shell.failing.set("settings", {
      kind: "answered",
      status: 400,
      text: JSON.stringify({ code: "skill_new_skills_folder_refused" }),
    });
    await user.click(apply(dialog));

    // The bell's press takes the page elsewhere while the save is on its way.
    act(() =>
      openSkillsNeedsApproval({
        environmentId: ENVIRONMENT_ID,
        name: "Acme",
        personal: false,
      }),
    );
    await closed();
    release();

    const notice = await findNotice("Couldn't change how new skills start.");
    expect(within(notice).getByText(".github can't hold skills.")).toBeTruthy();
  });

  it("closes and says nothing where the folder arrived and only its answer was lost", async () => {
    const shell = shellRaisingIn(null);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await openFolder(user);
    await typeFolder(user, dialog, "ops");
    shell.losing.add("settings");

    await user.click(apply(dialog));

    await closed();
    act(() => {
      toast.info("after the change");
    });
    await findNotice("after the change");
    expect(noticeIsShown("Couldn't change how new skills start.")).toBe(false);
    expect(field(await openFolder(user)).value).toBe("ops");
  });

  it("says the change may have been made where Traycer gives no answer, and keeps the window", async () => {
    const shell = shellRaisingIn(null);
    shell.failing.set("settings", NO_ANSWER);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await openFolder(user);
    await typeFolder(user, dialog, "ops");

    await user.click(apply(dialog));

    const notice = await findNotice(NO_REACH);
    expect(within(notice).getByText(MAY_BE_MADE)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: FOLDER })).toBeTruthy();
    expect(field(dialog).value).toBe("ops");
  });
});

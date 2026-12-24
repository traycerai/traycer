import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { ScannedRepositorySkill } from "@/lib/skill-store/skill-store-answers";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { BRANCH_SCAN_SOURCE } from "./skill-repository-import-test-support";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  searchBoxText,
  unmountSkillsPage,
  whenQueryState,
  type RepositoryRow,
} from "./skill-store-test-support";
import {
  FOLLOWED_ALREADY,
  scanned,
  shellFinding,
  findAcmeSkills,
  choice,
  checked,
  addButton,
  addButtonReady,
} from "./follow-repository-test-support";

afterEach(() => {
  unmountSkillsPage();
});

describe("Follow or Import", () => {
  it.each([
    { repository: "one Traycer may propose in", mayPropose: true },
    { repository: "one it may not", mayPropose: false },
  ])(
    "offers both after finding the skills and starts on Follow only for $repository",
    async ({ mayPropose }) => {
      const shell = shellFinding([scanned("deploy", {})], mayPropose);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      expect(checked(choice(dialog, "Follow"))).toBe(mayPropose);
      expect(checked(choice(dialog, "Import"))).toBe(!mayPropose);
      expect(
        within(dialog).getByText(
          "Git stays the home. Skills update from the repository.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText("Traycer keeps its own copy."),
      ).toBeTruthy();
      expect(within(dialog).getByText("deploy")).toBeTruthy();
    },
  );

  it("follows every skill but those here already or with a reserved name, names none, and shows them marked in the list with the search cleared", async () => {
    const shell = shellFinding(
      [
        scanned("deploy", {}),
        scanned("review", {}),
        scanned("notes", { alreadyHere: true }),
        scanned("traycer-own", { reserved: true }),
      ],
      true,
    );
    shell.onRepositoryFollow = () => {
      shell.skills = [
        listedSkill({ skillId: "deploy" }),
        listedSkill({ skillId: "review" }),
        listedSkill({ skillId: "notes" }),
      ];
      shell.repositories = [
        { follow: {}, skills: [{ skillId: "deploy" }, { skillId: "review" }] },
      ];
      return answered({ added: 2, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "zzz",
    );
    await user.click(screen.getByRole("tab", { name: "Deleted" }));

    const dialog = await findAcmeSkills(user);

    const found = within(dialog).getByLabelText("Skills found");
    // No box, and only the number that comes.
    expect(within(found).queryByRole("checkbox")).toBeNull();
    expect(within(found).getByText("2")).toBeTruthy();
    for (const name of ["deploy", "review", "notes", "traycer-own"])
      expect(within(found).getByText(name)).toBeTruthy();
    expect(within(found).getByText("Already here")).toBeTruthy();
    expect(within(found).getByText("Reserved name")).toBeTruthy();

    const releaseFollow = shell.hold("repository/follow");
    const button = addButton(dialog, 2);
    await user.click(button);
    expect(within(button).getByTestId("pending-spinner")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    releaseFollow();

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    // Following takes the branch and folder, and no list of names.
    expect(shell.callsTo("repository/follow").map((call) => call.body)).toEqual(
      [
        {
          caller: { as: "person", environmentId: ENVIRONMENT_ID },
          source: {
            owner: "acme",
            repo: "skills",
            ref: "main",
            subpath: "",
          },
          appliesTo: { kind: "environment" },
          mode: "auto_update",
        },
      ],
    );
    expect(shell.callsTo("repository/import")).toEqual([]);
    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(searchBoxText()).toBe("");
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["deploy", "review"]),
    );
    expect(
      (await findListRow("deploy")).className.includes("skill-row-added"),
    ).toBe(true);
    expect(
      (await findListRow("notes")).className.includes("skill-row-added"),
    ).toBe(false);
  });

  it("stays on Follow until it closes, though the repository already reads as followed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    const held = { list: () => {}, repositories: () => {} };
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [] }];
      held.list = shell.hold("list");
      held.repositories = shell.hold("repository/list");
      return answered({ added: 0, sourceId: "source-1" });
    };
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const readBefore = shell.callsTo("repository/list").length;

    await user.click(addButton(dialog, 1));
    await waitFor(() => {
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(
        readBefore,
      );
    });
    const key = skillStoreQueryKeys.repositories(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    // The act ends once the dialog has drawn what the repositories now say: it
    // hears of the answer in a batch of its own, which runs before this one.
    await act(async () => {
      held.repositories();
      await whenQueryState(
        harness,
        key,
        () => harness.queryClient.getQueryState(key)?.fetchStatus === "idle",
      );
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });

    expect(checked(choice(dialog, "Follow"))).toBe(true);
    expect(
      within(within(dialog).getByLabelText("Skills found")).queryByRole(
        "checkbox",
      ),
    ).toBeNull();
    expect(within(dialog).queryByText(FOLLOWED_ALREADY)).toBeNull();

    held.list();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  it("follows more skills than one import takes", async () => {
    const shell = shellFinding(
      Array.from({ length: 65 }, (_, index) =>
        scanned(`skill-${String(index + 1)}`, {}),
      ),
      true,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(addButton(dialog, 65).hasAttribute("disabled")).toBe(false);
  });

  it("says every skill found is here already, how to follow it all the same, and offers nothing to add", async () => {
    const shell = shellFinding([scanned("notes", { alreadyHere: true })], true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(
      within(dialog).getByText(
        "All its skills are here already. Remove them first to follow it.",
      ),
    ).toBeTruthy();
    expect(addButton(dialog, 0).hasAttribute("disabled")).toBe(true);
    // Nothing can come, so the header of the found skills has no number.
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    expect(within(found).queryByText(/^\d/)).toBeNull();

    await user.click(choice(dialog, "Import"));
    expect(
      within(dialog).getByText("All its skills are here already."),
    ).toBeTruthy();
    expect(within(found).queryByText(/^\d/)).toBeNull();
  });

  it.each<{
    readonly when: string;
    readonly skills: readonly ScannedRepositorySkill[];
    readonly truncated: boolean;
    readonly repositories: RepositoryRow[];
    /** What shows that the dialog has drawn this case. */
    readonly shown: string | RegExp;
  }>([
    {
      when: "it is followed already",
      skills: [scanned("notes", { alreadyHere: true })],
      truncated: false,
      repositories: [{ follow: {}, skills: [] }],
      shown: FOLLOWED_ALREADY,
    },
    {
      when: "one skill can still come",
      skills: [scanned("notes", { alreadyHere: true }), scanned("deploy", {})],
      truncated: false,
      repositories: [],
      shown: "deploy",
    },
    {
      when: "the search was cut short",
      skills: [scanned("notes", { alreadyHere: true })],
      truncated: true,
      repositories: [],
      shown: /^Showing the first 500 folders\./,
    },
  ])(
    "does not say every skill is here already when $when",
    async ({ skills, truncated, repositories, shown }) => {
      const shell = new SkillStoreShell();
      shell.repositories = repositories;
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: BRANCH_SCAN_SOURCE,
          truncated,
          mayPropose: true,
          skills,
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      expect(await within(dialog).findByText(shown)).toBeTruthy();
      expect(
        within(dialog).queryByText(/All its skills are here already/),
      ).toBeNull();
    },
  );

  it("says the skills arrive in a minute when none came at once", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 0, sourceId: "source-1" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect(
      await findNotice("Following acme/skills. Its skills arrive in a minute."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  const FOLLOWED: RepositoryRow = { follow: {}, skills: [] };

  it.each<{
    readonly listed: string;
    readonly repository: RepositoryRow;
    readonly followed: boolean;
  }>([
    {
      listed: "this branch and folder followed",
      repository: { ...FOLLOWED, owner: "Acme", repo: "Skills" },
      followed: true,
    },
    {
      listed: "another branch followed",
      repository: { ...FOLLOWED, ref: "next" },
      followed: false,
    },
    {
      listed: "another folder followed",
      repository: { ...FOLLOWED, subpath: "tools" },
      followed: false,
    },
    {
      listed: "this branch only imported from",
      repository: { follow: null, skills: [] },
      followed: false,
    },
  ])(
    "with $listed, says it is followed already and leaves only Import: $followed",
    async ({ repository, followed }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.repositories = [repository];
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);
      await waitFor(() => {
        expect(shell.callsTo("repository/list")).not.toEqual([]);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      expect(checked(choice(dialog, followed ? "Import" : "Follow"))).toBe(
        true,
      );
      expect(within(dialog).queryByText(FOLLOWED_ALREADY) !== null).toBe(
        followed,
      );
      expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(followed);
      // Import works as for any repository.
      await user.click(choice(dialog, "Import"));
      expect(
        within(dialog).getByRole("checkbox", { name: "deploy" }),
      ).toBeTruthy();
      expect(addButton(dialog, 1).hasAttribute("disabled")).toBe(false);
    },
  );

  it.each([
    {
      why: "GitHub is limiting requests",
      refused: {
        status: 400,
        body: {
          code: "skill_repository_rate_limited",
          error: "GitHub is limiting requests. Try again later.",
        },
      },
      line: "Couldn't follow acme/skills. GitHub is limiting requests. Try again later.",
    },
    {
      why: "it has too many skills",
      refused: {
        status: 400,
        body: {
          code: "skill_repository_too_many_skills",
          error:
            "acme/skills has more than 500 skills. Follow a smaller folder.",
        },
      },
      line: "Couldn't follow acme/skills. acme/skills has more than 500 skills. Follow a smaller folder.",
    },
    {
      why: "it was followed meanwhile",
      refused: {
        status: 409,
        body: {
          code: "skill_source_followed",
          error: "That folder of the repository is already followed",
        },
      },
      line: /^Couldn't follow acme\/skills\. .*followed already\. Its new skills come by themselves\.$/,
    },
  ])(
    "stays open and says why following failed when $why",
    async ({ refused, line }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.onRepositoryFollow = () => refused;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);

      await user.click(addButton(dialog, 1));

      const reason = await within(dialog).findByText(line);
      expect(reason.getAttribute("role")).toBe("alert");
      expect(noticeIsShown("Couldn't follow acme/skills.")).toBe(false);
      expect(noticeIsShown("Following acme/skills.")).toBe(false);
      await addButtonReady(dialog, 1);
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
    },
  );

  it("stays open and says following failed when the store gives no cause", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => ({
      status: 500,
      body: { code: "internal_error" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't follow acme/skills.",
    );
    await addButtonReady(dialog, 1);
  });
});

describe("the box over the found skills", () => {
  it("keeps the keyboard while it ticks and clears them all", async () => {
    const shell = shellFinding(
      [scanned("deploy", {}), scanned("review", {})],
      false,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    const box = (name: "Select all" | "Clear selection") =>
      within(found).getByRole("checkbox", { name });
    await user.click(box("Clear selection"));
    box("Select all").focus();

    await user.keyboard(" ");

    expect(document.activeElement).toBe(box("Clear selection"));
    expect(addButton(dialog, 2)).toBeTruthy();

    await user.keyboard(" ");

    expect(document.activeElement).toBe(box("Select all"));
    expect(addButton(dialog, 0)).toBeTruthy();
  });
});

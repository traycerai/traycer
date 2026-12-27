import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { BRANCH_SCAN_SOURCE } from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  type RepositoryRow,
  type ShellAnswer,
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
  vi.useRealTimers();
  unmountSkillsPage();
});

describe("Follow or Import", () => {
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

  it.each<{
    readonly followedAlready: string;
    readonly subpath: string;
    readonly other: RepositoryRow;
    readonly follow: ShellAnswer;
    readonly said: string;
  }>([
    {
      // GitHub's own spelling of it, not the one that was typed.
      followedAlready: "another branch",
      subpath: "",
      other: { ...FOLLOWED, owner: "Acme", ref: "next" },
      follow: answered({ added: 0, sourceId: "source-2" }),
      said: "Following acme/skills · main. Its skills arrive in a minute.",
    },
    {
      followedAlready: "another folder",
      subpath: "docs",
      other: { ...FOLLOWED, subpath: "tools" },
      follow: { status: 500, body: { code: "internal_error" } },
      said: "Couldn't follow acme/skills/docs.",
    },
  ])(
    "tells it apart from $followedAlready of it that is followed already",
    async ({ subpath, other, follow, said }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: { ...BRANCH_SCAN_SOURCE, subpath },
          truncated: false,
          mayPropose: true,
          skills: [scanned("deploy", {})],
        });
      shell.repositories = [other];
      shell.onRepositoryFollow = () => follow;
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);
      await waitFor(() => {
        expect(shell.callsTo("repository/list")).not.toEqual([]);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      await user.click(addButton(dialog, 1));

      expect(await screen.findByText(said)).toBeTruthy();
    },
  );
});

describe("a refused follow beside what the form is on", () => {
  const RATE_LIMITED = {
    status: 400,
    body: {
      code: "skill_repository_rate_limited",
      error: "GitHub is limiting requests. Try again later.",
    },
  };

  it("goes with a choice of Import, and does not come back with Follow", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(addButton(dialog, 1));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /^Couldn't follow acme\/skills\. /,
    );
    await addButtonReady(dialog, 1);

    await user.click(choice(dialog, "Import"));
    expect(within(dialog).queryByRole("alert")).toBeNull();

    await user.click(choice(dialog, "Follow"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("goes when the follow, its answer lost, turns out to have worked", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [] }];
      throw new Error("The answer was lost on the way back.");
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect(await within(dialog).findByText(FOLLOWED_ALREADY)).toBeTruthy();
    expect(checked(choice(dialog, "Import"))).toBe(true);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
  });

  it("stays on a form turned to Import because the person is no longer an admin", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.reviewer = false;
      return { status: 403, body: { code: "skill_reviewer_only" } };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(checked(choice(dialog, "Import"))).toBe(true);
    });
    expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Couldn't follow acme/skills. Only an admin can do this.",
    );
  });

  // 6, for a follow.
  it("leaves the keyboard on the button that was pressed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    const release = shell.hold("repository/follow");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = addButton(dialog, 1);
    add.focus();
    await user.keyboard("{Enter}");
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    act(() => dialog.focus());

    release();

    await within(dialog).findByRole("alert");
    await addButtonReady(dialog, 1);
    expect(document.activeElement).toBe(add);
  });
});

// 7. Nothing tells the page when a followed repository's first check is done.
describe("skills that arrive after a follow", () => {
  /** Follows acme/skills on a fake clock, up to the dialog's closing. */
  async function followOnFakeClock(
    shell: SkillStoreShell,
  ): Promise<() => number> {
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = addButton(dialog, 1);
    vi.useFakeTimers();
    fireEvent.click(add);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
    return () => shell.callsTo("list").length;
  }

  async function pass(milliseconds: number): Promise<void> {
    await act(() => vi.advanceTimersByTimeAsync(milliseconds));
  }

  it("reads the list again after 10, 20, 40, 60 and 90 seconds when none came with it, and shows what has", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 0, sourceId: "source-1" });
    const reads = await followOnFakeClock(shell);
    let before = reads();
    shell.skills = [listedSkill({ skillId: "came-later" })];

    // 10, 20, 40, 60 and 90 seconds after the follow.
    for (const seconds of [10, 10, 20, 20, 30]) {
      await pass(seconds * 1000 - 1);
      expect(reads()).toBe(before);
      await pass(1);
      expect(reads()).toBe(before + 1);
      before += 1;
    }
    await pass(0);
    expect(screen.getByRole("button", { name: /^came-later/ })).toBeTruthy();

    await pass(120_000);
    expect(reads()).toBe(before);
  });

  it("does not look again when some came with it", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 1, sourceId: "source-1" });
    const reads = await followOnFakeClock(shell);
    const before = reads();

    await pass(120_000);

    expect(reads()).toBe(before);
  });
});

import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  findNotice,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  whenQueryState,
  type RepositoryRow,
  type ShellAnswer,
} from "./skill-store-test-support";
import {
  checked,
  choice,
  findAcmeSkills,
  followButton,
  importButton,
  scanned,
  shellFinding,
  followClosed,
} from "./follow-repository-test-support";
import { BRANCH_SCAN_SOURCE } from "./skill-repository-import-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

describe("a follow that fails", () => {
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
      why: "it was followed meanwhile",
      refused: { status: 409, body: { code: "skill_source_followed" } },
      line: /^Couldn't follow acme\/skills\. .*followed already/,
    },
    {
      why: "no cause is given",
      refused: { status: 500, body: { code: "internal_error" } },
      line: "Couldn't follow acme/skills.",
    },
  ])(
    "stays open and says why when $why, with the button back",
    async ({ refused, line }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.onRepositoryFollow = () => refused;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);

      await user.click(followButton(dialog));

      const reason = await within(dialog).findByRole("alert");
      expect(reason.textContent).toEqual(
        typeof line === "string" ? line : expect.stringMatching(line),
      );
      expect(noticeIsShown("Following acme/skills.")).toBe(false);
      await waitFor(() => {
        expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
      });
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
    },
  );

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
      other: { follow: {}, skills: [], owner: "Acme", ref: "next" },
      follow: answered({ added: 0, sourceId: "source-2" }),
      said: "Following acme/skills · main. Its skills arrive in a minute.",
    },
    {
      followedAlready: "another folder",
      subpath: "docs",
      other: { follow: {}, skills: [], subpath: "tools" },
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

      await user.click(followButton(dialog));

      expect(await screen.findByText(said)).toBeTruthy();
    },
  );

  const RATE_LIMITED = {
    status: 400,
    body: {
      code: "skill_repository_rate_limited",
      error: "GitHub is limiting requests. Try again later.",
    },
  };

  it("drops the reason with a choice of Import, and does not bring it back with Follow", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(followButton(dialog));
    await within(dialog).findByRole("alert");

    await user.click(choice(dialog, "Import"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.click(choice(dialog, "Follow"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("says it follows, and closes, when an answer that was lost had worked", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [{ skillId: "deploy" }] }];
      return answered({ added: 1, sourceId: "source-1" });
    };
    shell.losing.add("repository/follow");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(followButton(dialog));

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await followClosed();
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
  });

  it("turns to Import, saying why, for a person who is no longer an admin", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.reviewer = false;
      return { status: 403, body: { code: "skill_reviewer_only" } };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(followButton(dialog));

    await waitFor(() => {
      expect(checked(choice(dialog, "Import"))).toBe(true);
    });
    expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Couldn't follow acme/skills. Only an admin can do this.",
    );
    expect(importButton(dialog)).toBeTruthy();
  });

  it("leaves the keyboard on the button that was pressed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    const release = shell.hold("repository/follow");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = followButton(dialog);
    add.focus();
    await user.keyboard("{Enter}");
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    act(() => dialog.focus());

    release();

    await within(dialog).findByRole("alert");
    await waitFor(() => {
      expect(document.activeElement).toBe(add);
    });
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

    await user.click(followButton(dialog));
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

    // Not turned into the view of a repository followed already.
    expect(checked(choice(dialog, "Follow"))).toBe(true);
    expect(followButton(dialog)).toBeTruthy();

    held.list();
    await followClosed();
  });
});

// Nothing tells the page when a followed repository's first check is done.
describe("skills that arrive after a follow", () => {
  /** Follows acme/skills on a fake clock, up to the dialog's closing. */
  async function followOnFakeClock(
    shell: SkillStoreShell,
  ): Promise<() => number> {
    mountSkillsPage(shell, "team", "admin");
    const user: UserEvent = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = followButton(dialog);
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

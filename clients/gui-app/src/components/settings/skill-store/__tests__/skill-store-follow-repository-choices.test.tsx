import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
} from "./skill-repository-import-test-support";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  botRow,
  chooseMode,
  dropFiles,
  environmentRow,
  findNotice,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  PICKER_NAME,
  whoChoice,
} from "./skill-store-test-support";
import {
  COULD_NOT_SET_NEW_SKILLS,
  TICK,
  scanned,
  shellFinding,
  findAcmeSkills,
  choice,
  checked,
  addButton,
  addButtonReady,
  optionsOfSetting,
  settingOf,
} from "./follow-repository-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

describe("the one setting and who gets the skills", () => {
  it("offers Auto-update, agents propose and Frozen with Follow, and goes back to each choice's start on a switch", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.newSkillsMode = "supervised";
    shell.onRepositoryImport = () =>
      answered({ outcome: "imported", skills: [], skipped: [] });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(settingOf(dialog)).toBe("Auto-update");
    expect(await optionsOfSetting(user, dialog)).toEqual([
      expect.stringMatching(/^Auto-update(?!, agents)/),
      expect.stringMatching(/^Auto-update, agents open PRs/),
      expect.stringMatching(/^Frozen/),
    ]);
    await chooseMode(user, dialog, "Skill setting", "Frozen");

    await user.click(choice(dialog, "Import"));
    expect(settingOf(dialog)).toBe("Auto-update");
    await chooseMode(user, dialog, "Skill setting", "Supervised");

    await user.click(choice(dialog, "Follow"));
    expect(settingOf(dialog)).toBe("Auto-update");

    await user.click(choice(dialog, "Import"));
    await chooseMode(user, dialog, "Skill setting", "Supervised");
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(
        shell.callsTo("repository/import").map((call) => call.body),
      ).toMatchObject([{ mode: "supervised" }]);
    });
  });

  it("starts Follow on agents proposing where new skills say so for a followed one, and sends that", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.followedSkillsPropose = true;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(settingOf(dialog)).toBe("Auto-update, agents open PRs");
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(
        shell.callsTo("repository/follow").map((call) => call.body),
      ).toMatchObject([{ mode: "auto_update", agentsPropose: true }]);
    });
  });

  it("offers no proposing and no pull request tick where Traycer may not propose", async () => {
    const shell = shellFinding([scanned("deploy", {})], false);
    shell.followedSkillsPropose = true;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(choice(dialog, "Follow"));

    expect(settingOf(dialog)).toBe("Auto-update");
    expect(await optionsOfSetting(user, dialog)).toEqual([
      expect.stringMatching(/^Auto-update(?!, agents)/),
      expect.stringMatching(/^Frozen/),
    ]);
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
  });

  it("sends who gets them as chosen, to Follow and to Import", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    shell.onRepositoryFollow = () => ({ status: 500, body: {} });
    shell.onRepositoryImport = () => ({ status: 500, body: {} });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(
      within(dialog).getByRole("button", {
        name: `${PICKER_NAME} All of Acme`,
      }),
    );
    const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
    await user.click(whoChoice(panel, "only"));
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    expect(
      await within(dialog).findByRole("button", {
        name: `${PICKER_NAME} Only Release bot`,
      }),
    ).toBeTruthy();

    await user.click(addButton(dialog, 1));
    await within(dialog).findByText("Couldn't follow acme/skills.");
    await addButtonReady(dialog, 1);
    await user.click(choice(dialog, "Import"));
    await user.click(addButton(dialog, 1));
    await within(dialog).findByText("Couldn't import these skills.");

    const chosen = {
      appliesTo: {
        kind: "only",
        places: [
          { kind: "bot", taskId: "task-release", chatId: "chat-release" },
        ],
      },
    };
    expect(
      shell.callsTo("repository/follow").map((call) => call.body),
    ).toMatchObject([chosen]);
    expect(
      shell.callsTo("repository/import").map((call) => call.body),
    ).toMatchObject([chosen]);
  });

  it("shows a member Follow off, saying only an admin can, with Import chosen and no tick", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
    expect(checked(choice(dialog, "Import"))).toBe(true);
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
    expect(
      within(dialog).getByRole("checkbox", { name: "deploy" }),
    ).toBeTruthy();
    await user.hover(within(dialog).getByText("Follow"));
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Only an admin can follow a repository.",
    );
  });
});

describe("New skills become pull requests here", () => {
  it("is off at first and only with Follow, and left off changes nothing about new skills", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(checked(within(dialog).getByRole("checkbox", { name: TICK }))).toBe(
      false,
    );
    await user.click(choice(dialog, "Import"));
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
    await user.click(choice(dialog, "Follow"));
    await user.click(addButton(dialog, 1));

    await findNotice("Following acme/skills. Its skills arrive in a minute.");
    expect(shell.callsTo("new-skills")).toEqual([]);
  });

  it("ticked, has new skills raised in the repository followed, so that the next upload is a pull request", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.newSkillsMode = "supervised";
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, mayPropose: true, skills: [] }];
      return answered({ added: 0, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    // Only where they are made: the mode new skills start on is not sent.
    expect(shell.callsTo("new-skills").map((call) => call.body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        createdIn: { sourceId: "source-1", folder: null },
      },
    ]);
    expect(shell.newSkillsMode).toBe("supervised");
    expect(noticeIsShown(COULD_NOT_SET_NEW_SKILLS)).toBe(false);

    const next = await openAddSkillDialog(user);
    dropFiles(next, [
      new File(
        ["---\nname: by-hand\ndescription: Mine.\n---\nSteps.\n"],
        "SKILL.md",
      ),
    ]);
    expect(
      await within(next).findByText("Becomes a pull request in acme/skills."),
    ).toBeTruthy();
    expect(within(next).queryByRole("button", { name: "Add" })).toBeNull();
  });

  it.each<{
    readonly said: string;
    readonly scan: { readonly isPublic?: boolean | null };
    readonly described: string | null;
  }>([
    {
      said: "is public",
      scan: { isPublic: true },
      described: "This repository is public.",
    },
    {
      said: "is not known to be either",
      scan: { isPublic: null },
      described: null,
    },
    {
      said: "comes from a server that does not say",
      scan: {},
      described: null,
    },
  ])(
    "describes the tick by what it means for a repository that $said",
    async ({ scan, described }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: BRANCH_SCAN_SOURCE,
          truncated: false,
          mayPropose: true,
          ...scan,
          skills: [scanned("deploy", {})],
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      const tick = within(dialog).getByRole("checkbox", { name: TICK });
      const description = document.getElementById(
        tick.getAttribute("aria-describedby") ?? "",
      );
      expect(description?.textContent ?? null).toBe(described);
      expect(
        within(dialog).queryByText("This repository is public.") !== null,
      ).toBe(described !== null);
    },
  );

  it("tells another account nothing of a follow whose new skills setting failed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 1, sourceId: "source-1" });
    shell.failing.set("new-skills", {
      kind: "answered",
      status: 500,
      text: null,
    });
    const release = shell.hold("new-skills");
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));
    await waitFor(() => {
      expect(shell.callsTo("new-skills")).toHaveLength(1);
    });
    const [follow] = harness.queryClient
      .getMutationCache()
      .findAll({ status: "pending" });

    await act(async () => {
      await harness.auth.signOut();
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-other",
          userName: "Other",
          email: "other@example.test",
        },
        contextMetadata: { userId: "user-other", username: "other" },
      });
    });
    release();
    await waitFor(() => {
      expect(follow.state.status).not.toBe("pending");
    });
    // Raised after the follow ended, so whatever it raised is drawn by now.
    act(() => {
      toast.info("after the follow");
    });
    await findNotice("after the follow");

    expect(noticeIsShown("Following acme/skills.")).toBe(false);
    expect(noticeIsShown(COULD_NOT_SET_NEW_SKILLS)).toBe(false);
  });

  it("closes as after following and says to set it in Sources when setting it fails", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.failing.set("new-skills", {
      kind: "answered",
      status: 500,
      text: null,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));

    expect(await findNotice(COULD_NOT_SET_NEW_SKILLS)).toBeTruthy();
    expect(
      noticeIsShown("Following acme/skills. Its skills arrive in a minute."),
    ).toBe(true);
    expect(noticeIsShown("Couldn't follow acme/skills.")).toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });
});

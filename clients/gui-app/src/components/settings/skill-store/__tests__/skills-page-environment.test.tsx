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
import {
  openSkill,
  openSkillActivity,
} from "@/components/settings/skill-store/open-skills-page";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SkillStoreShell,
  byBot,
  chooseSkillMode,
  findListRow,
  listedSkill,
  mountSkillsPageInApp,
  openSourcesTab,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  window.localStorage.clear();
});

/** Personal and Acme each have a skill of their own, so the page shows which environment it reads. */
function shellOfTwoEnvironments(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    listedSkill({ skillId: "own-notes" }),
  ]);
  shell.skillsIn.set(ENVIRONMENT_ID, [listedSkill({ skillId: "acme-notes" })]);
  return shell;
}

async function editAcmeNotes(shell: SkillStoreShell) {
  shell.addVersion("acme-notes-v1", { "SKILL.md": "first line\n" }, {});
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: ENVIRONMENT_ID },
  });
  mountSkillsPageInApp(shell, "admin");
  const user = userEvent.setup();
  await user.click(await findListRow("acme-notes"));
  const dialog = await screen.findByRole("dialog", { name: "acme-notes" });
  await user.click(within(dialog).getByRole("button", { name: "Edit" }));
  const editor = within(dialog).getByRole("textbox", {
    name: "Text of SKILL.md",
  });
  await user.type(editor, "unsaved line");
  expect(editor).toHaveProperty("value", "first line\nunsaved line");
  return user;
}

/** A computer of the person's, which is in no environment. */
const COMPUTER = {
  kind: "local",
  hostId: "host-old",
  hostName: "Old laptop",
} as const;

/** Gives the environment one skill, "notes", with a change by a bot waiting on it. */
function holdNotesForReview(
  shell: SkillStoreShell,
  environmentId: string,
): void {
  shell.skillsIn.set(environmentId, [
    listedSkill({
      skillId: "notes",
      shared: "v1",
      inUse: {
        version: "v1",
        name: "notes",
        description: null,
        places: [{ kind: "environment" }],
        changedAt: 1_000,
      },
      waiting: [
        waitingChange({
          version: "w1",
          name: "notes",
          at: 1_000,
          by: byBot("Scribe"),
        }),
      ],
    }),
  ]);
  shell.addVersion("v1", { "SKILL.md": "old line\n" }, {});
  shell.addVersion("w1", { "SKILL.md": "new line\n" }, { name: "notes" });
}

describe("where the Skills page opens", () => {
  it("opens on Personal the first time", async () => {
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
  });
});

describe("the page and the sidebar's active Environment", () => {
  it("moves the page to the environment the sidebar's active pick is changed to", async () => {
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("own-notes");

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(screen.queryByText("own-notes")).toBeNull();
  });

  it.each([
    {
      environment: ACME_PLACE,
      cancelSkill: "acme-notes",
      destination: "acme-guide",
    },
    {
      environment: PERSONAL_PLACE,
      cancelSkill: "own-notes",
      destination: "own-notes",
    },
  ])(
    "asks before replacing unsaved skill text with $destination",
    async ({ environment, cancelSkill, destination }) => {
      const shell = shellOfTwoEnvironments();
      shell.skillsIn.set(ENVIRONMENT_ID, [
        listedSkill({ skillId: "acme-notes" }),
        listedSkill({ skillId: "acme-guide" }),
      ]);
      shell.addVersion("acme-guide-v1", { "SKILL.md": "guide\n" }, {});
      shell.addVersion("own-notes-v1", { "SKILL.md": "personal\n" }, {});
      const user = await editAcmeNotes(shell);
      act(() => openSkill(environment, cancelSkill, { kind: "skill" }));
      const discard = () =>
        screen.findByRole("dialog", { name: "Discard unsaved changes?" });
      await user.click(
        within(await discard()).getByRole("button", { name: "Cancel" }),
      );
      const kept = screen.getByRole("dialog", { name: "acme-notes" });
      expect(
        within(kept).getByRole("textbox", { name: "Text of SKILL.md" }),
      ).toHaveProperty("value", "first line\nunsaved line");
      act(() => openSkill(environment, destination, { kind: "skill" }));
      await user.click(
        within(await discard()).getByRole("button", {
          name: "Discard changes",
        }),
      );
      await screen.findByRole("dialog", { name: destination });
    },
  );

  it("ends an unanswered discard question with the Skills visit", async () => {
    const shell = shellOfTwoEnvironments();
    const user = await editAcmeNotes(shell);
    act(() => openSkillActivity(ACME_PLACE));
    const question = await screen.findByRole("dialog", {
      name: "Discard unsaved changes?",
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("textbox", { name: "Text of SKILL.md" }),
    ).toHaveProperty("value", "first line\nunsaved line");
    act(() => openSkill(ACME_PLACE, "acme-notes", { kind: "skill" }));
    await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    unmountSkillsPage();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shell, "admin");
    await findListRow("acme-notes");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("follows the new account's default Personal environment on account switch without cross-environment sidebar mutation", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");

    act(() => {
      useAuthStore.setState({
        profile: {
          userId: "user-other",
          userName: "Other",
          email: "other@example.test",
        },
        contextMetadata: { userId: "user-other", username: "other" },
      });
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });

    expect(await findListRow("own-notes")).toBeTruthy();
  });

  it("shows New skills only once the sidebar team is resolved", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-unnamed" },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-unnamed",
    });
    expect(screen.getByRole("button", { name: "Add skill" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Sources" })).toBeNull();

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    // The page is Acme's now, and with it its Sources.
    expect(await findListRow("acme-notes")).toBeTruthy();
    await openSourcesTab();
    expect(
      screen.getByRole("combobox", {
        name: "How new skills from agents start",
      }),
    ).toBeTruthy();
  });
});

describe("the page with a computer picked in the sidebar", () => {
  it("is Personal's page, and leaves the computer picked", async () => {
    useSettingsEnvironmentPickStore.setState({ pick: COMPUTER });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
    expect(screen.getByRole("table", { name: "Skills" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Needs approval/ })).toBeTruthy();
    // Off until the list that says who may add here has been read.
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Add skill" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(COMPUTER);
  });

  it("says under the title whose agents pick the skills up", async () => {
    useSettingsEnvironmentPickStore.setState({ pick: COMPUTER });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    expect(
      await screen.findByText(
        "Instructions that your agents pick up when a task calls for them.",
      ),
    ).toBeTruthy();

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(
      await screen.findByText(
        "Instructions that agents in Acme pick up when a task calls for them.",
      ),
    ).toBeTruthy();
  });

  it("changes from a team's skills to Personal's when the pick moves from the team to the computer", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(COMPUTER);
    });

    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(COMPUTER);
  });

  it("writes a change made there to Personal", async () => {
    const shell = shellOfTwoEnvironments();
    useSettingsEnvironmentPickStore.setState({ pick: COMPUTER });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("own-notes"));
    chooseSkillMode(await screen.findByRole("dialog"), "frozen");

    await waitFor(() => {
      expect(shell.callsTo("write").map((call) => call.body)).toMatchObject([
        {
          caller: { environmentId: PERSONAL_ENVIRONMENT_ID },
          operation: { kind: "set_mode", skillId: "own-notes" },
        },
      ]);
    });
  });

  it("says Personal's skills couldn't be read, and shows them after Retry", async () => {
    const shell = shellOfTwoEnvironments();
    shell.directoryUnreadable = true;
    useSettingsEnvironmentPickStore.setState({ pick: COMPUTER });
    mountSkillsPageInApp(shell, "admin");
    expect(
      await screen.findByText("Couldn't read Personal's skills."),
    ).toBeTruthy();

    shell.directoryUnreadable = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await findListRow("own-notes")).toBeTruthy();
  });
});

describe("a Review from the bell", () => {
  it("opens the Skills page on the review's environment, with the review of that change open", async () => {
    const shell = shellOfTwoEnvironments();
    holdNotesForReview(shell, ENVIRONMENT_ID);
    mountSkillsPageInApp(shell, "admin");
    await findListRow("own-notes");

    act(() => {
      openSkill(ACME_PLACE, "notes", { kind: "review", version: "w1" });
    });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(
      screen.getByRole("tab", {
        name: /^Needs approval/,
        selected: true,
        hidden: true,
      }),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });

  it("moves the sidebar from a computer to Personal for a Personal change", async () => {
    const shell = shellOfTwoEnvironments();
    holdNotesForReview(shell, PERSONAL_ENVIRONMENT_ID);
    useSettingsEnvironmentPickStore.setState({ pick: COMPUTER });
    mountSkillsPageInApp(shell, "admin");
    await findListRow("notes");

    act(() => {
      openSkill(PERSONAL_PLACE, "notes", { kind: "review", version: "w1" });
    });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });
});

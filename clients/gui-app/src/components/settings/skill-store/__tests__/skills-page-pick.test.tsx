import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetTeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openSkill } from "@/components/settings/skill-store/open-skills-page";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SkillStoreShell,
  byBot,
  findListRow,
  listedSkill,
  mountSkillsPageInApp,
  pickInPicker,
  placesInTwoEnvironments,
  taskRow,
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
});

/** Personal and Acme each have a skill of their own, so the page shows which environment it reads. */
function shellOfTwoEnvironments(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.places = placesInTwoEnvironments();
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    listedSkill({ skillId: "own-notes" }),
  ]);
  shell.skillsIn.set(ENVIRONMENT_ID, [listedSkill({ skillId: "acme-notes" })]);
  return shell;
}

describe("where the Skills page opens", () => {
  it("opens on Personal the first time", async () => {
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    expect(await findListRow("own-notes")).toBeTruthy();
    expect(screen.queryByText("acme-notes")).toBeNull();
  });

  it("reopens on the bot chosen last within the active environment when Settings is reopened on that environment", async () => {
    const user = userEvent.setup();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");
    await pickInPicker(user, "Acme", "Scribe");
    await screen.findByRole("button", { name: /^Scribe/ });
    cleanup();
    resetTeamPageHarness();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    const bot = await screen.findByRole("button", { name: /^Scribe/ });
    expect(bot.textContent).toContain("Acme");
    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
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
    expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
    expect(useSkillsPickStore.getState().pick).toEqual(
      environmentPick(ACME_PLACE),
    );
  });

  it("renders local provider skills instead of Personal's cloud Skill Store on a Local pick, without changing the sidebar pick", async () => {
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await findListRow("acme-notes");
    const computer = {
      kind: "local",
      hostId: "host-old",
      hostName: "Old laptop",
    } as const;

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(computer);
    });

    expect(screen.queryByText("own-notes")).toBeNull();
    expect(screen.queryByText("acme-notes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Personal" })).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(computer);
  });

  it("keeps the sidebar on the Local computer when Skills opens while on a Local pick", () => {
    const computer = {
      kind: "local",
      hostId: "host-old",
      hostName: "Old laptop",
    } as const;
    useSettingsEnvironmentPickStore.setState({ pick: computer });

    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");

    expect(screen.queryByText("own-notes")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(computer);
  });

  it("resets a task sub-scope back to the new environment itself when the sidebar environment changes", async () => {
    useSkillsPickStore.setState({
      pick: taskRow("task-journal", "Journal", PERSONAL_PLACE),
    });
    mountSkillsPageInApp(shellOfTwoEnvironments(), "admin");
    await screen.findByRole("button", { name: /^Journal/ });

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
    expect(useSkillsPickStore.getState().pick).toEqual(
      environmentPick(ACME_PLACE),
    );
  });

  it("follows the new account's default Personal environment on account switch without cross-environment sidebar mutation", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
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
      useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
      useSettingsEnvironmentPickStore.setState({ pick: null });
    });

    expect(
      await screen.findByRole("button", { name: "Personal" }),
    ).toBeTruthy();
    expect(await findListRow("own-notes")).toBeTruthy();
  });
});

describe("a Review from the bell", () => {
  it("opens the Skills page on the review's environment, with the review of that change open", async () => {
    const shell = shellOfTwoEnvironments();
    shell.skillsIn.set(ENVIRONMENT_ID, [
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
    mountSkillsPageInApp(shell, "admin");
    await findListRow("own-notes");

    act(() => {
      openSkill(ACME_PLACE, "notes", { kind: "review", version: "w1" });
    });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Acme", hidden: true }),
    ).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ENVIRONMENT_ID,
    });
  });
});

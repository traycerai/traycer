import "../../../../../__tests__/test-browser-apis";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import {
  mountTeamPage,
  poolSource,
  requireTeamHostBinding,
  requireTeamHostClient,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  negotiateMethods,
  teamEnvironments,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { skillLine, textEdit } from "./history-test-support";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byPerson,
  deletedSkill,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageInApp,
  searchBoxText,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

// The window's host client is the one a retired read would go through, so a
// call that reaches it is recorded by the harness's messenger.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  unmountSkillsPage();
  resetNegotiatedManifests();
});

const TABS = ["Shared", "Needs approval", "History", "Sources", "Installed"];

/** Each tab with its number, in the order drawn. */
function tabTexts(): (string | null)[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent);
}

function tabIsSelected(name: RegExp): boolean {
  return (
    screen.getByRole("tab", { name }).getAttribute("aria-selected") === "true"
  );
}

async function search(user: UserEvent, words: string): Promise<void> {
  await user.type(
    await screen.findByRole("searchbox", { name: "Search skills" }),
    words,
  );
}

describe("the Skills page as Settings mounts it", () => {
  it("shows its five tabs and asks no host for the retired skills methods", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    const source = poolSource("admin");
    // Released computers still advertise the old list: a read of it is
    // callable here, so its absence below is the page's doing, not the gate's.
    negotiateMethods({
      "environment.configuration.skills.list": { major: 1, minor: 1 },
    });
    const harness = mountTeamPage(source, {
      "environment.list": () => teamEnvironments,
    });
    vi.spyOn(harness.auth, "skillsRequest").mockImplementation(shell.request);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: SIGNED_IN_USER,
        userName: "Me",
        email: "me@example.test",
      },
      contextMetadata: { userId: SIGNED_IN_USER, username: "me" },
    });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ACME_PLACE.environmentId },
    });
    const { Wrapper } = harness;

    render(
      <Wrapper>
        <SkillsSettingsPage />
      </Wrapper>,
    );
    await findListRow("notes");

    expect(tabTexts()).toEqual(TABS);
    expect(
      harness.messenger.calls.filter((call) =>
        call.method.startsWith("environment.configuration.skills."),
      ),
    ).toEqual([]);
  });
});

describe("the page's frame", () => {
  it("has its title, its line and Add skill over the tabs, with no picker and no control for new skills above them", async () => {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { name: "Skills" })).toBeTruthy();
    expect(
      await screen.findByText(
        "Instructions that agents in Acme pick up when a task calls for them.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add skill" })).toBeTruthy();
    // On a tab that holds neither, neither is left on screen above it.
    await user.click(screen.getByRole("tab", { name: "Needs approval" }));
    expect(await screen.findByText("Nothing to approve.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Acme" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it.each([
    { who: "an admin", role: "admin", reviewer: true },
    { who: "a member", role: "editor", reviewer: false },
  ] as const)(
    "numbers Needs approval alone for $who, by the skills that wait",
    async ({ role, reviewer }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = reviewer;
      shell.skills = [
        listedSkill({
          skillId: "notes",
          reviewer,
          waiting: [
            waitingChange({ version: "notes-w1", name: "notes" }),
            waitingChange({ version: "notes-w2", name: "notes" }),
          ],
        }),
        listedSkill({
          skillId: "deploy",
          reviewer,
          waiting: [waitingChange({ version: "deploy-w1", name: "deploy" })],
        }),
        listedSkill({ skillId: "quiet", reviewer }),
      ];
      shell.deleted = [deletedSkill({ skillId: "gone" })];
      mountSkillsPage(shell, "team", role);

      await findListRow("quiet");

      expect(
        screen.getByRole("tab", { name: "Needs approval, 2 waiting" }),
      ).toBeTruthy();
      expect(tabTexts()).toEqual([
        "Shared",
        "Needs approval2, 2 waiting",
        "History",
        "Sources",
        "Installed",
      ]);
    },
  );

  it.each(TABS)(
    "goes from the tab %s with Tab to the first control under it, not to the panel around it",
    async (name) => {
      const shell = new SkillStoreShell();
      shell.skills = [
        listedSkill({
          skillId: "notes",
          waiting: [waitingChange({ version: "notes-w", name: "notes" })],
        }),
      ];
      shell.traycerSkills = [traycerSkill({ name: "traycer-review" })];
      shell.log = [
        {
          id: "edit",
          at: minutesAgo(5),
          by: byPerson("Dana"),
          lines: [skillLine("notes", textEdit("notes-v0", "notes-v1"))],
        },
      ];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await findListRow("notes");
      const tab = screen.getByRole("tab", { name: new RegExp(`^${name}`) });
      await user.click(tab);
      const panel = await screen.findByRole("tabpanel");
      const first = await waitFor(() => {
        const control = panel.querySelector("button, input");
        if (control === null) throw new Error("nothing is drawn yet");
        return control;
      });
      expect(document.activeElement).toBe(tab);

      await user.tab();

      expect(document.activeElement).toBe(first);
    },
  );

  it("keeps the search over a visit to another tab, and starts another environment on Shared with nothing searched", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      listedSkill({ skillId: "acme-deploy" }),
      listedSkill({ skillId: "acme-notes" }),
    ]);
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      listedSkill({ skillId: "own-notes" }),
    ]);
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });
    mountSkillsPageInApp(shell, "admin");
    const user = userEvent.setup();
    await findListRow("acme-notes");
    await search(user, "deploy");

    await user.click(screen.getByRole("tab", { name: "Sources" }));
    await user.click(screen.getByRole("tab", { name: "Shared" }));

    expect(searchBoxText()).toBe("deploy");
    expect(await findListRow("acme-deploy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^acme-notes/ })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Needs approval" }));
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });

    expect(await findListRow("own-notes")).toBeTruthy();
    expect(tabIsSelected(/^Shared$/)).toBe(true);
    expect(searchBoxText()).toBe("");

    await search(user, "own");
    await user.click(screen.getByRole("tab", { name: "History" }));
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });

    expect(await findListRow("acme-notes")).toBeTruthy();
    expect(tabIsSelected(/^Shared$/)).toBe(true);
    expect(searchBoxText()).toBe("");
  });
});

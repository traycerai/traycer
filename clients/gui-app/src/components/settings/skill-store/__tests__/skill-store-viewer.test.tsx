import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { requireTeamHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { AuthService } from "@/lib/auth/auth-service";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  openMoreMenu,
  openSettingsTab,
  rowUnderDeleted,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import { importedRepository } from "./skill-repository-world";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});
// Gives the window a computer, which a case can then register as a team's.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  vi.restoreAllMocks();
});

const VIEWER_LOCK = "Only admins and editors change this.";

/** A skill made here, in use at `v2` after `v1`, with `fields` overriding what a case is about. */
function notes(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    reviewer: false,
    shared: "v2",
    inUse: {
      version: "v2",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

/** The store as it answers someone who decides nothing, holding `skill` and its History. */
function shellOf(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.reviewer = false;
  shell.skills = [skill];
  shell.addVersion("v1", { "SKILL.md": "first\n" }, { name: "notes" });
  shell.addVersion("v2", { "SKILL.md": "second\n" }, { name: "notes" });
  shell.histories.set("notes", [
    historyVersion({ version: "v1", reason: "First draft" }),
    historyVersion({ version: "v2", reason: "Second draft" }),
  ]);
  return shell;
}

/** Acme as `environment.list` answers someone who holds `role` in it. */
function environmentsWithSeat(role: "editor" | "viewer") {
  return {
    environments: teamEnvironments.environments.map((environment) => ({
      ...environment,
      effectiveRole: role,
    })),
  };
}

async function rereadEnvironments(queryClient: QueryClient): Promise<void> {
  await act(async () => {
    await invalidateEnvironmentReads(queryClient, ["environment.list"]);
  });
}

async function openSkill(user: UserEvent, name: string): Promise<HTMLElement> {
  await user.click(await findListRow(name));
  return screen.findByRole("dialog", { name });
}

function addSkillButton(): HTMLElement {
  return screen.getByRole("button", { name: "Add skill" });
}

/** Add skill comes on once the list of environments, which holds the seat, has answered. */
async function addSkillComesOn(): Promise<void> {
  await waitFor(() => {
    expect(isOpen(addSkillButton())).toBe(true);
  });
}

function appliesToOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: /^Applies to/ });
}

async function restoreThisVersionOf(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await user.click(
    await within(dialog).findByRole("button", { name: /First draft/ }),
  );
  // Restore is drawn with the comparison, once that version has been read.
  await within(dialog).findByText("This version");
  return within(dialog).getByRole("button", { name: "Restore this version" });
}

function isOff(control: HTMLElement): boolean {
  return control.getAttribute("aria-disabled") === "true";
}

function isOpen(control: HTMLElement): boolean {
  return !isOff(control) && !control.hasAttribute("disabled");
}

/** Opens the ⋯ menu on its Remove, which is off and says why, and presses it. */
async function expectRemoveLocked(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  const menu = await openMoreMenu(user, dialog);
  expect(isOff(within(menu).getByRole("menuitem", { name: "Remove" }))).toBe(
    true,
  );
  await user.keyboard("{ArrowDown}");
  expect((await screen.findByRole("tooltip")).textContent).toBe(VIEWER_LOCK);
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog", { name: /^Remove .+\?$/ })).toBeNull();
}

async function expectLocked(
  user: UserEvent,
  control: HTMLElement,
): Promise<void> {
  expect(isOff(control)).toBe(true);
  expect(await tooltipOf(control)).toBe(VIEWER_LOCK);
  await user.click(control);
}

describe("the Skills page for a viewer of the team", () => {
  it("has Add skill off, saying why, and it opens nothing", async () => {
    mountSkillsPage(shellOf(notes({})), "team", "viewer");
    const user = userEvent.setup();
    await findListRow("notes");

    await expectLocked(user, addSkillButton());

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    { state: "as it stands", fields: {} },
    {
      state: "with a change waiting",
      fields: {
        waiting: [waitingChange({ version: "w1", name: "notes" })],
      },
    },
    { state: "that is Frozen", fields: { mode: "frozen" as const } },
  ])(
    "has Applies to, Restore this version and Remove off on a skill $state, each saying the viewer's reason",
    async ({ fields }) => {
      const shell = shellOf(notes(fields));
      mountSkillsPage(shell, "team", "viewer");
      const user = userEvent.setup();
      const dialog = await openSkill(user, "notes");

      await expectLocked(user, appliesToOf(dialog));
      expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
      await expectLocked(user, await restoreThisVersionOf(user, dialog));
      await expectRemoveLocked(user, dialog);

      expect(shell.writes()).toEqual([]);
    },
  );

  it("leaves Applies to on a followed skill an admin's", async () => {
    mountSkillsPage(
      shellOf(
        notes({
          mode: "auto_update",
          source: {
            label: "acme/skills",
            home: "git",
            refKind: "branch",
            ref: "main",
            commitSha: "4f2a9c1000000000000000000000000000000000",
            subpath: "",
            settled: "v2",
          },
        }),
      ),
      "team",
      "viewer",
    );
    const user = userEvent.setup();
    const dialog = await openSkill(user, "notes");

    expect(await tooltipOf(appliesToOf(dialog))).toBe(
      "Only admins change this.",
    );
  });

  it("has Remove off on one of Traycer's skills", async () => {
    const shell = shellOf(notes({}));
    shell.traycerSkills = [traycerSkill({ name: "traycer-notes" })];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-notes");

    await expectRemoveLocked(user, dialog);

    expect(shell.callsTo("traycer-skill")).toEqual([]);
  });

  it("draws Restore off on every removed skill, Traycer's too, and keeps the dot where a restore already waits", async () => {
    // The store offers a viewer no restore, so the off button comes from the seat.
    const shell = shellOf(
      notes({
        skillId: "restoring",
        mode: "supervised",
        // Listed with nothing in use, its removal shared: it is under Deleted.
        shared: "restoring-gone",
        inUse: null,
        waiting: [waitingChange({ version: "w1", reason: "Restored" })],
      }),
    );
    shell.deleted = [
      deletedSkill({ skillId: "removed", restore: null }),
      deletedSkill({ skillId: "restoring", restore: null }),
    ];
    shell.traycerSkills = [
      traycerSkill({ name: "traycer-notes", off: { by: "Dana", at: 1 } }),
    ];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await screen.findByText("removed");

    for (const name of ["removed", "traycer-notes"]) {
      await expectLocked(
        user,
        within(rowUnderDeleted(name)).getByRole("button", { name: "Restore" }),
      );
    }

    const waiting = rowUnderDeleted("restoring");
    expect(within(waiting).getByText("A restore is waiting.")).toBeTruthy();
    expect(within(waiting).queryByRole("button")).toBeNull();
    expect(shell.writes()).toEqual([]);
    expect(shell.callsTo("traycer-skill")).toEqual([]);
  });

  it("draws Restore off in a removed skill opened from a chat's card", async () => {
    const shell = shellOf(notes({ skillId: "other-skill" }));
    shell.deleted = [deletedSkill({ skillId: "notes", restore: null })];
    shell.histories.set("notes", [
      historyVersion({ version: "notes-gone", reason: "Removed", gone: true }),
    ]);
    shell.addVersion(
      "notes-gone",
      { "SKILL.md": "what the removal kept\n" },
      { name: "notes", gone: true },
    );
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();
    await screen.findByRole("searchbox", { name: "Search skills" });
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "notes",
        opens: { kind: "history", version: "notes-gone" },
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    await expectLocked(
      user,
      within(dialog).getByRole("button", { name: "Restore" }),
    );

    expect(shell.writes()).toEqual([]);
  });
});

describe("the count of a partly imported repository, for a viewer", () => {
  it("is plain words, and no way into Add skill", async () => {
    const shell = shellOf(notes({}));
    shell.repositories = [importedRepository()];
    mountSkillsPage(shell, "team", "viewer");

    await openSettingsTab();

    expect(await screen.findByText("12 of 40 skills")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "12 of 40 skills" }),
    ).toBeNull();
  });
});

describe("where a viewer's seat locks nothing", () => {
  it("leaves a team's skill open in the viewer's Personal", async () => {
    mountSkillsPage(shellOf(notes({})), "personal", "viewer");
    const user = userEvent.setup();
    await addSkillComesOn();
    const dialog = await openSkill(user, "notes");

    expect(isOpen(appliesToOf(dialog))).toBe(true);
    expect(isOpen(await restoreThisVersionOf(user, dialog))).toBe(true);
    const menu = await openMoreMenu(user, dialog);
    expect(isOpen(within(menu).getByRole("menuitem", { name: "Remove" }))).toBe(
      true,
    );
  });

  it.each([
    { state: "Supervised", fields: { mode: "supervised" as const } },
    {
      state: "for everybody",
      fields: {
        inUse: {
          version: "v2",
          name: "notes",
          description: null,
          places: [{ kind: "all_users" as const }],
          changedAt: minutesAgo(10),
        },
      },
    },
  ])(
    "asks there before removing a team's skill that is $state, without saying what the store will refuse",
    async ({ fields }) => {
      const shell = shellOf(
        notes({
          owner: { kind: "team", name: "Acme", environmentId: ENVIRONMENT_ID },
          ...fields,
        }),
      );
      mountSkillsPage(shell, "personal", "viewer");
      const user = userEvent.setup();
      await addSkillComesOn();
      const dialog = await openSkill(user, "notes");
      const menu = await openMoreMenu(user, dialog);

      await user.click(within(menu).getByRole("menuitem", { name: "Remove" }));

      const question = await screen.findByRole("dialog", {
        name: "Remove notes?",
      });
      expect(within(question).queryByText(/admin|Agents/)).toBeNull();
    },
  );

  it("leaves a person's own Personal open while the window's computer is a team's, though the page says View only", async () => {
    vi.spyOn(AuthService.prototype, "fetchRegisteredHosts").mockResolvedValue({
      hosts: [
        {
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          hostId: mockLocalHostEntry.hostId,
          owner: { kind: "team", id: "team-a", name: "Acme" },
        },
      ],
    });
    const shell = shellOf(
      notes({ owner: { kind: "user", name: null }, reviewer: true }),
    );
    shell.reviewer = true;
    mountSkillsPageWithHandlers(shell, "personal", "owner", {
      "environment.host.list": () => ({ hosts: [] }),
    });
    const user = userEvent.setup();
    expect(
      (await screen.findAllByText(/^in Personal\b.*· View only$/)).length,
    ).toBeGreaterThan(0);
    await addSkillComesOn();
    const dialog = await openSkill(user, "notes");
    expect(isOpen(appliesToOf(dialog))).toBe(true);

    const menu = await openMoreMenu(user, dialog);
    await user.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Remove notes?" }),
      ).getByRole("button", { name: "Remove" }),
    );

    await findNotice("Removed");
    expect(shell.writes()).toEqual([
      { kind: "delete", skillId: "notes", base: "v2", reason: "Removed" },
    ]);
  });

  it("leaves a team open that the list could not place, which it gives as a viewer's without a handle", async () => {
    mountSkillsPageWithHandlers(shellOf(notes({})), "team", "editor", {
      "environment.list": () => ({
        environments: environmentsWithSeat("viewer").environments.map(
          (environment) => ({ ...environment, providerHandle: null }),
        ),
      }),
    });
    const user = userEvent.setup();

    await addSkillComesOn();

    expect(isOpen(appliesToOf(await openSkill(user, "notes")))).toBe(true);
  });

  it("lifts the lock once the list of environments cannot be read again", async () => {
    const list = { failed: false };
    const { harness } = mountSkillsPageWithHandlers(
      shellOf(notes({})),
      "team",
      "viewer",
      {
        "environment.list": () => {
          if (list.failed) throw new Error("down");
          return environmentsWithSeat("viewer");
        },
      },
    );
    const user = userEvent.setup();
    await findListRow("notes");
    expect(isOff(addSkillButton())).toBe(true);

    list.failed = true;
    await rereadEnvironments(harness.queryClient);

    await screen.findByText("Couldn't read these settings.");
    expect(isOpen(addSkillButton())).toBe(true);
    await openAddSkillDialog(user);
  });
});

describe("someone made a viewer while the page is open", () => {
  function mountAsEditor(shell: SkillStoreShell) {
    const seat: { role: "editor" | "viewer" } = { role: "editor" };
    const { harness } = mountSkillsPageWithHandlers(shell, "team", "editor", {
      "environment.list": () => environmentsWithSeat(seat.role),
    });
    return {
      becomeViewer: async () => {
        seat.role = "viewer";
        await rereadEnvironments(harness.queryClient);
      },
    };
  }

  it("has the open Add skill dialog closed and Add skill turned off", async () => {
    const { becomeViewer } = mountAsEditor(shellOf(notes({})));
    const user = userEvent.setup();
    await openAddSkillDialog(user);

    await becomeViewer();

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    expect(isOff(addSkillButton())).toBe(true);
  });

  it.each(["notes", "traycer-notes"])(
    "has the open question to remove %s closed and Remove turned off",
    async (name) => {
      const shell = shellOf(notes({}));
      shell.traycerSkills = [traycerSkill({ name: "traycer-notes" })];
      const { becomeViewer } = mountAsEditor(shell);
      const user = userEvent.setup();
      const dialog = await openSkill(user, name);
      const menu = await openMoreMenu(user, dialog);
      await user.click(within(menu).getByRole("menuitem", { name: "Remove" }));
      await screen.findByRole("dialog", { name: `Remove ${name}?` });

      await becomeViewer();

      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: `Remove ${name}?` }),
        ).toBeNull();
      });
      await expectRemoveLocked(user, dialog);
      expect(shell.writes()).toEqual([]);
      expect(shell.callsTo("traycer-skill")).toEqual([]);
    },
  );
});

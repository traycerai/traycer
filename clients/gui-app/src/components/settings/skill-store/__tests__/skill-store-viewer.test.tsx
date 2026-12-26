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
  binOf,
  ENVIRONMENT_ID,
  RESTORE_NAME,
  SkillStoreShell,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  openPageTab,
  rowAround,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  PICKER_NAME,
  whoGetsItButtonName,
} from "./skill-store-test-support";
import { closeDialog, openRow } from "./skill-activity-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";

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
  return within(dialog).getByRole("button", { name: whoGetsItButtonName() });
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

async function expectLocked(
  user: UserEvent,
  control: HTMLElement,
): Promise<void> {
  expect(isOff(control)).toBe(true);
  expect(await tooltipOf(control)).toBe(VIEWER_LOCK);
  await user.click(control);
}

/** The bin over the opened skill is off, says why, and a press asks nothing. */
async function expectBinLocked(
  user: UserEvent,
  dialog: HTMLElement,
  name: string,
): Promise<void> {
  await expectLocked(user, binOf(dialog, name));
  expect(screen.queryByRole("dialog", { name: `Delete ${name}?` })).toBeNull();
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
    "has Who gets it, Restore this version and Delete off on a skill $state, each saying the viewer's reason",
    async ({ fields }) => {
      const shell = shellOf(notes(fields));
      mountSkillsPage(shell, "team", "viewer");
      const user = userEvent.setup();
      const dialog = await openSkill(user, "notes");

      await expectLocked(user, appliesToOf(dialog));
      expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
      await expectLocked(user, await restoreThisVersionOf(user, dialog));
      await expectBinLocked(user, dialog, "notes");

      expect(shell.writes()).toEqual([]);
    },
  );

  it("leaves Who gets it on a followed skill an admin's", async () => {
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

  it("has the switch of one of Traycer's skills off, and its bin, which nobody uses", async () => {
    const shell = shellOf(notes({}));
    shell.traycerSkills = [traycerSkill({ name: "traycer-notes" })];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-notes");

    await expectLocked(
      user,
      within(dialog).getByRole("switch", { name: "traycer-notes" }),
    );
    expect(await tooltipOf(binOf(dialog, "traycer-notes"))).toBe(
      "Comes with Traycer. Turn it off instead.",
    );

    expect(shell.callsTo("traycer-skill")).toEqual([]);
  });

  it("draws Restore off in a deletion's box on History, and says a restore is waiting where one does", async () => {
    // The store offers a viewer no restore, so the off button comes from the seat.
    const shell = shellOf(
      notes({
        skillId: "restoring",
        mode: "supervised",
        // Listed with nothing in use, its deletion shared: it is in History.
        shared: "restoring-gone",
        inUse: null,
        waiting: [waitingChange({ version: "w1", reason: "Restored" })],
      }),
    );
    shell.deleted = [
      deletedSkill({ skillId: "removed", restore: null }),
      deletedSkill({ skillId: "restoring", restore: null }),
    ];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();
    await openPageTab("History");
    const history = await screen.findByRole("table", { name: "History" });
    const opened = async (name: string): Promise<HTMLElement> =>
      openRow(user, rowAround(await within(history).findByText(name)));

    const removed = await opened("removed");
    await expectLocked(
      user,
      within(removed).getByRole("button", { name: RESTORE_NAME }),
    );
    await closeDialog(user, removed);

    const waiting = await opened("restoring");
    expect(within(waiting).getByText("A restore is waiting.")).toBeTruthy();
    expect(
      within(waiting).queryByRole("button", { name: RESTORE_NAME }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  it("draws Restore off in a deleted skill opened from a chat's card", async () => {
    const shell = shellOf(notes({ skillId: "other-skill" }));
    shell.deleted = [deletedSkill({ skillId: "notes", restore: null })];
    shell.histories.set("notes", [
      historyVersion({ version: "notes-gone", reason: "Deleted", gone: true }),
    ]);
    shell.addVersion(
      "notes-gone",
      { "SKILL.md": "what the deletion kept\n" },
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

describe("where a viewer's seat locks nothing", () => {
  it("leaves a team's skill open in the viewer's Personal", async () => {
    mountSkillsPage(shellOf(notes({})), "personal", "viewer");
    const user = userEvent.setup();
    await addSkillComesOn();
    const dialog = await openSkill(user, "notes");

    expect(isOpen(appliesToOf(dialog))).toBe(true);
    expect(isOpen(await restoreThisVersionOf(user, dialog))).toBe(true);
    expect(isOpen(binOf(dialog, "notes"))).toBe(true);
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
    "asks there before deleting a team's skill that is $state, without saying what the store will refuse",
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
      await user.click(binOf(dialog, "notes"));

      const question = await screen.findByRole("dialog", {
        name: "Delete notes?",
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

    await user.click(binOf(dialog, "notes"));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Delete notes?" }),
      ).getByRole("button", { name: "Delete" }),
    );

    await findNotice("Deleted");
    expect(shell.writes()).toEqual([
      { kind: "delete", skillId: "notes", base: "v2", reason: "Deleted" },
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

  it("has the open question to delete a skill closed and Delete turned off", async () => {
    const shell = shellOf(notes({}));
    const { becomeViewer } = mountAsEditor(shell);
    const user = userEvent.setup();
    const dialog = await openSkill(user, "notes");
    await user.click(binOf(dialog, "notes"));
    await screen.findByRole("dialog", { name: "Delete notes?" });

    await becomeViewer();

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Delete notes?" }),
      ).toBeNull();
    });
    await expectBinLocked(user, dialog, "notes");
    expect(shell.writes()).toEqual([]);
  });

  it("has the switch of one of Traycer's skills turned off", async () => {
    const shell = shellOf(notes({}));
    shell.traycerSkills = [traycerSkill({ name: "traycer-notes" })];
    const { becomeViewer } = mountAsEditor(shell);
    const user = userEvent.setup();
    const dialog = await openSkill(user, "traycer-notes");
    const onOff = within(dialog).getByRole("switch", { name: "traycer-notes" });
    expect(isOpen(onOff)).toBe(true);

    await becomeViewer();

    await waitFor(() => expect(isOff(onOff)).toBe(true));
    await expectLocked(user, onOff);
    expect(shell.callsTo("traycer-skill")).toEqual([]);
  });
});

import "../../../../../__tests__/test-browser-apis";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { Toaster } from "sonner";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  byPerson,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  noticeIsShown,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const WAITING_REMOVAL = "Sends the removal to an admin for approval.";
const STOPS_HERE = "Stops on these computers. An admin decides for the rest.";
const ORDINARY_REMOVAL = "Agents stop using it. It stays under Deleted.";
const SEE_LINE = "You can see Acme's settings but not change them.";

function everywhere(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    reviewer: false,
    shared: "v1",
    inUse: {
      version: "v1",
      name: "notes",
      description: null,
      places: [{ kind: "all_users" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

function shellOf(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.addVersion("v1", { "SKILL.md": "old line\n" }, { name: "notes" });
  shell.addVersion("v2", { "SKILL.md": "second line\n" }, { name: "notes" });
  shell.histories.set("notes", [
    historyVersion({ version: "v1", reason: "First draft" }),
    historyVersion({ version: "v2", reason: "Second draft" }),
  ]);
  return shell;
}

async function openNotes(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

async function askToRemove(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(dialog).getByRole("button", { name: "More" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
  return screen.findByRole("dialog", { name: "Remove notes?" });
}

/** The Skills page opened on Acme, whose environment list names the person a viewer. */
function mountSkillsPageAsViewer(
  shell: SkillStoreShell,
  failed: { current: boolean },
) {
  const harness = mountTeamPage(poolSource("viewer"), {
    "environment.list": () => {
      if (failed.current) throw new Error("down");
      return {
        environments: teamEnvironments.environments.map((environment) => ({
          ...environment,
          effectiveRole: "viewer" as const,
        })),
      };
    },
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
  shell.environmentId = ENVIRONMENT_ID;
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: ENVIRONMENT_ID },
  });
  useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <SkillsSettingsPage />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return harness;
}

function shellWithTraycersSkill(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.reviewer = false;
  shell.traycerSkills = [traycerSkill({ name: "traycer-notes" })];
  return shell;
}

describe("what Remove tells a member, and what the store's answer says afterwards", () => {
  it.each(["supervised", "frozen"] as const)(
    "sends a member's removal of a %s skill for approval, and the skill stays with View",
    async (mode) => {
      const shell = shellOf(everywhere({ mode }));
      shell.addVersion(
        "w-gone",
        { "SKILL.md": "old line\n" },
        { name: "notes", gone: true },
      );
      shell.onWrite = () => {
        shell.skills = [
          everywhere({
            mode,
            waiting: [
              waitingChange({
                version: "w-gone",
                name: "notes",
                gone: true,
                reason: "Removed",
                by: byPerson("Me"),
              }),
            ],
          }),
        ];
        return answered({
          outcome: "waiting",
          skillId: "notes",
          version: "w-gone",
        });
      };
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();
      const dialog = await openNotes(user);
      const question = await askToRemove(user, dialog);

      expect(within(question).getByText(WAITING_REMOVAL)).toBeTruthy();
      expect(within(question).queryByText(STOPS_HERE)).toBeNull();
      expect(within(question).queryByText(ORDINARY_REMOVAL)).toBeNull();

      await user.click(
        within(question).getByRole("button", { name: "Remove" }),
      );

      await findNotice("Sent for approval");
      expect(noticeIsShown("Removed")).toBe(false);
      expect(noticeIsShown("Removed. Sent for approval.")).toBe(false);
      expect(shell.writes()).toEqual([
        {
          kind: "delete",
          skillId: "notes",
          base: "v1",
          reason: "Removed",
        },
      ]);
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
      });
      expect(await findListRow("notes")).toBeTruthy();
      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });
      expect(within(strip).queryAllByRole("checkbox")).toEqual([]);
      expect(
        within(strip).queryByRole("button", { name: "Accept" }),
      ).toBeNull();
      expect(
        within(strip).getByRole("button", { name: "An admin decides." }),
      ).toBeTruthy();

      await user.click(needsApprovalRowButton(strip, "notes", false));
      const review = await screen.findByRole("dialog");
      expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
      expect(
        await within(review).findByText("Removes this skill."),
      ).toBeTruthy();
    },
  );

  it("re-words an open removal question when reviewer access is lost, and sends nothing", async () => {
    const shell = shellOf(everywhere({ reviewer: true, mode: "supervised" }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const question = await askToRemove(user, await openNotes(user));
    expect(within(question).getByText(ORDINARY_REMOVAL)).toBeTruthy();

    shell.reviewer = false;
    shell.skills = [everywhere({ mode: "supervised" })];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(await within(question).findByText(WAITING_REMOVAL)).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("stops an Everywhere skill here and says both, and Deleted does not list it", async () => {
    const shell = shellOf(everywhere({}));
    shell.onWrite = () => {
      shell.skills = [
        everywhere({
          inUse: null,
          waiting: [
            waitingChange({
              version: "w-gone",
              name: "notes",
              gone: true,
              reason: "Removed",
              by: byPerson("Me"),
            }),
          ],
        }),
      ];
      return answered({
        outcome: "live_here",
        skillId: "notes",
        version: "w-gone",
      });
    };
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    const question = await askToRemove(user, dialog);

    expect(within(question).getByText(STOPS_HERE)).toBeTruthy();
    expect(within(question).queryByText(WAITING_REMOVAL)).toBeNull();
    expect(within(question).queryByText(ORDINARY_REMOVAL)).toBeNull();

    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await findNotice("Removed. Sent for approval.");
    expect(noticeIsShown("Removed")).toBe(false);
    expect(noticeIsShown("Sent for approval")).toBe(false);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(needsApprovalRowButton(strip, "notes", false)).toBeTruthy();
    expect(
      within(strip).getByRole("button", { name: "An admin decides." }),
    ).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));

    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
  });

  it.each(["supervised", "frozen"] as const)(
    "offers a reviewer Applies to and an ordinary removal on a %s Everywhere skill, and Cancel writes nothing",
    async (mode) => {
      const shell = shellOf(everywhere({ reviewer: true, mode }));
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openNotes(user);
      expect(
        within(dialog)
          .getByRole("button", { name: /^Applies to/ })
          .hasAttribute("disabled"),
      ).toBe(false);
      const question = await askToRemove(user, dialog);

      expect(within(question).getByText(ORDINARY_REMOVAL)).toBeTruthy();
      expect(within(question).queryByText(WAITING_REMOVAL)).toBeNull();
      expect(within(question).queryByText(STOPS_HERE)).toBeNull();

      await user.click(
        within(question).getByRole("button", { name: "Cancel" }),
      );

      expect(
        screen.queryByRole("dialog", { name: "Remove notes?" }),
      ).toBeNull();
      expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
      expect(shell.writes()).toEqual([]);
    },
  );
});

describe("a restore's notice follows the store, and a waiting one leaves no Restore", () => {
  it("replaces a pending Deleted restore offer with the waiting dot", async () => {
    const shell = new SkillStoreShell();
    const removed = {
      version: "g1",
      by: byPerson("Dana"),
      at: minutesAgo(60),
    };
    const unavailable = deletedSkill({ skillId: "unavailable", restore: null });
    shell.deleted = [
      deletedSkill({ skillId: "notes", restore: "v1", deleted: removed }),
      unavailable,
    ];
    shell.onWrite = () => {
      shell.deleted = [
        deletedSkill({ skillId: "notes", restore: null, deleted: removed }),
        unavailable,
      ];
      shell.skills = [
        listedSkill({
          skillId: "notes",
          mode: "supervised",
          reviewer: false,
          shared: removed.version,
          inUse: null,
          waiting: [waitingChange({ version: "v3", reason: "Restored" })],
        }),
      ];
      return answered({ outcome: "waiting", skillId: "notes", version: "v3" });
    };
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await findNotice("Sent for approval");
    expect(noticeIsShown("Restored")).toBe(false);
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "g1",
        version: "v1",
        reason: "Restored",
      },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    });
    expect(await screen.findByText("A change is waiting.")).toBeTruthy();
    expect(screen.getByText("notes").parentElement?.textContent).toContain(
      "A change is waiting.",
    );
    expect(
      screen.getByText("unavailable").parentElement?.textContent,
    ).not.toContain("A change is waiting.");
  });

  it("says a History restore took effect here and still waits, and the skill stays in use", async () => {
    const shell = shellOf(
      everywhere({
        shared: "v2",
        inUse: {
          version: "v2",
          name: "notes",
          description: null,
          places: [{ kind: "all_users" }],
          changedAt: minutesAgo(10),
        },
      }),
    );
    shell.addVersion("v3", { "SKILL.md": "old line\n" }, { name: "notes" });
    shell.onWrite = () => {
      shell.skills = [
        everywhere({
          shared: "v2",
          inUse: {
            version: "v3",
            name: "notes",
            description: null,
            places: [{ kind: "all_users" }],
            changedAt: minutesAgo(0),
          },
          waiting: [
            waitingChange({
              version: "v3",
              name: "notes",
              reason: "Restored",
              by: byPerson("Me"),
            }),
          ],
        }),
      ];
      shell.histories.set("notes", [
        ...(shell.histories.get("notes") ?? []),
        historyVersion({ version: "v3", reason: "Restored", at: Date.now() }),
      ]);
      return answered({
        outcome: "live_here",
        skillId: "notes",
        version: "v3",
      });
    };
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    // Restore is drawn with the comparison, once that version has been read.
    await within(dialog).findByText("This version");
    await user.click(
      within(dialog).getByRole("button", { name: "Restore this version" }),
    );

    await findNotice("Restored. Sent for approval.");
    expect(noticeIsShown("Restored")).toBe(false);
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "v2",
        version: "v1",
        reason: "Restored",
      },
    ]);
    expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(
      screen.queryByText("This changed while you were looking."),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(await findListRow("notes")).toBeTruthy();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(needsApprovalRowButton(strip, "notes", false)).toBeTruthy();
  });
});

describe("Traycer's skills for a configuration viewer", () => {
  it("lets them remove one, and says nothing about only being able to see", async () => {
    const shell = shellWithTraycersSkill();
    mountSkillsPageAsViewer(shell, { current: false });
    const user = userEvent.setup();
    await user.click(await findListRow("traycer-notes"));
    expect(screen.queryByText(SEE_LINE)).toBeNull();
    const dialog = await screen.findByRole("dialog", { name: "traycer-notes" });

    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Remove traycer-notes?" }),
      ).getByRole("button", { name: "Remove" }),
    );

    await findNotice("Removed");
    expect(shell.callsTo("traycer-skill").map((call) => call.body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        name: "traycer-notes",
        enabled: false,
      },
    ]);
  });

  it("says the team could not be read again, above the page, and not that the viewer can only see", async () => {
    const failed = { current: false };
    const shell = shellWithTraycersSkill();
    const harness = mountSkillsPageAsViewer(shell, failed);
    const user = userEvent.setup();
    expect(await findListRow("traycer-notes")).toBeTruthy();
    expect(screen.queryByText(SEE_LINE)).toBeNull();
    const { queryClient } = harness;
    failed.current = true;
    await act(async () => {
      await invalidateEnvironmentReads(queryClient, ["environment.list"]);
    });

    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(SEE_LINE)).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    expect(screen.getByText("Couldn't read these settings.")).toBeTruthy();
    expect(screen.queryByText(SEE_LINE)).toBeNull();
  });
});

/** A self-evolving skill whose held version is not the shared one. */
function heldApart(reviewer: boolean): ListedSkill {
  return listedSkill({
    skillId: "notes",
    reviewer,
    shared: "shared-v",
    waiting: [],
    inUse: {
      version: "own-v",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
  });
}

function shellHeldApart(reviewer: boolean): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [heldApart(reviewer)];
  shell.addVersion(
    "older-v",
    { "SKILL.md": "first line\n" },
    { name: "notes" },
  );
  shell.addVersion(
    "shared-v",
    { "SKILL.md": "shared line\n" },
    { name: "notes" },
  );
  shell.addVersion("own-v", { "SKILL.md": "held line\n" }, { name: "notes" });
  shell.histories.set("notes", [
    historyVersion({ version: "older-v", reason: "First draft" }),
    historyVersion({ version: "shared-v", reason: "Shared draft" }),
    historyVersion({
      version: "own-v",
      reason: "Held here",
      shared: false,
    }),
  ]);
  return shell;
}

/** Restore an older version, then Remove, and return both writes. */
async function restoreThenRemove(
  role: "admin" | "editor",
  reviewer: boolean,
): Promise<Record<string, unknown>[]> {
  const shell = shellHeldApart(reviewer);
  mountSkillsPage(shell, "team", role);
  const user = userEvent.setup();
  const dialog = await openNotes(user);
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await user.click(
    await within(dialog).findByRole("button", { name: /First draft/ }),
  );
  await within(dialog).findByText("This version");
  await user.click(
    within(dialog).getByRole("button", { name: "Restore this version" }),
  );
  await findNotice("Restored");
  const question = await askToRemove(user, dialog);
  await user.click(within(question).getByRole("button", { name: "Remove" }));
  await findNotice("Removed");
  return shell.writes();
}

describe("Remove and Restore this version start from the copy the list is showing", () => {
  it("sends a member's held version", async () => {
    expect(await restoreThenRemove("editor", false)).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "own-v",
        version: "older-v",
        reason: "Restored",
      },
      {
        kind: "delete",
        skillId: "notes",
        base: "own-v",
        reason: "Removed",
      },
    ]);
  });

  it("sends a reviewer's shared version", async () => {
    expect(await restoreThenRemove("admin", true)).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "shared-v",
        version: "older-v",
        reason: "Restored",
      },
      {
        kind: "delete",
        skillId: "notes",
        base: "shared-v",
        reason: "Removed",
      },
    ]);
  });
});

/** A skill settled on one version, the same name either way. */
function settled(version: string): ListedSkill {
  return listedSkill({
    skillId: "notes",
    reviewer: true,
    shared: version,
    waiting: [],
    inUse: {
      version,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
  });
}

describe("an open Remove question keeps the base it was asked about", () => {
  // The question stays open across a list reread. It has to send the base it
  // opened on; a newer one deletes a version the confirmation did not name.
  // Today the click reads the list again, so this stays red until it stops.
  it("sends that base after the list moves on, and a late answer is stale rather than an accepted delete", async () => {
    const shell = shellOf(settled("v1"));
    shell.onWrite = (operation) => {
      if (operation.base === "v1")
        return { status: 409, body: { outcome: "stale" } };
      shell.skills = [];
      return answered({ outcome: "live", skillId: "notes", version: "gone" });
    };
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await askToRemove(user, dialog);
    const list = harness.queryClient
      .getQueryCache()
      .getAll()
      .filter(
        (query) =>
          query.queryKey[0] === "skillStore" &&
          query.queryKey.at(-1) === "list",
      );
    if (list.length !== 1) throw new Error("the skill list was not read once");
    const listed = harness.queryClient.getQueryData<{
      skills: { shared: string | null }[];
    }>(list[0].queryKey);
    if (listed?.skills[0]?.shared !== "v1")
      throw new Error("the open question was not on v1");

    const later = settled("v2");
    shell.skills = [later];
    act(() => {
      harness.queryClient.setQueryData(
        list[0].queryKey,
        skillListSchema.parse({
          newSkillsMode: "self_evolving",
          skills: [later],
        }),
      );
    });
    const question = await screen.findByRole("dialog", {
      name: "Remove notes?",
    });

    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "delete",
          skillId: "notes",
          base: "v1",
          reason: "Removed",
        },
      ]);
    });
    await findNotice("This changed while you were looking.");
    expect(noticeIsShown("Removed")).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Remove notes?" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(await findListRow("notes")).toBeTruthy();
  });
});

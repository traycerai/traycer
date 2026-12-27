import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  encoder,
  makeFile,
  shownSkill,
  skillMarkdown,
} from "./add-skill-test-support";
import {
  checked,
  choice,
  findAcmeSkills,
  followButton,
  importButton,
  scanned,
  shellFinding,
} from "./follow-repository-test-support";
import {
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  saysFailed,
  saysNotKnown,
  storeVersion,
} from "./skill-store-lost-answers-test-support";
import { openAddSkillDialog } from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  byPerson,
  dropFiles,
  findNotice,
  listedSkill,
  logEntry,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type LogEntry,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const SENT = skillMarkdown("deploy-notes", "Checklist.");

/** Add skill, with `deploy-notes` read from its `SKILL.md`. */
async function giveDeployNotes(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): Promise<{ readonly user: UserEvent; readonly dialog: HTMLElement }> {
  mountSkillsPage(shell, "team", role);
  const user = userEvent.setup();
  const dialog = await openAddSkillDialog(user);
  dropFiles(dialog, [makeFile("SKILL.md", encoder.encode(SENT))]);
  await shownSkill(dialog, "deploy-notes");
  return { user, dialog };
}

/** Presses the window's button once a press that failed has let it go. */
async function press(
  user: UserEvent,
  dialog: HTMLElement,
  name: string,
): Promise<void> {
  const button = await within(dialog).findByRole("button", { name });
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  await user.click(button);
}

async function addClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
  });
}

describe("adding a skill, where the answer is lost", () => {
  it("says nobody knows, then that it failed, then Added, by what the skills say", async () => {
    const shell = new SkillStoreShell();
    await storeVersion(shell, "deploy-notes-v1", "deploy-notes", SENT);
    shell.onWrite = () => {
      shell.skills = [listedSkill({ skillId: "deploy-notes" })];
      return answered({ outcome: "live", skillId: "deploy-notes" });
    };
    const { user, dialog } = await giveDeployNotes(shell, "admin");

    loseBeforeArrival(shell, "write", ["list"]);
    await press(user, dialog, "Add");
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "write", []);
    await press(user, dialog, "Add");
    await saysFailed("Couldn't add deploy-notes.");
    await dismissNotices();
    loseAnswersOnly(shell, "write");
    await press(user, dialog, "Add");

    expect(await findNotice("Added")).toBeTruthy();
    await addClosed();
    expect(shell.writes()).toHaveLength(3);
  });

  it("says Sent for approval where only the answer was lost on a skill that waits", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.newSkillsMode = "supervised";
    await storeVersion(shell, "w1", "deploy-notes", SENT);
    const waiting: ListedSkill = {
      ...listedSkill({ skillId: "deploy-notes" }),
      shared: null,
      inUse: null,
      waiting: [waitingChange({ version: "w1", name: "deploy-notes" })],
    };
    shell.onWrite = () => {
      shell.skills = [waiting];
      return answered({ outcome: "waiting", skillId: "deploy-notes" });
    };
    const { user, dialog } = await giveDeployNotes(shell, "editor");

    loseAnswersOnly(shell, "write");
    await press(user, dialog, "Ask to add");

    expect(await findNotice("Sent for approval")).toBeTruthy();
    await addClosed();
    expect(shell.writes()).toHaveLength(1);
  });

  it("is no success of mine where somebody else added a skill of that name meanwhile", async () => {
    const shell = new SkillStoreShell();
    await storeVersion(shell, "theirs-v1", "deploy-notes", "Theirs.\n");
    const { user, dialog } = await giveDeployNotes(shell, "admin");
    const release = shell.hold("write");

    await press(user, dialog, "Add");
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    // Theirs, under an id of its own, with text of its own.
    shell.skills = [
      listedSkill({
        skillId: "theirs",
        inUse: {
          version: "theirs-v1",
          name: "deploy-notes",
          description: null,
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(0),
        },
      }),
    ];
    loseBeforeArrival(shell, "write", []);
    release();

    await saysFailed("Couldn't add deploy-notes.");
    expect(noticeIsShown("Added")).toBe(false);
  });

  it("goes by a pull request raised for this press, and not by an older one of the same name", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsIn = { sourceId: "source-1" };
    shell.repositories = [{ mayPropose: true, skills: [] }];
    const raised = (number: number, at: number): LogEntry =>
      logEntry({
        at,
        by: byPerson("Dana"),
        lines: [
          {
            about: "pull_request",
            skillId: null,
            name: "deploy-notes",
            did: "raised",
            repository: "acme/skills",
            number,
            url: `https://github.com/acme/skills/pull/${String(number)}`,
          },
        ],
      });
    const older = raised(7, minutesAgo(60));
    shell.log = [older];
    shell.onWrite = () => {
      shell.log = [raised(8, Date.now()), older];
      return answered({
        outcome: "raised",
        skillId: null,
        repository: "acme/skills",
        number: 8,
        url: "https://github.com/acme/skills/pull/8",
        joined: false,
        stillOpen: null,
      });
    };
    const { user, dialog } = await giveDeployNotes(shell, "admin");

    loseBeforeArrival(shell, "write", []);
    await press(user, dialog, "Open pull request");
    await saysFailed("Couldn't open the pull request.");
    await dismissNotices();
    loseAnswersOnly(shell, "write");
    await press(user, dialog, "Open pull request");

    expect(await findNotice("Pull request #8 opened.")).toBeTruthy();
    expect(shell.writes()).toHaveLength(2);
  });
});

describe("following and importing, where the answer is lost", () => {
  it("Follow says nobody knows, then that it failed, then that it follows", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [{ skillId: "deploy" }] }];
      return answered({ added: 1, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const follow = async (): Promise<void> => {
      await waitFor(() => {
        expect(followButton(dialog).hasAttribute("disabled")).toBe(false);
      });
      await user.click(followButton(dialog));
    };

    loseBeforeArrival(shell, "repository/follow", ["repository/list"]);
    await follow();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "repository/follow", []);
    await follow();
    await saysFailed("Couldn't follow acme/skills.");
    await dismissNotices();
    loseAnswersOnly(shell, "repository/follow");
    await follow();

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await addClosed();
    expect(shell.callsTo("repository/follow")).toHaveLength(3);
  });

  it("Import says nobody knows, then that it failed, then what was added", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryImport = () => {
      shell.skills = [listedSkill({ skillId: "deploy" })];
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "deploy",
            name: "deploy",
            version: "deploy-v1",
            status: "live",
          },
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(choice(dialog, "Import"));
    expect(checked(choice(dialog, "Import"))).toBe(true);
    await user.click(within(dialog).getByRole("checkbox", { name: "deploy" }));
    const importIt = async (): Promise<void> => {
      await waitFor(() => {
        expect(importButton(dialog).hasAttribute("disabled")).toBe(false);
      });
      await user.click(importButton(dialog));
    };

    loseBeforeArrival(shell, "repository/import", ["list"]);
    await importIt();
    await saysNotKnown();
    await dismissNotices();
    loseBeforeArrival(shell, "repository/import", []);
    await importIt();
    await saysFailed("Couldn't import these skills.");
    await dismissNotices();
    loseAnswersOnly(shell, "repository/import");
    await importIt();

    expect(await findNotice("Added 1 skill.")).toBeTruthy();
    expect(shell.callsTo("repository/import")).toHaveLength(3);
  });
});

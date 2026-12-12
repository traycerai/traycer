import "../../../../../__tests__/test-browser-apis";
import { useState, type ReactNode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "sonner";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentSkillsPage } from "@/components/settings/environment/environment-skills";
import {
  mountTeamPage,
  personalPoolSource,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  deletedSkill,
  findListRow,
  historyVersion,
  levelPill,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  searchBoxText,
  unmountSkillsPage,
  waitingChange,
  diffLines,
  findNotice,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const RESTORES = "Accepting restores this skill.";
const BOT = (name: string, chatId: string): Place => ({
  kind: "bot",
  chatId,
  name,
});

/**
 * The second click is delivered in the same turn as the first, before the
 * control is painted disabled. That is the gap a fast double click hits.
 */
function pressTwiceWhileEnabled(control: HTMLElement): void {
  let presses = 0;
  let secondWhileEnabled = false;
  const note = (): void => {
    presses += 1;
    if (presses === 2) secondWhileEnabled = !control.hasAttribute("disabled");
  };
  const again = (): void => {
    control.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  };
  control.addEventListener("click", note, true);
  document.addEventListener("click", again, { once: true });
  try {
    control.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  } finally {
    control.removeEventListener("click", note, true);
    document.removeEventListener("click", again);
  }
  expect(presses).toBe(2);
  expect(secondWhileEnabled).toBe(true);
}

function notesHistory(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v2",
      inUse: {
        version: "v2",
        name: "notes",
        description: null,
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(10),
        usedInstead: null,
        wider: [],
      },
    }),
  ];
  shell.histories.set("notes", [
    historyVersion({ version: "v1", reason: "First draft" }),
    historyVersion({ version: "v2", reason: "Second draft" }),
  ]);
  shell.addVersion("v1", { "SKILL.md": "first line\n" }, {});
  shell.addVersion("v2", { "SKILL.md": "second line\n" }, {});
  shell.onWrite = (operation) =>
    operation.kind === "freeze"
      ? answered({ outcome: "frozen", held: [] })
      : answered({ outcome: "live" });
  return shell;
}

async function openHistory(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  return dialog;
}

async function chooseFirstDraft(user: UserEvent): Promise<HTMLElement> {
  const dialog = await openHistory(user);
  await user.click(
    await within(dialog).findByRole("button", { name: /First draft/ }),
  );
  await waitFor(() => {
    expect(diffLines()).toEqual({ removed: [], added: ["first line"] });
  });
  return dialog;
}

function notices(title: string): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
  ).filter((notice) => within(notice).queryByText(title) !== null);
}

describe("a second press in the same turn", () => {
  it("sends one write and one notice, leaves another skill free, and a later press sends again", async () => {
    const shell = notesHistory();
    shell.skills = [...shell.skills, listedSkill({ skillId: "other" })];
    shell.addVersion("other-v1", { "SKILL.md": "other\n" }, {});
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await chooseFirstDraft(user);
    const release = shell.hold("write");
    const restore = within(dialog).getByRole("button", {
      name: "Restore this version",
    });

    pressTwiceWhileEnabled(restore);

    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
      expect(harness.queryClient.isMutating()).toBe(1);
    });
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "notes",
        base: "v2",
        version: "v1",
        reason: "Restored",
        requireReviewer: true,
      },
    ]);
    expect(noticeIsShown("Restored")).toBe(false);
    expect(noticeIsShown("Couldn't restore notes.")).toBe(false);

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(await findListRow("other"));
    const other = await screen.findByRole("dialog");
    await user.click(within(other).getByRole("switch", { name: "Frozen" }));

    expect(shell.writes().map((write) => write.kind)).toEqual([
      "restore",
      "freeze",
    ]);

    release();
    await findNotice("Restored");
    await findNotice("Frozen");
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(notices("Restored")).toHaveLength(1);

    await user.click(within(other).getByRole("button", { name: "Close" }));
    const again = await chooseFirstDraft(user);
    await user.click(
      within(again).getByRole("button", { name: "Restore this version" }),
    );

    await waitFor(() => {
      expect(
        shell.writes().filter((write) => write.kind === "restore"),
      ).toHaveLength(2);
    });
  });
});

describe("an offline restore of a loaded version", () => {
  it("sends one write and one notice and keeps the selected diff", async () => {
    const shell = notesHistory();
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await chooseFirstDraft(user);
    shell.failing.set("write", { kind: "no_response" });
    const restore = within(dialog).getByRole("button", {
      name: "Restore this version",
    });

    pressTwiceWhileEnabled(restore);

    const notice = await findNotice("Couldn't restore notes.");
    expect(
      within(notice).getByText(
        "Couldn't reach Traycer. Try again in a moment.",
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    expect(shell.writes()).toHaveLength(1);
    expect(notices("Couldn't restore notes.")).toHaveLength(1);
    expect(
      within(dialog)
        .getByRole("button", { name: /First draft/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(diffLines()).toEqual({ removed: [], added: ["first line"] });
    expect(within(dialog).queryByText("Couldn't read this skill.")).toBeNull();
  });

  it("shows the version the server committed after a write with no response, and does not write again", async () => {
    const shell = notesHistory();
    shell.addVersion("v3", { "SKILL.md": "first line\n" }, {});
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await chooseFirstDraft(user);
    const release = shell.hold("write");
    await user.click(
      within(dialog).getByRole("button", { name: "Restore this version" }),
    );
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
      expect(harness.queryClient.isMutating()).toBe(1);
    });
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v3",
        inUse: {
          version: "v3",
          name: "notes",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(10),
          usedInstead: null,
          wider: [],
        },
      }),
    ];
    shell.histories.set("notes", [
      ...(shell.histories.get("notes") ?? []),
      historyVersion({ version: "v3", reason: "Restored", at: Date.now() }),
    ]);
    shell.failing.set("write", { kind: "no_response" });

    release();

    await findNotice("Couldn't restore notes.");
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(harness.queryClient.isFetching()).toBe(0);
      const [top] = within(dialog).getAllByRole("listitem");
      expect(top.textContent).toContain("Current");
      expect(top.textContent).toContain("Restored");
    });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
    expect(shell.writes()).toHaveLength(1);
    expect(notices("Restored")).toHaveLength(0);
  });
});

describe("a History read that already has versions", () => {
  it("clears them when the server refuses, keeps that refusal through an offline Retry, and shows them again only after a read succeeds", async () => {
    const shell = notesHistory();
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);
    expect(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    ).toBeTruthy();
    shell.failing.set("history", {
      kind: "answered",
      status: 403,
      text: null,
    });

    window.dispatchEvent(new Event("focus"));

    expect(
      await within(dialog).findByText("Couldn't read this skill."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: /First draft/ }),
    ).toBeNull();

    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));
    await user.click(within(dialog).getByRole("tab", { name: "History" }));

    expect(
      await within(dialog).findByText("Couldn't read this skill."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: /First draft/ }),
    ).toBeNull();

    shell.failing.set("history", { kind: "no_response" });
    const release = shell.hold("history");
    const seen = shell.callsTo("history").length;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(shell.callsTo("history").length).toBeGreaterThan(seen);
    });
    release();
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(within(dialog).getByText("Couldn't read this skill.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: /First draft/ }),
    ).toBeNull();

    shell.failing.delete("history");
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Couldn't read this skill.")).toBeNull();
  });

  it("keeps them when the reread cannot reach Traycer", async () => {
    const shell = notesHistory();
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);
    expect(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    ).toBeTruthy();
    shell.failing.set("history", { kind: "no_response" });
    const release = shell.hold("history");
    const seen = shell.callsTo("history").length;

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(shell.callsTo("history").length).toBeGreaterThan(seen);
    });
    release();
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(
      within(dialog).getByRole("button", { name: /First draft/ }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Couldn't read this skill.")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

function skillAt(
  name: string,
  places: readonly Place[],
  description: string,
): ListedSkill {
  return listedSkill({
    skillId: name,
    inUse: {
      version: `${name}-v1`,
      name,
      description,
      places,
      changedAt: minutesAgo(10),
      usedInstead: null,
      wider: [],
    },
  });
}

/** The list top to bottom: a group's heading as its text, a row as its skill's name. */
function drawnOrder(names: readonly string[]): string[] {
  return Array.from(screen.getByLabelText("Skills").children).map((child) => {
    if (child.tagName !== "BUTTON") return child.textContent;
    const name = names.find((candidate) =>
      child.textContent.startsWith(candidate),
    );
    if (name === undefined)
      throw new Error(`unexpected row: ${child.textContent}`);
    return name;
  });
}

describe("search inside Bots", () => {
  it("keeps a skill under every bot it belongs to, drops an empty group, and leaves the counts", async () => {
    const shell = new SkillStoreShell();
    const names = ["field-notes", "atlas-only", "quill-notes"];
    shell.skills = [
      skillAt(
        "field-notes",
        [BOT("Atlas", "chat-atlas"), BOT("Scribe", "chat-scribe")],
        "Shared across bots",
      ),
      skillAt("atlas-only", [BOT("Atlas", "chat-atlas")], "Atlas ledger"),
      skillAt("quill-notes", [BOT("Quill", "chat-quill")], "Quill ledger"),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("field-notes");

    expect(levelPill("All", 3).getAttribute("aria-pressed")).toBe("true");
    expect(levelPill("Bots", 3)).toBeTruthy();
    expect(levelPill("Tasks", 0)).toBeTruthy();

    await user.click(levelPill("Bots", 3));
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "shared",
    );

    expect(drawnOrder(names)).toEqual([
      "Atlas",
      "field-notes",
      "Scribe",
      "field-notes",
    ]);
    expect(levelPill("All", 3)).toBeTruthy();
    expect(levelPill("Bots", 3)).toBeTruthy();
    expect(levelPill("Tasks", 0)).toBeTruthy();

    await user.click(levelPill("All", 3));

    expect(drawnOrder(names)).toEqual(["field-notes"]);
    expect(levelPill("Bots", 3)).toBeTruthy();
  });
});

describe("the search and the level", () => {
  function twoSkills(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt("notes", [WHOLE_ENVIRONMENT], "Team notes"),
      skillAt("scribe-skill", [BOT("Scribe", "chat-scribe")], "For Scribe"),
    ];
    shell.deleted = [deletedSkill({ skillId: "retired" })];
    return shell;
  }

  it("keeps both through Deleted", async () => {
    mountSkillsPage(twoSkills(), "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "scribe",
    );
    await user.click(levelPill("Bots", 1));
    expect(drawnOrder(["notes", "scribe-skill"])).toEqual([
      "Scribe",
      "scribe-skill",
    ]);

    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("retired")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /^Skills/ }));

    expect(searchBoxText()).toBe("scribe");
    expect(levelPill("Bots", 1).getAttribute("aria-pressed")).toBe("true");
    expect(drawnOrder(["notes", "scribe-skill"])).toEqual([
      "Scribe",
      "scribe-skill",
    ]);
  });

  it("clears both when the configuration changes", async () => {
    const shell = twoSkills();
    const harness = mountTeamPage(poolSource("admin"), {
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
    function Page(): ReactNode {
      const [source, setSource] = useState<ConfigurationSource>(
        poolSource("admin"),
      );
      const environmentId =
        source.kind === "pool" ? source.environmentId : ENVIRONMENT_ID;
      return (
        <ConfigurationSourceContext.Provider value={source}>
          <button type="button" onClick={() => setSource(personalPoolSource())}>
            Switch configuration
          </button>
          <EnvironmentSkillsPage environmentId={environmentId} />
        </ConfigurationSourceContext.Provider>
      );
    }
    const { Wrapper } = harness;
    render(
      <Wrapper>
        <Page />
        <Toaster />
      </Wrapper>,
    );
    const user = userEvent.setup();
    await findListRow("notes");
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "no such skill",
    );
    await user.click(levelPill("Bots", 1));
    expect(screen.getByText("No skills match.")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Switch configuration" }),
    );

    expect(await findListRow("notes")).toBeTruthy();
    expect(searchBoxText()).toBe("");
    expect(levelPill("All", 2).getAttribute("aria-pressed")).toBe("true");
  });
});

function goneVersion(shell: SkillStoreShell, version: string): void {
  shell.addVersion(version, {}, { name: "notes", gone: true });
}

function restoringProposal(fields: Partial<ListedSkill>): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v-gone",
      frozen: false,
      inUse: {
        version: "w-back",
        name: "notes",
        description: null,
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(10),
        usedInstead: null,
        wider: [],
      },
      waiting: [waitingChange({ version: "w-back", name: "notes" })],
      ...fields,
    }),
  ];
  goneVersion(shell, "v-gone");
  shell.addVersion(
    "w-back",
    { "SKILL.md": "brought back\n" },
    { name: "notes" },
  );
  return shell;
}

async function openDecision(
  user: UserEvent,
  name: "Review" | "View",
): Promise<HTMLElement> {
  await user.click(await screen.findByRole("button", { name }));
  const review = await screen.findByRole("dialog");
  await waitFor(() => {
    expect(diffLines().added).toContain("brought back");
  });
  return review;
}

describe("Accepting restores this skill", () => {
  it("shows it to the reviewer, after the other notes, when a removed skill's proposal brings it back", async () => {
    mountSkillsPage(restoringProposal({}), "team", "admin");
    const user = userEvent.setup();

    const review = await openDecision(user, "Review");

    const text = review.textContent;
    const useAt = text.indexOf("Already in use");
    const restoreAt = text.indexOf(RESTORES);
    expect(useAt).toBeGreaterThanOrEqual(0);
    expect(restoreAt).toBeGreaterThan(useAt);
  });

  it("does not show it for a skill that was never shared", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "brand-new",
        shared: null,
        frozen: true,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "brand-new" })],
      }),
    ];
    shell.addVersion(
      "w-new",
      { "SKILL.md": "brought back\n" },
      { name: "brand-new" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openDecision(user, "Review");

    expect(within(review).queryByText(RESTORES)).toBeNull();
  });

  it("does not show it when the proposal leaves the skill in place", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v1",
        frozen: true,
        inUse: {
          version: "v1",
          name: "notes",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(10),
          usedInstead: null,
          wider: [],
        },
        waiting: [waitingChange({ version: "w-back", name: "notes" })],
      }),
    ];
    shell.addVersion("v1", { "SKILL.md": "old line\n" }, { name: "notes" });
    shell.addVersion(
      "w-back",
      { "SKILL.md": "brought back\n" },
      { name: "notes" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openDecision(user, "Review");

    expect(within(review).queryByText(RESTORES)).toBeNull();
    expect(within(review).queryByText("Removes this skill.")).toBeNull();
  });

  it("does not show it for a waiting removal", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "v1",
        frozen: true,
        inUse: {
          version: "v1",
          name: "notes",
          description: null,
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(10),
          usedInstead: null,
          wider: [],
        },
        waiting: [
          waitingChange({ version: "w-back", name: "notes", gone: true }),
        ],
      }),
    ];
    shell.addVersion("v1", { "SKILL.md": "brought back\n" }, { name: "notes" });
    goneVersion(shell, "w-back");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Review" }));
    const review = await screen.findByRole("dialog");

    expect(await within(review).findByText("Removes this skill.")).toBeTruthy();
    expect(within(review).queryByText(RESTORES)).toBeNull();
  });

  it("does not show it to a member opening View", async () => {
    mountSkillsPage(restoringProposal({ reviewer: false }), "team", "editor");
    const user = userEvent.setup();

    const review = await openDecision(user, "View");

    expect(within(review).queryByText(RESTORES)).toBeNull();
    expect(within(review).queryByRole("button", { name: "Accept" })).toBeNull();
  });
});

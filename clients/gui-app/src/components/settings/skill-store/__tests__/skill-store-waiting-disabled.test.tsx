import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  UNAVAILABLE_WHILE_WAITING,
  botRow,
  byBot,
  bySource,
  chooseSkillMode,
  environmentRow,
  expectRemoveOffForWaiting,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  openModeSelect,
  openMoreMenu,
  tooltipOf,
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

function aChangeWaiting(): ListedSkill["waiting"] {
  return [waitingChange({ version: "notes-w1", name: "notes" })];
}

/** An ordinary skill of the team, shared and in use at `version`, with `fields` overriding what a case is about. */
function notes(version: string, fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

/** The server holding `skill`, with the versions of its History and a bot to narrow it to. */
function shellOf(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.places = [
    environmentRow(ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
  ];
  for (const version of ["v1", "v2", "v3", "v4"])
    shell.addVersion(
      version,
      { "SKILL.md": `# ${version}\n` },
      { name: "notes", gone: version === "v2" },
    );
  return shell;
}

async function openNotes(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

function appliesToOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: /^Applies to/ });
}

function moreOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "More" });
}

/** Whether a control is drawn off the way a waiting change draws it: pressable for its tooltip, not natively disabled, and describing the reason at rest. */
function isOffForWaiting(control: HTMLElement): boolean {
  return (
    control.getAttribute("aria-disabled") === "true" &&
    control.getAttribute("aria-description") === UNAVAILABLE_WHILE_WAITING &&
    !control.hasAttribute("disabled")
  );
}

/** Whether a control is off the way a write on its way draws it: natively disabled, with no tooltip and no description. */
function isOffInSilence(control: HTMLElement): boolean {
  return (
    control.hasAttribute("disabled") &&
    control.getAttribute("aria-disabled") === null &&
    !control.hasAttribute("aria-description") &&
    tooltipTextNear(control) === null
  );
}

/** A server moves on to `skill` and the open page reads it. */
async function serverMovesOnTo(
  shell: SkillStoreShell,
  harness: TeamPageHarness,
  skill: ListedSkill,
): Promise<void> {
  shell.skills = [skill];
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
    });
  });
}

describe("a change that waits on an opened skill", () => {
  const WHO = [
    { who: "a reviewer", reviewer: true, role: "admin" },
    { who: "a member", reviewer: false, role: "editor" },
  ] as const;

  it.each(WHO)(
    "draws Applies to off for $who, saying why by focus and by hover, and a press opens no panel",
    async ({ reviewer, role }) => {
      const shell = shellOf(
        notes("v2", { reviewer, waiting: aChangeWaiting() }),
      );
      shell.reviewer = reviewer;
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const dialog = await openNotes(user);
      const appliesTo = appliesToOf(dialog);

      expect(isOffForWaiting(appliesTo)).toBe(true);
      expect(await tooltipOf(appliesTo)).toBe(UNAVAILABLE_WHILE_WAITING);
      await user.hover(appliesTo);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        UNAVAILABLE_WHILE_WAITING,
      );
      await user.click(appliesTo);
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
      expect(shell.writes()).toEqual([]);
    },
  );

  it.each(WHO)(
    "keeps the ⋯ button a menu trigger for $who, with Remove in its menu off, saying why",
    async ({ reviewer, role }) => {
      const shell = shellOf(
        notes("v2", { reviewer, waiting: aChangeWaiting() }),
      );
      shell.reviewer = reviewer;
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      const dialog = await openNotes(user);
      const more = moreOf(dialog);
      expect(more.hasAttribute("aria-disabled")).toBe(false);
      expect(more.getAttribute("aria-haspopup")).toBe("menu");
      expect(more.getAttribute("aria-expanded")).toBe("false");

      const menu = await openMoreMenu(user, dialog);

      expect(more.getAttribute("aria-expanded")).toBe("true");
      expect(within(menu).getAllByRole("menuitem")).toEqual([
        expectRemoveOffForWaiting(menu),
      ]);
      // The reason is the item's description and no text of its own.
      expect(screen.queryByText(UNAVAILABLE_WHILE_WAITING)).toBeNull();
      expect(shell.writes()).toEqual([]);
    },
  );

  describe("Remove in the ⋯ menu", () => {
    it("shows its tooltip when it is focused by arrow key, and a click, Enter or Space sends nothing and leaves the menu open", async () => {
      const user = userEvent.setup();
      const { shell, menu } = await openMenuOnWaitingNotes(user);
      const remove = expectRemoveOffForWaiting(menu);

      await user.keyboard("{ArrowDown}");

      expect((await screen.findByRole("tooltip")).textContent).toBe(
        UNAVAILABLE_WHILE_WAITING,
      );
      await user.keyboard("{Enter}");
      await user.keyboard(" ");
      await user.click(remove);
      expect(screen.getByRole("menu")).toBe(menu);
      expect(
        screen.queryByRole("dialog", { name: "Remove notes?" }),
      ).toBeNull();
      expect(shell.writes()).toEqual([]);
    });

    it("shows its tooltip by hover", async () => {
      const user = userEvent.setup();
      const { menu } = await openMenuOnWaitingNotes(user);

      await user.hover(expectRemoveOffForWaiting(menu));

      expect((await screen.findByRole("tooltip")).textContent).toBe(
        UNAVAILABLE_WHILE_WAITING,
      );
    });
  });
});

async function openMenuOnWaitingNotes(user: UserEvent): Promise<{
  readonly shell: SkillStoreShell;
  readonly harness: TeamPageHarness;
  readonly menu: HTMLElement;
}> {
  const shell = shellOf(notes("v2", { waiting: aChangeWaiting() }));
  const { harness } = mountSkillsPage(shell, "team", "admin");
  const dialog = await openNotes(user);
  return { shell, harness, menu: await openMoreMenu(user, dialog) };
}

/** The words of the tooltip an item has open: what its `aria-describedby` names, null while it has none. */
function openTooltipOf(item: HTMLElement): string | null {
  const tooltipId = item.getAttribute("aria-describedby");
  return tooltipId === null
    ? null
    : (document.getElementById(tooltipId)?.textContent ?? null);
}

describe("what the dropdown says of what waits", () => {
  const PROPOSAL = waitingChange({ version: "notes-w1", name: "notes" });
  const SECOND_PROPOSAL = waitingChange({
    version: "notes-w2",
    name: "notes",
    by: byBot("Release bot"),
  });
  const IN_PERSONAL = waitingChange({
    version: "notes-w3",
    name: "notes",
    environment: { kind: "user", name: "Dana" },
  });
  const UPDATE = waitingChange({
    version: "notes-u1",
    name: "notes",
    by: bySource("acme/skills"),
  });
  const IMPORTED: ListedSkill["source"] = listedSkill({
    skillId: "notes",
    source: { kind: "repo", label: "acme/skills", customized: false },
  }).source;

  it.each([
    {
      case: "nothing more while nothing waits",
      fields: { mode: "supervised", waiting: [] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "that Self-evolving puts the one change in use",
      fields: { mode: "supervised", waiting: [PROPOSAL] },
      expected: [
        "Self-evolving Agents change it at once. The change that waits is then in use.",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "so before what it says of the repository's updates",
      fields: { mode: "supervised", waiting: [PROPOSAL], source: IMPORTED },
      expected: [
        "Auto-update Always the repository's version. An agent's change waits for an admin.",
        "Supervised Nothing changes until an admin accepts it, an update from acme/skills included.",
        "Self-evolving Agents change it at once. The change that waits is then in use. An update from acme/skills waits for an admin.",
        "Frozen Agents can't change it, and no update from acme/skills arrives.",
      ],
    },
    {
      case: "nothing more while only the repository's update waits",
      fields: { mode: "supervised", waiting: [UPDATE], source: IMPORTED },
      expected: [
        "Auto-update Always the repository's version. An agent's change waits for an admin.",
        "Supervised Nothing changes until an admin accepts it, an update from acme/skills included.",
        "Self-evolving Agents change it at once. An update from acme/skills waits for an admin.",
        "Frozen Agents can't change it, and no update from acme/skills arrives.",
      ],
    },
    {
      case: "that a removal has to be decided first",
      fields: { mode: "supervised", waiting: [{ ...PROPOSAL, gone: true }] },
      expected: [
        "(off) Self-evolving Decide on what waits first.",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "that several changes have to be decided first",
      fields: { mode: "frozen", waiting: [PROPOSAL, SECOND_PROPOSAL] },
      expected: [
        "(off) Self-evolving Decide on what waits first.",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "on Self-evolving, that every other setting takes the change out of use",
      fields: { mode: "self_evolving", waiting: [PROPOSAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The change in use then stops until an admin accepts it.",
        "Frozen Agents can't change it. The change in use then stops until an admin accepts it.",
      ],
    },
    {
      case: "on Self-evolving, the same of several changes",
      fields: { mode: "self_evolving", waiting: [PROPOSAL, SECOND_PROPOSAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The changes in use then stop until an admin accepts them.",
        "Frozen Agents can't change it. The changes in use then stop until an admin accepts them.",
      ],
    },
    {
      case: "on Self-evolving, where the change is in use when that is only in a member's Personal",
      fields: { mode: "self_evolving", waiting: [IN_PERSONAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The change in use in a member's Personal then stops until an admin accepts it.",
        "Frozen Agents can't change it. The change in use in a member's Personal then stops until an admin accepts it.",
      ],
    },
    {
      case: "on Self-evolving, nothing more while only the repository's update waits",
      fields: { mode: "self_evolving", waiting: [UPDATE], source: IMPORTED },
      expected: [
        "Auto-update Always the repository's version. An agent's change waits for an admin.",
        "Supervised Nothing changes until an admin accepts it, an update from acme/skills included.",
        "Self-evolving Agents change it at once. An update from acme/skills waits for an admin.",
        "Frozen Agents can't change it, and no update from acme/skills arrives.",
      ],
    },
  ] satisfies ReadonlyArray<{
    readonly case: string;
    readonly fields: Partial<ListedSkill>;
    readonly expected: readonly string[];
  }>)("says $case", async ({ fields, expected }) => {
    mountSkillsPage(shellOf(notes("v1", fields)), "team", "admin");
    const listbox = openModeSelect(await openNotes(userEvent.setup()));

    const said = within(listbox)
      .getAllByRole("option")
      .map((option) => {
        const off = option.getAttribute("aria-disabled") === "true";
        const [name, line] = Array.from(
          option.querySelectorAll("span span span"),
          (part) => part.textContent,
        );
        return `${off ? "(off) " : ""}${name} ${line}`;
      });
    expect(said).toEqual(expected);
  });
});

describe("the dropdown while it is open", () => {
  it("turns Self-evolving off, saying why, once two changes wait", async () => {
    const skill = notes("v1", { mode: "supervised", waiting: [] });
    const shell = shellOf(skill);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const listbox = openModeSelect(await openNotes(userEvent.setup()));
    const selfEvolving = within(listbox).getByRole("option", {
      name: /^Self-evolving/,
    });
    expect(selfEvolving.getAttribute("aria-disabled")).toBeNull();

    await serverMovesOnTo(shell, harness, {
      ...skill,
      waiting: [
        waitingChange({ version: "notes-w1", name: "notes" }),
        waitingChange({
          version: "notes-w2",
          name: "notes",
          by: byBot("Release bot"),
        }),
      ],
    });

    await waitFor(() =>
      expect(selfEvolving.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(
      within(selfEvolving).getByText("Decide on what waits first."),
    ).toBeTruthy();
    expect(screen.getByRole("listbox")).toBe(listbox);
  });

  it("moves the keyboard to a value still on when the one it was on turns off", async () => {
    const skill = notes("v1", { mode: "supervised", waiting: [] });
    const shell = shellOf(skill);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const listbox = openModeSelect(await openNotes(userEvent.setup()));
    const option = (name: RegExp) =>
      within(listbox).getByRole("option", { name });
    act(() => option(/^Self-evolving/).focus());

    await serverMovesOnTo(shell, harness, {
      ...skill,
      waiting: [
        waitingChange({ version: "notes-w1", name: "notes", gone: true }),
      ],
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(option(/^Supervised/)),
    );
  });
});

describe("the pointer over an item of the ⋯ menu", () => {
  it("leaves Remove unfocused and unlit under a mouse while a change waits, and shows its tooltip", async () => {
    const user = userEvent.setup();
    const { menu } = await openMenuOnWaitingNotes(user);
    const item = within(menu).getByRole("menuitem", { name: "Remove" });

    await user.hover(item);

    expect(openTooltipOf(item)).toBe(UNAVAILABLE_WHILE_WAITING);
    expect(document.activeElement).not.toBe(item);
    expect(item.hasAttribute("data-highlighted")).toBe(false);
  });

  it("closes the tooltip on a press, keeps it closed under moves on the item, and opens it again when the pointer leaves and comes back", async () => {
    const user = userEvent.setup();
    const { menu } = await openMenuOnWaitingNotes(user);
    const remove = expectRemoveOffForWaiting(menu);
    await user.hover(remove);
    expect(openTooltipOf(remove)).toBe(UNAVAILABLE_WHILE_WAITING);

    await user.click(remove);
    expect(openTooltipOf(remove)).toBeNull();
    fireEvent.pointerMove(remove, { pointerType: "mouse", clientX: 7 });
    expect(openTooltipOf(remove)).toBeNull();

    await user.hover(menu);
    await user.hover(remove);
    expect(openTooltipOf(remove)).toBe(UNAVAILABLE_WHILE_WAITING);
    expect(document.activeElement).not.toBe(remove);
    expect(remove.hasAttribute("data-highlighted")).toBe(false);
  });

  it("is not focused by a mouse press on a waiting item, and choosing it still sends nothing and leaves the menu open", async () => {
    const user = userEvent.setup();
    const { shell, menu } = await openMenuOnWaitingNotes(user);
    const remove = expectRemoveOffForWaiting(menu);

    await user.click(remove);

    expect(document.activeElement).not.toBe(remove);
    expect(remove.hasAttribute("data-highlighted")).toBe(false);
    expect(screen.getByRole("menu")).toBe(menu);
    expect(shell.writes()).toEqual([]);
  });

  it("closes the tooltip of an item the mouse leaves when the item is not focused", async () => {
    const user = userEvent.setup();
    const { menu } = await openMenuOnWaitingNotes(user);
    const remove = expectRemoveOffForWaiting(menu);
    await user.hover(remove);
    expect(openTooltipOf(remove)).toBe(UNAVAILABLE_WHILE_WAITING);

    await user.hover(menu);

    expect(openTooltipOf(remove)).toBeNull();
  });

  it("opens no tooltip on a touch move", async () => {
    const user = userEvent.setup();
    const { menu } = await openMenuOnWaitingNotes(user);
    const remove = expectRemoveOffForWaiting(menu);

    fireEvent.pointerMove(remove, { pointerType: "touch", clientX: 7 });

    expect(openTooltipOf(remove)).toBeNull();
    expect(document.activeElement).not.toBe(remove);
  });

  it("opens the tooltip again on a mouse move once the wait has ended and started again under the same pointer", async () => {
    const user = userEvent.setup();
    const { shell, harness, menu } = await openMenuOnWaitingNotes(user);
    const removeInMenu = (): HTMLElement =>
      within(menu).getByRole("menuitem", { name: "Remove" });
    await user.hover(removeInMenu());
    expect(openTooltipOf(removeInMenu())).toBe(UNAVAILABLE_WHILE_WAITING);

    await serverMovesOnTo(shell, harness, notes("v2", {}));
    await waitFor(() => {
      expect(removeInMenu().hasAttribute("aria-disabled")).toBe(false);
    });
    await serverMovesOnTo(
      shell,
      harness,
      notes("v2", { waiting: aChangeWaiting() }),
    );
    await waitFor(() => {
      expect(removeInMenu().getAttribute("aria-disabled")).toBe("true");
    });
    expect(openTooltipOf(removeInMenu())).toBeNull();
    await user.hover(removeInMenu());

    expect(openTooltipOf(removeInMenu())).toBe(UNAVAILABLE_WHILE_WAITING);
  });

  it("does not bring a tooltip back when the menu is opened again after a press outside closed it with the tooltip open", async () => {
    const user = userEvent.setup();
    const shell = shellOf(notes("v2", { waiting: aChangeWaiting() }));
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openNotes(user);
    const menu = await openMoreMenu(user, dialog);
    await user.hover(expectRemoveOffForWaiting(menu));
    expect(
      openTooltipOf(within(menu).getByRole("menuitem", { name: "Remove" })),
    ).toBe(UNAVAILABLE_WHILE_WAITING);

    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    const reopened = await openMoreMenu(user, dialog);

    expect(
      openTooltipOf(within(reopened).getByRole("menuitem", { name: "Remove" })),
    ).toBeNull();
  });

  it("focuses and lights Remove under a mouse as before when no change waits", async () => {
    const user = userEvent.setup();
    const shell = shellOf(notes("v2", {}));
    mountSkillsPage(shell, "team", "admin");
    const menu = await openMoreMenu(user, await openNotes(user));
    const remove = within(menu).getByRole("menuitem", { name: "Remove" });

    await user.hover(remove);

    expect(document.activeElement).toBe(remove);
    expect(remove.hasAttribute("data-highlighted")).toBe(true);
  });
});

describe("History while a change waits on the skill", () => {
  /** The skill was removed at v2, brought back at v3 and edited at v4. */
  function removedThenRestored(skill: ListedSkill): SkillStoreShell {
    const shell = shellOf(skill);
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "First draft",
        at: minutesAgo(4 * 60),
      }),
      historyVersion({
        version: "v2",
        reason: "Cleaning up",
        gone: true,
        at: minutesAgo(3 * 60),
      }),
      historyVersion({
        version: "v3",
        reason: "Put it back",
        at: minutesAgo(2 * 60),
      }),
      historyVersion({
        version: "v4",
        reason: "Second draft",
        at: minutesAgo(60),
      }),
    ]);
    return shell;
  }

  async function openHistory(user: UserEvent): Promise<HTMLElement> {
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findAllByRole("listitem");
    return dialog;
  }

  const restoreThisVersion = (dialog: HTMLElement): HTMLElement | null =>
    within(dialog).queryByRole("button", { name: "Restore this version" });

  it("draws Restore this version off on an older version, saying why, and a press sends no restore; the current version and the removal have none", async () => {
    const shell = removedThenRestored(
      notes("v4", { waiting: aChangeWaiting() }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openHistory(user);

    await user.click(
      within(dialog).getByRole("button", { name: /First draft/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    expect(isOffForWaiting(restore)).toBe(true);
    expect(await tooltipOf(restore)).toBe(UNAVAILABLE_WHILE_WAITING);
    await user.click(restore);
    await user.keyboard("{Enter}");
    expect(shell.writes()).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: /Removed/ }));
    await within(dialog).findByText(/Agents stopped using it/);
    expect(restoreThisVersion(dialog)).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: /Second draft/ }),
    );
    await within(dialog).findByText("This version");
    expect(restoreThisVersion(dialog)).toBeNull();
  });
});

describe("what a waiting change leaves out of a skill because it does not apply", () => {
  it("draws no Restore this version on a reviewer's skill with nothing shared, and Applies to is off without a word", async () => {
    const shell = shellOf(
      notes("v2", { shared: null, waiting: aChangeWaiting() }),
    );
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    expect(isOffInSilence(appliesToOf(dialog))).toBe(true);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    await within(dialog).findByText("This version");
    expect(
      within(dialog).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();
  });
});

describe("a control that is off for a reason other than a waiting change", () => {
  it("is natively disabled with no tooltip while a write is on its way: Applies to, Restore this version and Remove in the ⋯ menu", async () => {
    const shell = shellOf(notes("v3", {}));
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "First draft",
        at: minutesAgo(120),
      }),
      historyVersion({
        version: "v3",
        reason: "Second draft",
        at: minutesAgo(60),
      }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", { name: /First draft/ }),
    );
    const restore = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    expect(restore.hasAttribute("disabled")).toBe(false);
    const finishWrite = shell.hold("write");

    chooseSkillMode(dialog, "frozen");

    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    expect(isOffInSilence(appliesToOf(dialog))).toBe(true);
    expect(isOffInSilence(restore)).toBe(true);
    const remove = within(await openMoreMenu(user, dialog)).getByRole(
      "menuitem",
      { name: "Remove" },
    );
    expect(remove.hasAttribute("data-disabled")).toBe(true);
    expect(remove.hasAttribute("aria-description")).toBe(false);
    expect(remove.hasAttribute("aria-describedby")).toBe(false);
    expect(tooltipTextNear(remove)).toBeNull();
    finishWrite();
  });
});

describe("a change that starts waiting while the person is answering something", () => {
  /** The skill, with a bot to narrow it to, opened on its Applies to panel. */
  async function openPanel(user: UserEvent): Promise<{
    readonly shell: SkillStoreShell;
    readonly harness: TeamPageHarness;
    readonly dialog: HTMLElement;
    readonly panel: HTMLElement;
  }> {
    const shell = shellOf(notes("v2", {}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const dialog = await openNotes(user);
    await user.click(appliesToOf(dialog));
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    return { shell, harness, dialog, panel };
  }

  const waitingNotes = (): ListedSkill =>
    notes("v2", { waiting: aChangeWaiting() });

  it("closes the Applies to panel", async () => {
    const user = userEvent.setup();
    const { shell, harness, dialog } = await openPanel(user);

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Applies to" })).toBeNull();
    });
    expect(isOffForWaiting(appliesToOf(dialog))).toBe(true);
    expect(shell.writes()).toEqual([]);
  });

  it("closes the question Narrow notes? and sends nothing", async () => {
    const user = userEvent.setup();
    const { shell, harness, panel } = await openPanel(user);
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    await screen.findByRole("dialog", { name: "Narrow notes?" });

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Narrow notes?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
  });

  it("closes the question Remove notes? and sends nothing", async () => {
    const shell = shellOf(notes("v2", {}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(moreOf(dialog));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await screen.findByRole("dialog", { name: "Remove notes?" });

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Remove notes?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
    expectRemoveOffForWaiting(await openMoreMenu(user, dialog));
  });

  it("keeps the ⋯ menu open, and turns Remove in it off, saying why", async () => {
    const shell = shellOf(notes("v2", {}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const menu = await openMoreMenu(user, await openNotes(user));
    const remove = within(menu).getByRole("menuitem", { name: "Remove" });
    expect(remove.hasAttribute("aria-disabled")).toBe(false);
    expect(remove.hasAttribute("data-disabled")).toBe(false);

    await serverMovesOnTo(shell, harness, waitingNotes());

    await waitFor(() => {
      expect(
        within(menu)
          .getByRole("menuitem", { name: "Remove" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });
    expect(screen.getByRole("menu")).toBe(menu);
    expectRemoveOffForWaiting(menu);
    expect(shell.writes()).toEqual([]);
  });
});

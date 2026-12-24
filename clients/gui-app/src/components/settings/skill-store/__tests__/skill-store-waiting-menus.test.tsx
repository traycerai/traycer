import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  UNAVAILABLE_WHILE_WAITING,
  byBot,
  bySource,
  expectRemoveOffForWaiting,
  listedSkill,
  minutesAgo,
  modeSelectOf,
  mountSkillsPage,
  openModeSelect,
  openMoreMenu,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";
import {
  aChangeWaiting,
  notes,
  shellOf,
  openNotes,
  serverMovesOnTo,
  openMenuOnWaitingNotes,
} from "./skill-store-waiting-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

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
        "Review",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "that several changes have to be decided first",
      fields: { mode: "frozen", waiting: [PROPOSAL, SECOND_PROPOSAL] },
      expected: [
        "(off) Self-evolving Decide on what waits first.",
        "Review",
        "Supervised Nothing changes until an admin accepts it.",
        "Frozen Agents can't change it.",
      ],
    },
    {
      case: "on Self-evolving, that every other setting takes the change out of use",
      fields: { mode: "self_evolving", waiting: [PROPOSAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The change in use then stops and waits.",
        "Frozen Agents can't change it. The change in use then stops and waits.",
      ],
    },
    {
      case: "on Self-evolving, the same of several changes",
      fields: { mode: "self_evolving", waiting: [PROPOSAL, SECOND_PROPOSAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The changes in use then stop and wait.",
        "Frozen Agents can't change it. The changes in use then stop and wait.",
      ],
    },
    {
      case: "on Self-evolving, where the change is in use when that is only in a member's Personal",
      fields: { mode: "self_evolving", waiting: [IN_PERSONAL] },
      expected: [
        "Self-evolving Agents change it at once.",
        "Supervised Nothing changes until an admin accepts it. The change in use in a member's Personal then stops and waits.",
        "Frozen Agents can't change it. The change in use in a member's Personal then stops and waits.",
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
        if (option.textContent === "Review") return "Review";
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
  it("turns Self-evolving off, saying why, with Review beside it, once two changes wait, and back once they are decided elsewhere", async () => {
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
    expect(
      within(listbox).getByRole("option", { name: "Review" }),
    ).toBeTruthy();
    expect(screen.getByRole("listbox")).toBe(listbox);

    await serverMovesOnTo(shell, harness, skill);

    await waitFor(() =>
      expect(selfEvolving.getAttribute("aria-disabled")).toBeNull(),
    );
    expect(
      within(listbox).queryByRole("option", { name: "Review" }),
    ).toBeNull();
  });

  it("opens the review of the first change that waits from Review, and nothing from an r typed on the shut dropdown", async () => {
    // The first is the older one, so it is not the newest that opens.
    const skill = notes("v1", {
      mode: "supervised",
      waiting: [
        waitingChange({
          version: "notes-w1",
          name: "notes",
          at: minutesAgo(40),
        }),
        waitingChange({
          version: "notes-w2",
          name: "notes",
          by: byBot("Release bot"),
          at: minutesAgo(10),
        }),
      ],
    });
    const shell = shellOf(skill);
    for (const version of ["notes-w1", "notes-w2"])
      shell.addVersion(version, { "SKILL.md": `${version}\n` }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    modeSelectOf(dialog).focus();
    await user.keyboard("r");
    expect(screen.queryByRole("button", { name: /^Accept/ })).toBeNull();

    const listbox = openModeSelect(dialog);
    const review = within(listbox).getByRole("option", { name: "Review" });
    fireEvent.focus(review);
    fireEvent.keyDown(review, { key: "Enter" });

    expect(
      await screen.findByRole("button", { name: "Accept Scribe's" }),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([]);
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

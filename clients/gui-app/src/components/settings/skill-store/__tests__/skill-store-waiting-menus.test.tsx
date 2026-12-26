import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  byBot,
  bySource,
  listedSkill,
  minutesAgo,
  modeSelectOf,
  mountSkillsPage,
  openModeSelect,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";
import {
  notes,
  shellOf,
  openNotes,
  serverMovesOnTo,
} from "./skill-store-waiting-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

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
      case: "that a deletion has to be decided first",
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

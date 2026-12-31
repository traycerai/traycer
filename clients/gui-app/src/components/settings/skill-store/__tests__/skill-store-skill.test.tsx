import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  byAgent,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  searchBoxText,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  whoGetsItButtonName,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const SKILL_MD = [
  "---",
  "name: notes",
  "description: Keeps the notes.",
  "allowed-tools: Read, Grep",
  "---",
  "# Writing notes",
  "Short sentences only.",
  "",
].join("\n");

/** The front matter exactly as `SKILL_MD` writes it, `---` lines included. */
const SKILL_MD_FRONT_MATTER = [
  "---",
  "name: notes",
  "description: Keeps the notes.",
  "allowed-tools: Read, Grep",
  "---",
].join("\n");

/** Long and on two lines, as a description that "gets missed" when it is cut. */
const LONG_DESCRIPTION = [
  "Use this when taking notes in a meeting, a review or a call, and when the notes must be shared with people who were not there.",
  "Keep sentences short, name an owner for every action, and never rewrite what someone else said.",
].join("\n");

/** A text with line breaks as the page shows it, not with its whitespace collapsed. */
const asWritten = { normalizer: (text: string): string => text };

/** The notes skill, `version` in use. */
function notesAt(version: string): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: LONG_DESCRIPTION,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
  });
}

function shellWithFiles(
  files: Readonly<Record<string, string>>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [notesAt("v1")];
  shell.addVersion("v1", files, {});
  shell.histories.set("notes", [historyVersion({ version: "v1" })]);
  return shell;
}

describe("one skill", () => {
  it("shows its name, who gets it and a Close that returns to the list as it was", async () => {
    mountSkillsPage(shellWithFiles({ "SKILL.md": SKILL_MD }), "team", "admin");
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "not",
    );

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    expect(within(dialog).getByText("All of Acme")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(searchBoxText()).toBe("not");
  });

  it("closes on Escape", async () => {
    mountSkillsPage(shellWithFiles({ "SKILL.md": SKILL_MD }), "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each<{ readonly kind: string; readonly fields: Partial<ListedSkill> }>([
    { kind: "made here", fields: {} },
    {
      kind: "imported",
      fields: { source: { kind: "repo", label: "acme/skills" } },
    },
    {
      kind: "of a followed repository",
      fields: {
        mode: "auto_update",
        source: { kind: "repo", label: "acme/skills", home: "git" },
      },
    },
  ])(
    "shows, for a skill $kind, its name, Who gets it, the setting, Close and both tabs, with no description under the name",
    async ({ fields }) => {
      const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
      shell.skills = [{ ...notesAt("v1"), ...fields }];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      await user.click(await findListRow("notes"));
      const dialog = await screen.findByRole("dialog", { name: "notes" });
      await within(dialog).findByText("Short sentences only.");

      within(dialog).getByRole("heading", { name: "notes" });
      within(dialog).getByRole("button", { name: whoGetsItButtonName() });
      modeSelectOf(dialog);
      within(dialog).getByRole("button", { name: "Close" });
      within(dialog).getByRole("tab", { name: "Skill" });
      within(dialog).getByRole("tab", { name: "History" });
      expect(
        within(dialog).queryByText(LONG_DESCRIPTION, asWritten),
      ).toBeNull();
    },
  );

  it("opens on its Skill tab at SKILL.md, shown as its front matter between the --- lines with any other metadata, then the formatted body", async () => {
    mountSkillsPage(
      shellWithFiles({ "SKILL.md": SKILL_MD, "extra.txt": "side notes\n" }),
      "team",
      "admin",
    );
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog)
        .getByRole("tab", { name: "Skill" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      await within(dialog).findByRole("heading", { name: "Writing notes" }),
    ).toBeTruthy();
    expect(within(dialog).getByText("Short sentences only.")).toBeTruthy();
    const frontMatter = within(dialog).getByText(
      SKILL_MD_FRONT_MATTER,
      asWritten,
    );
    expect(
      frontMatter.compareDocumentPosition(
        within(dialog).getByRole("heading", { name: "Writing notes" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("lists the files as a nested tree with SKILL.md first, a file inside a folder under that folder, and shows a nested file when it is chosen", async () => {
    mountSkillsPage(
      shellWithFiles({
        "a-notes.txt": "side notes\n",
        "SKILL.md": SKILL_MD,
        "references/guide.md": "The guide.\n",
        "references/deep/more.txt": "Deeper text\n",
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    const [tree] = await within(dialog).findAllByRole("list");
    expect(
      within(tree)
        .getAllByRole("button")
        .map((file) => file.textContent),
    ).toEqual(["SKILL.md", "a-notes.txt", "guide.md", "more.txt"]);
    const references = within(tree).getByText("references").closest("li");
    if (references === null)
      throw new Error("no row for the references folder");
    expect(
      within(references)
        .getAllByRole("button")
        .map((file) => file.textContent),
    ).toEqual(["guide.md", "more.txt"]);
    const deep = within(references).getByText("deep").closest("li");
    if (deep === null) throw new Error("no row for the deep folder");
    expect(
      within(deep)
        .getAllByRole("button")
        .map((file) => file.textContent),
    ).toEqual(["more.txt"]);
    expect(
      within(tree)
        .getByRole("button", { name: "SKILL.md" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(within(deep).getByRole("button", { name: "more.txt" }));

    expect(await within(dialog).findByText("Deeper text")).toBeTruthy();
    expect(
      within(dialog).queryByRole("heading", { name: "Writing notes" }),
    ).toBeNull();
  });

  it("shows another file when it is chosen", async () => {
    mountSkillsPage(
      shellWithFiles({ "SKILL.md": SKILL_MD, "extra.txt": "side notes\n" }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "extra.txt" }),
    );

    expect(await within(dialog).findByText("side notes")).toBeTruthy();
    expect(
      within(dialog).queryByRole("heading", { name: "Writing notes" }),
    ).toBeNull();
  });

  it("has a chosen file's text as a stop for Tab after the files, under the file's name", async () => {
    mountSkillsPage(
      shellWithFiles({ "SKILL.md": SKILL_MD, "extra.txt": "side notes\n" }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "extra.txt" }),
    );
    const text = await within(dialog).findByText("side notes");

    await user.tab();

    const stop = within(dialog).getByRole("region", { name: "extra.txt" });
    expect(document.activeElement).toBe(stop);
    expect(stop.contains(text)).toBe(true);
  });

  it("keeps the chosen file when a newer version in use is read", async () => {
    const shell = shellWithFiles({
      "SKILL.md": SKILL_MD,
      "extra.txt": "side notes\n",
    });
    shell.addVersion(
      "v2",
      { "SKILL.md": SKILL_MD, "extra.txt": "newer side notes\n" },
      {},
    );
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "extra.txt" }),
    );
    expect(await within(dialog).findByText("side notes")).toBeTruthy();

    shell.skills = [notesAt("v2")];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(await within(dialog).findByText("newer side notes")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "extra.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("does not read the version again on returning from History", async () => {
    const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Short sentences only.");
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findByRole("button", { name: /Current/ });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const reads = shell.callsTo("version").length;

    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));
    await within(dialog).findByText("Short sentences only.");
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(shell.callsTo("version")).toHaveLength(reads);
  });

  it("says there is no preview for a file that is not text, instead of showing it", async () => {
    mountSkillsPage(
      shellWithFiles({
        "SKILL.md": SKILL_MD,
        "logo.bin": "\u0000\u0001\u0002",
      }),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "logo.bin" }),
    );

    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
  });

  it("says a waiting deletion wants to delete it", async () => {
    const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
    shell.skills = [
      {
        ...shell.skills[0],
        waiting: [
          waitingChange({
            version: "w1",
            name: "notes",
            gone: true,
            // A worker of Scribe's, shown as Scribe.
            by: byAgent({}),
          }),
        ],
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog).getByText("Scribe wants to delete this."),
    ).toBeTruthy();
  });

  it("shows a person who cannot decide the skill's files, and the setting as it stands but not theirs to change", async () => {
    const shell = shellWithFiles({ "SKILL.md": SKILL_MD });
    shell.skills = [
      { ...shell.skills[0], reviewer: false, mode: "supervised" },
    ];
    mountSkillsPage(shell, "team", "viewer");
    const user = userEvent.setup();

    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(
      await within(dialog).findByRole("heading", { name: "Writing notes" }),
    ).toBeTruthy();
    const select = modeSelectOf(dialog);
    expect(modeLabelOf(dialog)).toBe("Supervised");
    expect(select.hasAttribute("disabled")).toBe(true);
  });
});

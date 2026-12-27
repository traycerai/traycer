/**
 * The list that folds out of the card of skills attached to a message: what each
 * row says and opens, what a search and a decision made elsewhere leave of it,
 * and that none of this changes what is sent but a tick.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  plainUserMessage,
  render,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  branchSkillSource,
  importedSkill,
} from "@/components/settings/skill-store/__tests__/skill-repository-import-test-support";
import {
  bySource,
  diffLines,
  listedSkill,
  unmountSkillsPage,
  waitingChange,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import {
  REVIEW,
  SENTENCE,
  agentText,
  card,
  expectCard,
  listedFor,
  mountBoxOn,
  openList,
  queryList,
  shellFor,
  toReview,
  withAttached,
} from "./composer-skill-review-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } =
    await import("@/components/settings/skill-store/__tests__/diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const UNREAD = "Couldn't read this change.";
const ALL_THREE =
  "Skills to review in Acme: deploy (new skill), triage (change), review-rules (2 changes).";

function rowOf(list: HTMLElement, name: string): HTMLElement {
  const row = within(list)
    .getByRole("checkbox", { name })
    .closest<HTMLElement>("li");
  if (row === null) throw new Error(`no row of ${name}`);
  return row;
}

/** Opens what waits on `name`, under its row. */
function toggleOf(list: HTMLElement, name: string): HTMLElement {
  return within(rowOf(list, name)).getByRole("button", { expanded: false });
}

/** The same of one that is open, which folds it in again. */
function openedToggleOf(list: HTMLElement, name: string): HTMLElement {
  return within(rowOf(list, name)).getByRole("button", { expanded: true });
}

function selectedSaid(list: HTMLElement): string {
  return within(list).getAllByRole("status")[0].textContent;
}

function askedSaid(list: HTMLElement, changes: string): HTMLElement {
  return within(list).getByText(
    `Send asks an agent to go through ${changes}. You approve or decline later.`,
  );
}

describe("the list of the skills attached to a message", () => {
  it("has them in the order they were attached, all ticked, with what waits at once, and who asked and how old once the list is read", async () => {
    const shell = shellFor(REVIEW);
    // The store's own order is not the list's.
    shell.skills = shell.skills.toReversed();
    const release = shell.hold("list");
    await mountBoxOn(shell, withAttached(REVIEW), false);
    const user = userEvent.setup();

    const list = await openList(user);
    const rows = () => within(list).getAllByRole("listitem");

    expect(rows().map((row) => row.textContent)).toEqual([
      "deployNew skill",
      "triageChange",
      "review-rules2 changes",
    ]);
    expect(
      within(list).getAllByRole("checkbox", { checked: true }),
    ).toHaveLength(3);
    expect(selectedSaid(list)).toBe("3 selected");
    expect(askedSaid(list, "4 changes")).toBeTruthy();

    release();

    await within(list).findByText("Scribe, Linter");
    const [deploy, triage, rules] = rows();
    for (const [row, age] of [
      [deploy, "10m"],
      [triage, "10m"],
      [rules, "10m"],
    ] as const)
      expect(within(row).getByText(age)).toBeTruthy();
    expect(within(deploy).getAllByText("Scribe").length).toBeGreaterThan(0);
    expect(within(rules).getByText("+1")).toBeTruthy();
  });

  it("finds a skill by its name and by who asked, and keeps what is ticked while a search hides it", async () => {
    await mountBoxOn(shellFor(REVIEW), withAttached(REVIEW), false);
    const user = userEvent.setup();
    const list = await openList(user);
    await within(list).findByText("Scribe, Linter");
    const search = within(list).getByRole("searchbox", {
      name: "Search these skills",
    });
    const names = () =>
      within(list)
        .queryAllByRole("checkbox")
        .map((box) => box.ariaLabel);
    await user.click(within(list).getByRole("checkbox", { name: "triage" }));

    await user.type(search, "lint");
    expect(names()).toEqual(["review-rules"]);
    expect(selectedSaid(list)).toBe("2 selected");
    await user.clear(search);
    await user.type(search, "DEPL");
    expect(names()).toEqual(["deploy"]);
    await user.clear(search);
    await user.type(search, "no such thing");
    expect(names()).toEqual([]);
    expect(within(list).getByText("Nothing matches.")).toBeTruthy();
    expect(askedSaid(list, "3 changes")).toBeTruthy();

    await user.clear(search);
    expect(
      within(list).getByRole("checkbox", { name: "triage", checked: false }),
    ).toBeTruthy();
    expectCard("2 skills to review", "Acme · 3 changes");
  });

  it("opens below a row what would change, as the review shows it: a new skill's files, a change compared, several each under its author", async () => {
    const review = {
      ...REVIEW,
      skills: [...REVIEW.skills, toReview("notes", "3 changes")],
    };
    const shell = shellFor(review);
    for (const [version, text] of [
      ["deploy-w1", "# Deploying"],
      ["triage-v1", "old triage"],
      ["triage-w1", "new triage"],
      ["review-rules-v1", "shared rules"],
      ["review-rules-w1", "newer rules"],
      ["review-rules-w2", "older rules"],
      ["notes-v1", "shared notes"],
      ["notes-w1", "first notes"],
      ["notes-w2", "second notes"],
      ["notes-w3", "third notes"],
    ])
      shell.addVersion(version, { "SKILL.md": `${text}\n` }, {});
    await mountBoxOn(shell, withAttached(review), false);
    const user = userEvent.setup();
    const list = await openList(user);
    await within(list).findByText("Scribe, Linter");

    // A new skill is read, not compared.
    await user.click(toggleOf(list, "deploy"));
    const deploy = rowOf(list, "deploy");
    expect(
      await within(deploy).findByRole("heading", { name: "Deploying" }),
    ).toBeTruthy();
    expect(within(deploy).getByText("Why: Tightened the steps.")).toBeTruthy();
    expect(
      within(deploy).getByText(
        "Agents in Acme already use it. Declining takes it away from them.",
      ),
    ).toBeTruthy();
    expect(within(deploy).queryByTestId("diff-patch")).toBeNull();
    await user.click(within(deploy).getByRole("button", { expanded: true }));
    expect(within(deploy).queryByText("Why: Tightened the steps.")).toBeNull();

    await user.click(toggleOf(list, "triage"));
    await within(rowOf(list, "triage")).findByTestId("diff-patch");
    expect(diffLines()).toEqual({
      removed: ["old triage"],
      added: ["new triage"],
    });
    await user.click(
      within(rowOf(list, "triage")).getByRole("button", { expanded: true }),
    );

    await user.click(toggleOf(list, "review-rules"));
    const rules = rowOf(list, "review-rules");
    await waitFor(() =>
      expect(within(rules).getAllByTestId("diff-patch")).toHaveLength(2),
    );
    expect(
      within(rules)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["ScribeScribe· 10m", "LinterLinter· 20m"]);
    expect(
      within(rules).getByText("The agent goes through both. You choose one."),
    ).toBeTruthy();
    // Nothing is declined here, so each says for itself that it is in use.
    expect(
      within(rules).getAllByText(/^Agents in Acme already use/),
    ).toHaveLength(2);

    await user.click(toggleOf(list, "notes"));
    expect(
      await within(rowOf(list, "notes")).findByText(
        "The agent goes through all 3. You choose one.",
      ),
    ).toBeTruthy();
  });

  it("shows the skill's files under what a change of who gets it alone says", async () => {
    const files = { "SKILL.md": "Sort them by hand.\n" };
    const shell = shellFor(REVIEW);
    shell.addVersion("triage-v1", files, {});
    shell.addVersion("triage-w1", files, {
      places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
    });
    await mountBoxOn(shell, withAttached(REVIEW), false);
    const user = userEvent.setup();
    const list = await openList(user);
    await within(list).findByText("Scribe, Linter");

    await user.click(toggleOf(list, "triage"));

    const row = rowOf(list, "triage");
    expect(
      await within(row).findByText("Moves it from All of Acme to Only Scribe."),
    ).toBeTruthy();
    expect(await within(row).findByText("Sort them by hand.")).toBeTruthy();
    expect(within(row).queryByTestId("diff-patch")).toBeNull();
  });

  it("compares an update with the edits it would replace, and with what the repository had before it", async () => {
    const shell = shellFor(REVIEW);
    shell.skills = shell.skills.map((skill) =>
      skill.skillId === "triage"
        ? importedSkill({
            skillId: "triage",
            name: "triage",
            version: "triage-v1",
            mode: "supervised",
            customized: true,
            source: branchSkillSource("settled"),
            waiting: [
              waitingChange({
                version: "triage-w1",
                name: "triage",
                by: bySource("acme/skills"),
                reason: "",
              }),
            ],
          })
        : skill,
    );
    for (const [version, text] of [
      ["settled", "their old line"],
      ["triage-v1", "our edit"],
      ["triage-w1", "their new line"],
    ])
      shell.addVersion(version, { "SKILL.md": `${text}\n` }, {});
    await mountBoxOn(shell, withAttached(REVIEW), false);
    const user = userEvent.setup();
    const list = await openList(user);
    await within(list).findAllByText("acme/skills");
    await user.click(toggleOf(list, "triage"));
    const compare = await within(rowOf(list, "triage")).findByRole("group", {
      name: "Compare",
    });
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our edit"],
        added: ["their new line"],
      });
    });

    await user.click(
      within(compare).getByRole("button", { name: "Their changes" }),
    );

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["their old line"],
        added: ["their new line"],
      });
    });
  });

  it("says that a change can't be read, with Retry, and keeps the rows and what is sent where the list can't be read", async () => {
    const shell = shellFor(REVIEW);
    shell.addVersion("triage-v1", { "SKILL.md": "old triage\n" }, {});
    shell.addVersion("triage-w1", { "SKILL.md": "new triage\n" }, {});
    shell.failingVersions.set("triage-w1", { kind: "no_response" });
    await mountBoxOn(shell, withAttached(REVIEW), false);
    const user = userEvent.setup();
    let list = await openList(user);
    await within(list).findByText("Scribe, Linter");
    await user.click(toggleOf(list, "triage"));
    expect(await within(rowOf(list, "triage")).findByText(UNREAD)).toBeTruthy();
    shell.failingVersions.delete("triage-w1");
    await user.click(
      within(rowOf(list, "triage")).getByRole("button", { name: "Retry" }),
    );
    await within(rowOf(list, "triage")).findByTestId("diff-patch");
    expect(document.activeElement).toBe(openedToggleOf(list, "triage"));
    unmountSkillsPage();

    shell.failing.set("list", { kind: "no_response" });
    const box = await mountBoxOn(shell, withAttached(REVIEW), false);
    list = await openList(user);
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["deployNew skill", "triageChange", "review-rules2 changes"]);
    await user.click(toggleOf(list, "triage"));
    expect(await within(rowOf(list, "triage")).findByText(UNREAD)).toBeTruthy();
    expect(agentText(box.handle)).toBe(`${SENTENCE}\n\n${ALL_THREE}`);
    shell.failing.delete("list");
    await user.click(
      within(rowOf(list, "triage")).getByRole("button", { name: "Retry" }),
    );
    await within(rowOf(list, "triage")).findByTestId("diff-patch");
    expect(document.activeElement).toBe(openedToggleOf(list, "triage"));
    expect(within(list).getByText("Scribe, Linter")).toBeTruthy();
  });

  it("says No longer waiting of one settled since, which counts nowhere and can't be ticked or opened, while what is sent stays", async () => {
    const shell = shellFor(REVIEW);
    const [deploy, triage, rules] = REVIEW.skills.map(listedFor);
    shell.skills = [deploy, { ...triage, waiting: [] }, rules];
    const box = await mountBoxOn(shell, withAttached(REVIEW), false);
    const user = userEvent.setup();
    const list = await openList(user);
    const settled = (name: string) => {
      const row = rowOf(list, name);
      expect(within(row).getByText("No longer waiting")).toBeTruthy();
      const tick = within(row).getByRole("checkbox", { name });
      expect(tick.getAttribute("aria-checked")).toBe("false");
      expect(tick.hasAttribute("disabled")).toBe(true);
      expect(within(row).queryByRole("button")).toBeNull();
    };

    await within(list).findByText("No longer waiting");
    settled("triage");
    expectCard("2 skills to review", "Acme · 3 changes");
    expect(selectedSaid(list)).toBe("2 selected");
    expect(askedSaid(list, "3 changes")).toBeTruthy();
    expect(agentText(box.handle)).toBe(`${SENTENCE}\n\n${ALL_THREE}`);

    // Decided while the list is open.
    shell.skills = [listedSkill({ skillId: "deploy" }), shell.skills[1], rules];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expectCard("1 skill to review", "Acme · 2 changes"));
    settled("deploy");
    expect(selectedSaid(list)).toBe("1 selected");
    expect(askedSaid(list, "2 changes")).toBeTruthy();
    expect(agentText(box.handle)).toBe(`${SENTENCE}\n\n${ALL_THREE}`);
  });

  it("folds in at another press, Escape and a press outside, with the keyboard back on the card", async () => {
    await mountBoxOn(shellFor(REVIEW), withAttached(REVIEW), false);
    const user = userEvent.setup();

    for (const foldIn of [
      () => user.click(card()),
      () => user.keyboard("{Escape}"),
      () => user.click(document.body),
    ]) {
      await openList(user);
      await foldIn();
      await waitFor(() => expect(queryList()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(card()));
    }
  });

  it("leaves the names in the sent message, as words", async () => {
    const message = {
      ...plainUserMessage("Sent."),
      structuredContent: withAttached(REVIEW),
    };
    render(<UserMessageBody actions={null} message={message} />);

    expect((await screen.findAllByText(ALL_THREE)).length).toBeGreaterThan(0);
  });
});

import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  byBot,
  deletedSkill,
  findListRow,
  historyVersion,
  listedSkill,
  mountSidebarCount,
  mountSkillsPage,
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

function skillWaiting(
  skillId: string,
  waiting: number,
  reviewer: boolean,
): ListedSkill {
  return listedSkill({
    skillId,
    reviewer,
    waiting: Array.from({ length: waiting }, (_, index) =>
      waitingChange({ version: `${skillId}-w${String(index)}`, name: skillId }),
    ),
  });
}

describe("the sidebar's number beside Skills", () => {
  it("counts the changes waiting on skills this person reviews, and none on skills they do not", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillWaiting("mine-a", 2, true),
      skillWaiting("mine-b", 1, true),
      skillWaiting("not-mine", 4, false),
    ];

    mountSidebarCount(shell);

    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
  });

  it("shows no number to a person who reviews none of what waits", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillWaiting("not-mine", 4, false)];

    mountSidebarCount(shell);

    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(1);
    });
    expect(screen.queryByText("waiting")).toBeNull();
  });

  it("shows no number when nothing waits, and takes it away when the last change is settled elsewhere", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillWaiting("mine", 1, true)];
    mountSidebarCount(shell);
    expect(await screen.findByText("1")).toBeTruthy();

    shell.skills = [skillWaiting("mine", 0, true)];
    fireEvent(window, new Event("focus"));

    await waitFor(() => {
      expect(screen.queryByText("waiting")).toBeNull();
    });
  });
});

describe("every word on the page", () => {
  /** What a person can read in what is on screen: its text and the names of its controls. */
  function wordsOnScreen(): string {
    const names = Array.from(document.querySelectorAll("[aria-label]")).map(
      (element) => element.getAttribute("aria-label") ?? "",
    );
    return [document.body.textContent, ...names].join("\n");
  }

  it("never says environment, binding or placeholder, in the list, a skill, its history, a review, Deleted or a failure", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        frozen: true,
        waiting: [
          waitingChange({ version: "w1", name: "notes", by: byBot("Scribe") }),
          waitingChange({ version: "w2", name: "notes" }),
        ],
      }),
      {
        skillId: "fresh",
        owner: { kind: "team", name: "Acme" },
        frozen: true,
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "fresh" })],
      },
    ];
    shell.deleted = [deletedSkill({ skillId: "gone", restore: "g-v1" })];
    for (const version of ["notes-v1", "w1", "w2", "w-new"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    shell.histories.set("notes", [historyVersion({ version: "notes-v1" })]);
    shell.onWrite = () => ({ status: 500, body: { code: "x" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const seen: string[] = [];

    seen.push(wordsOnScreen());
    await user.click(await findListRow("notes"));
    let dialog = await screen.findByRole("dialog");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findByText("Current");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(
      (await screen.findAllByRole("button", { name: "Review" }))[0],
    );
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Proposed");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Accept" }));
    await screen.findByText("Couldn't accept the change.");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    await screen.findByText("gone");
    seen.push(wordsOnScreen());

    for (const words of seen) {
      expect(words).not.toMatch(/environment|binding|placeholder/i);
    }
  });
});

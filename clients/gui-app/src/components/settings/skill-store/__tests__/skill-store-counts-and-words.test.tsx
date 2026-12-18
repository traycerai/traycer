import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  byBot,
  closeModeSelect,
  deletedSkill,
  findListRow,
  historyVersion,
  listedSkill,
  mountSidebarCount,
  mountSkillsPage,
  openModeSelect,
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

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

/** The reader of the changes waiting reads every environment again once its last round is this old. */
const THREE_MINUTES_MS = 3 * 60 * 1000;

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
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine-a", 2, true),
      skillWaiting("mine-b", 1, true),
      skillWaiting("not-mine", 4, false),
    ]);

    mountSidebarCount(shell);

    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
  });

  it("counts only the active environment's waiting changes (and none on a Local pick)", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("own-notes", 2, true),
    ]);
    shell.skillsIn.set(ENVIRONMENT_ID, [skillWaiting("team-notes", 1, true)]);

    mountSidebarCount(shell);

    const count = await screen.findByTestId("settings-skills-waiting-count");
    expect(count.textContent).toBe("2 waiting");
    expect(tooltipTextNear(count)).toBe("Changes waiting for you to decide.");

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("settings-skills-waiting-count").textContent,
      ).toBe("1 waiting");
    });

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "host-local",
        hostName: "Local Mac",
      });
    });
    expect(screen.queryByTestId("settings-skills-waiting-count")).toBeNull();
  });

  it("shows no number to a person who reviews none of what waits", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillWaiting("not-mine", 4, false)];

    const harness = mountSidebarCount(shell);

    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByText("waiting")).toBeNull();
  });

  it("takes the number away when the last change is settled elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const shell = new SkillStoreShell();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine", 1, true),
    ]);
    mountSidebarCount(shell);
    expect(await screen.findByText("1")).toBeTruthy();

    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine", 0, true),
    ]);
    await vi.advanceTimersByTimeAsync(THREE_MINUTES_MS + 1_000);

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

  /** The Review button on the first line of Needs approval that names `name`. */
  async function reviewButtonOf(name: string): Promise<HTMLElement> {
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const [skill] = within(strip).getAllByRole("button", { name });
    const line = skill.parentElement?.parentElement;
    if (!(line instanceof HTMLElement))
      throw new Error(`No Needs approval line for ${name}`);
    return within(line).getByRole("button", { name: "Review" });
  }

  it("never says environment, binding, placeholder, or the action verbs Freeze/Unfreeze/Unfrozen, in the list, a skill, its setting menu, its history, a review, Deleted or a failure", async () => {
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
    openModeSelect(dialog);
    seen.push(wordsOnScreen());
    closeModeSelect();
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findByText("Current");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(await reviewButtonOf("notes"));
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Proposed");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Accept" }));
    await screen.findByText("Couldn't accept the change.");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(await reviewButtonOf("fresh"));
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Once accepted");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    await screen.findByText("gone");
    seen.push(wordsOnScreen());

    for (const words of seen) {
      expect(words).not.toMatch(/environment|binding|placeholder/i);
      expect(words).not.toMatch(/\b(?:freeze|unfreeze|unfrozen)\b/i);
    }
  });
});

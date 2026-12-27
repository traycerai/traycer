import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RELEASE_BOT,
  ROADMAP,
  pickedChoices,
  rowsIn,
  shellWithSkill,
  teamSkill,
} from "./skill-store-applies-to-test-support";
import {
  SkillStoreShell,
  byBot,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  openNeedsApproval,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  whoChoice,
  whoGetsItButtonName,
  PICKER_NAME,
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

const TEXT = "---\nname: pr-review\ndescription: Reviews.\n---\nRead it.\n";

const RELEASE_TASK: Place = {
  kind: "factory",
  taskId: RELEASE_BOT.taskId,
  name: RELEASE_BOT.taskName,
  taskKind: "factory",
  appearance: null,
};

/** A task the reviewer may not open. */
const HIDDEN_TASK: Place = {
  kind: "factory",
  taskId: "task-hidden",
  name: null,
  taskKind: "factory",
  appearance: null,
};

/** A new skill that waits as each of `asked`, which names the places it asks for. */
function shellAsking(
  asked: readonly { readonly version: string; readonly places: Place[] }[],
  reviewer: boolean,
): SkillStoreShell {
  const shell = shellWithSkill(
    teamSkill({
      skillId: "pr-review",
      mode: "supervised",
      reviewer,
      shared: null,
      inUse: null,
      waiting: asked.map(({ version }, index) =>
        waitingChange({
          version,
          name: "pr-review",
          by: byBot(`Bot ${String(index + 1)}`),
          at: minutesAgo(60 - index),
        }),
      ),
    }),
  );
  shell.reviewer = reviewer;
  for (const { version, places } of asked)
    shell.addVersion(
      version,
      { "SKILL.md": TEXT },
      { name: "pr-review", places },
    );
  return shell;
}

async function openReview(
  shell: SkillStoreShell,
  role: "admin" | "editor",
  user: UserEvent,
): Promise<HTMLElement> {
  mountSkillsPage(shell, "team", role);
  const table = await openNeedsApproval();
  await user.click(needsApprovalRowButton(table, "pr-review", false));
  return screen.findByRole("dialog", { name: "pr-review" });
}

function whoGetsIt(review: HTMLElement): Promise<HTMLElement> {
  return within(review).findByRole("button", { name: whoGetsItButtonName() });
}

async function openPicker(
  user: UserEvent,
  review: HTMLElement,
): Promise<HTMLElement> {
  await user.click(await whoGetsIt(review));
  return screen.findByRole("dialog", { name: PICKER_NAME });
}

function applyButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("button", { name: "Apply" });
}

/** Approves, and the change the store is sent. */
async function approve(
  user: UserEvent,
  review: HTMLElement,
  shell: SkillStoreShell,
): Promise<Record<string, unknown>> {
  await user.click(within(review).getByRole("button", { name: /^Approve/ }));
  await waitFor(() => {
    expect(shell.writes()).toHaveLength(1);
  });
  return shell.writes()[0];
}

describe("who gets a new skill, in its review", () => {
  it("starts as the change asks", async () => {
    const user = userEvent.setup();
    const review = await openReview(
      shellAsking([{ version: "w-new", places: [RELEASE_TASK] }], true),
      "admin",
      user,
    );

    const panel = await openPicker(user, review);

    expect(pickedChoices(panel)).toEqual(["only"]);
    await within(panel).findByRole("checkbox", { name: "Release 2.1" });
    expect(rowsIn(panel)).toContain("[x] Release 2.1");
    expect(rowsIn(panel)).toContain("[ ] Roadmap");
  });

  it("sends the version's files with the new places where another is picked", async () => {
    const shell = shellAsking(
      [{ version: "w-new", places: [RELEASE_TASK] }],
      true,
    );
    const user = userEvent.setup();
    const review = await openReview(shell, "admin", user);
    const panel = await openPicker(user, review);

    await user.click(whoChoice(panel, "all_users"));
    await user.click(applyButton(panel));

    expect(await approve(user, review, shell)).toMatchObject({
      kind: "reconcile",
      result: {
        gone: false,
        places: [{ kind: "all_users" }],
        files: [{ path: "SKILL.md", content: btoa(TEXT) }],
      },
    });
  });

  it("sends the version alone where what is picked is what the change asks for", async () => {
    const shell = shellAsking(
      [{ version: "w-new", places: [RELEASE_TASK] }],
      true,
    );
    const user = userEvent.setup();
    const review = await openReview(shell, "admin", user);
    const panel = await openPicker(user, review);
    await within(panel).findByRole("checkbox", { name: "Release 2.1" });

    await user.click(applyButton(panel));

    expect(await approve(user, review, shell)).toMatchObject({
      kind: "reconcile",
      result: { version: "w-new" },
    });
  });

  it("keeps a task the reviewer may not open with those picked", async () => {
    const shell = shellAsking(
      [{ version: "w-new", places: [RELEASE_TASK, HIDDEN_TASK] }],
      true,
    );
    const user = userEvent.setup();
    const review = await openReview(shell, "admin", user);
    const panel = await openPicker(user, review);
    await user.click(
      await within(panel).findByRole("checkbox", { name: ROADMAP.name }),
    );

    await user.click(applyButton(panel));

    const sent = await approve(user, review, shell);
    expect(sent).toMatchObject({ result: { gone: false } });
    const { places } = sent.result as { places: { taskId: string }[] };
    expect(places.map(({ taskId }) => taskId).toSorted()).toEqual(
      [ROADMAP.taskId, RELEASE_BOT.taskId, "task-hidden"].toSorted(),
    );
  });

  it("starts each of two that compete with its own", async () => {
    const user = userEvent.setup();
    const review = await openReview(
      shellAsking(
        [
          { version: "w-one", places: [{ kind: "environment" }] },
          { version: "w-two", places: [{ kind: "all_users" }] },
        ],
        true,
      ),
      "admin",
      user,
    );
    const pickedOn = async (bot: string) => {
      await user.click(
        within(review).getByRole("tab", { name: new RegExp(`^${bot}`) }),
      );
      const panel = await openPicker(user, review);
      const picked = pickedChoices(panel);
      await user.keyboard("{Escape}");
      return picked;
    };

    expect(await pickedOn("Bot 1")).toEqual(["environment"]);
    expect(await pickedOn("Bot 2")).toEqual(["all_users"]);
    expect(await pickedOn("Bot 1")).toEqual(["environment"]);
  });

  it("keeps what is picked for each of two that compete, whichever is looked at in between", async () => {
    const shell = shellAsking(
      [
        { version: "w-one", places: [{ kind: "environment" }] },
        { version: "w-two", places: [RELEASE_TASK] },
      ],
      true,
    );
    const user = userEvent.setup();
    const review = await openReview(shell, "admin", user);
    const pick = async (bot: string, choice: "all_users" | "environment") => {
      await user.click(
        within(review).getByRole("tab", { name: new RegExp(`^${bot}`) }),
      );
      const panel = await openPicker(user, review);
      await user.click(whoChoice(panel, choice));
      await user.click(applyButton(panel));
    };
    await pick("Bot 1", "all_users");
    await pick("Bot 2", "environment");

    await user.click(within(review).getByRole("tab", { name: /^Bot 1/ }));

    expect(await approve(user, review, shell)).toMatchObject({
      result: { gone: false, places: [{ kind: "all_users" }] },
    });
  });

  it("is greyed for a member, saying admins change it", async () => {
    const user = userEvent.setup();
    const review = await openReview(
      shellAsking([{ version: "w-new", places: [RELEASE_TASK] }], false),
      "editor",
      user,
    );

    const button = await whoGetsIt(review);

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(button)).toBe("Only admins change this.");
    await user.click(button);
    expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
  });
});

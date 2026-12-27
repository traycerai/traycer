import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  chooseSkillMode,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  needsApprovalRowButtons,
  searchBoxText,
  unmountSkillsPage,
  noticeIsShown,
  whenQueryState,
  openNeedsApproval,
  openPageTab,
} from "./skill-store-test-support";
import {
  notes,
  shellWith,
  CHANGE,
  openSkill,
  openReview,
} from "./skill-store-actions-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

describe("a click that comes too late", () => {
  it("does nothing, says the skill changed, closes the review and shows the current state", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    // Another admin settled it first.
    shell.skills = [notes({ mode: "supervised" })];
    shell.onWrite = () => ({
      status: 409,
      body: { outcome: "stale", skillId: "notes", version: "v1" },
    });

    await user.click(within(review).getByRole("button", { name: "Approve" }));

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText("Nothing to approve.")).toBeTruthy();
    });
    expect(noticeIsShown("Accepted")).toBe(false);
  });
});

describe("while a write is on its way", () => {
  it("keeps Accept and Decline off, with their labels unchanged, even when the review is closed and opened again", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");

    await user.click(within(review).getByRole("button", { name: "Approve" }));

    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.click(within(review).getByRole("button", { name: "Close" }));
    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButtons(strip, false)[0]);
    const reopened = await screen.findByRole("dialog");

    expect(
      within(reopened)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(reopened)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(shell.writes()).toHaveLength(1);

    release();
    await findNotice("Accepted");
  });

  it("closes only the dialog that started the write, and says nothing of a change under the person", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    const other = listedSkill({ skillId: "other" });
    shell.skills = [...shell.skills, other];
    shell.addVersion("other-v1", { "SKILL.md": "other\n" }, {});
    shell.histories.set("other", [historyVersion({ version: "other-v1" })]);
    shell.onWrite = () => {
      shell.skills = [notes({ mode: "supervised" }), other];
      return answered({ outcome: "live", skillId: "notes", version: "v1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");
    await user.click(within(review).getByRole("button", { name: "Approve" }));
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await openPageTab("Shared");
    await user.click(await findListRow("other"));
    await screen.findByRole("dialog", { name: "other" });

    release();
    await findNotice("Accepted");
    // Nothing waits any more, so its tab has lost its number.
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: "Needs approval", hidden: true }),
      ).toBeTruthy();
    });

    expect(screen.getByRole("dialog", { name: "other" })).toBeTruthy();
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });

  it("keeps the lock off while a decision on the same skill is on its way", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const release = shell.hold("write");
    await user.click(within(review).getByRole("button", { name: "Decline" }));
    await user.click(within(review).getByRole("button", { name: "Close" }));

    await openPageTab("Shared");
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog");

    expect(modeSelectOf(dialog).getAttribute("aria-disabled")).toBe("true");
    await user.click(modeSelectOf(dialog));
    expect(screen.queryByRole("listbox")).toBeNull();

    release();
    await findNotice("Declined");
  });

  it("says to decide first when the store refuses Self-evolving, and leaves the setting as it was", async () => {
    const shell = shellWith(notes({ mode: "supervised" }));
    shell.onWrite = () => ({
      status: 409,
      body: { code: "skill_decide_first" },
    });
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openSkill(userEvent.setup());

    chooseSkillMode(dialog, "self_evolving");

    const notice = await findNotice("Couldn't update notes.");
    expect(
      within(notice).getByText("Decide on what waits first."),
    ).toBeTruthy();
    expect(modeLabelOf(dialog)).toBe("Supervised");
  });

  it("keeps the focus on the setting while the chosen one is on its way", async () => {
    const shell = shellWith(notes({ mode: "supervised" }));
    shell.onWrite = () => {
      shell.skills = [notes({ mode: "frozen" })];
      return answered({
        outcome: "mode_set",
        skillId: "notes",
        mode: "frozen",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openSkill(userEvent.setup());
    const release = shell.hold("write");

    chooseSkillMode(dialog, "frozen");

    await waitFor(() => {
      expect(modeSelectOf(dialog).getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(modeSelectOf(dialog));
    });

    release();
    await findNotice("Set to Frozen.");
    expect(document.activeElement).toBe(modeSelectOf(dialog));
  });
});

describe("the page keeps itself true", () => {
  function refocus(): void {
    fireEvent(window, new Event("focus"));
  }

  it("closes an open skill that is gone when the list is read again, and says so", async () => {
    const shell = shellWith(notes({}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openSkill(user);
    // Another window deleted it.
    shell.skills = [];

    refocus();

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Someone restored it: its dialog does not come back by itself.
    shell.skills = [notes({})];
    refocus();
    expect(await findListRow("notes")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["list", "deleted"] as const)(
    "drops what Deleted listed when the %s read is refused, and shows it again after Retry",
    async (route) => {
      const shell = new SkillStoreShell();
      shell.deleted = [deletedSkill({ skillId: "notes", restore: "v1" })];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: /^History/ }));
      const panel = within(screen.getByRole("tabpanel", { name: /^History/ }));
      expect(await panel.findByText("notes")).toBeTruthy();

      shell.failing.set(route, {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      refocus();

      expect(
        await panel.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(panel.queryByText("notes")).toBeNull();
      shell.failing.delete(route);
      await user.click(panel.getByRole("button", { name: "Retry" }));
      expect(await panel.findByText("notes")).toBeTruthy();
    },
  );

  it("reads a refused Deleted list again on Retry from the Skills tab", async () => {
    const shell = shellWith(notes({}));
    shell.failing.set("deleted", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const panel = within(
      await screen.findByRole("tabpanel", { name: /^Shared/ }),
    );
    expect(await panel.findByText("Couldn't read Acme's skills.")).toBeTruthy();

    shell.failing.delete("deleted");
    await user.click(panel.getByRole("button", { name: "Retry" }));

    expect(await findListRow("notes")).toBeTruthy();
    expect(panel.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("closes an open review whose change was settled elsewhere, and says so", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReview(user);
    shell.skills = [notes({ mode: "supervised" })];

    refocus();

    await findNotice("This changed while you were looking.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByText("Nothing to approve.")).toBeTruthy();
  });

  it("shows a change made elsewhere when the window regains focus, with no reload", async () => {
    const shell = shellWith(notes({}));
    mountSkillsPage(shell, "team", "admin");
    await findListRow("notes");
    expect(screen.getByRole("tab", { name: "Needs approval" })).toBeTruthy();
    shell.skills = [notes({ waiting: [CHANGE] })];

    refocus();

    expect(await openNeedsApproval()).toBeTruthy();
  });

  it("keeps the list and the search when a read fails with no network, says so with Retry beside them, and Retry reads the list again", async () => {
    const shell = shellWith(notes({}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await findListRow("notes");
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "not",
    );
    shell.failing.set("list", { kind: "no_response" });
    const failed = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "error" && state.fetchStatus === "idle";
    });

    refocus();
    await act(async () => {
      await failed;
    });

    expect(await findListRow("notes")).toBeTruthy();
    expect(searchBoxText()).toBe("not");
    expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Retry" });

    // What the fresh read returns that the kept list does not, so recovery shows.
    shell.failing.delete("list");
    shell.skills = [notes({ waiting: [CHANGE] })];
    const readsBeforeRetry = shell.callsTo("list").length;
    const recovered = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    });
    await user.click(retry);
    await act(async () => {
      await recovered;
    });

    expect(shell.callsTo("list")).toHaveLength(readsBeforeRetry + 1);
    expect(
      screen.getByRole("tab", { name: /^Needs approval\s*1$/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(searchBoxText()).toBe("not");
  });

  it("says it could not read the skills, with Retry, when there is nothing to show, and Retry reads them again", async () => {
    const shell = shellWith(notes({}));
    shell.failing.set("list", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    shell.failing.delete("list");
    await user.click(screen.getAllByRole("button", { name: "Retry" })[0]);

    expect(await findListRow("notes")).toBeTruthy();
  });

  it("leaves a failed action's dialog and search as they were when there is no network", async () => {
    const shell = shellWith(notes({ mode: "supervised", waiting: [CHANGE] }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "not",
    );
    const review = await openReview(user);
    shell.failing.set("write", { kind: "no_response" });
    shell.failing.set("list", { kind: "no_response" });
    // The failed write re-reads the list, which fails in the same outage.
    const listReadFailed = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "error" && state.fetchStatus === "idle";
    });

    await user.click(within(review).getByRole("button", { name: "Approve" }));

    await findNotice("Couldn't approve the change.");
    await act(async () => {
      await listReadFailed;
    });
    const open = screen.getByRole("dialog");
    expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
    await user.click(within(open).getByRole("button", { name: "Close" }));
    await openPageTab("Shared");
    expect(searchBoxText()).toBe("not");
  });
});

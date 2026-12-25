/**
 * Jira's trigger form and rows: people and statuses are chosen by name, and no
 * account id is ever on screen. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE,
  createServer,
  endTriggersTest,
  isChecked,
  mount,
  only,
  openEdit,
  openService,
  saveButton,
  single,
  startTriggersTest,
} from "./bot-triggers-test-support";
import {
  JIRA_FORM,
  answerJiraLists,
  jiraRow,
} from "./jira-trigger-test-support";
import { closeMenu } from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const MOUNT = { ...BASE, services: [JIRA_FORM] };

describe("Jira's trigger form", () => {
  it("starts on new issues, names the events in order and stores what is picked", async () => {
    const server = createServer({ intercept: answerJiraLists });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await openService("Jira");

    expect(
      screen
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["New issues", "Issues assigned to", "Issues moved to"]);
    expect(
      isChecked(screen.getByRole("checkbox", { name: "New issues" })),
    ).toBe(true);

    await user.click(
      screen.getByRole("checkbox", { name: "Issues assigned to" }),
    );
    await user.click(screen.getByRole("button", { name: /^Assignee: / }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Dana Lee" }),
    );
    closeMenu();
    await user.click(screen.getByRole("checkbox", { name: "Issues moved to" }));
    await user.click(screen.getByRole("button", { name: /^New status: / }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Done" }),
    );
    closeMenu();
    // The event's name says what each control chooses.
    expect(screen.queryByText("Assignee")).toBeNull();
    expect(screen.queryByText("New status")).toBeNull();

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.create")).binding.triggers,
    ).toStrictEqual([
      { kind: "issue.created", parameters: {} },
      {
        kind: "issue.assigned",
        parameters: { assigneeAccountIds: ["5b10-dana"] },
      },
      { kind: "issue.transitioned", parameters: { toStatuses: ["Done"] } },
    ]);
  });

  it("says a stored trigger in names, whatever case a status was typed in", async () => {
    const server = createServer({
      intercept: answerJiraLists,
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: ["5b10-dana"] },
          },
          { kind: "issue.transitioned", parameters: { toStatuses: ["done"] } },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, MOUNT);

    await screen.findByText(
      "All projects · Issues assigned to Dana Lee, Issues moved to Done",
    );
    await openEdit(user, "All projects");
    expect(
      await screen.findByRole("button", { name: "New status: Done" }),
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /^New status: / }));
    expect(
      isChecked(await screen.findByRole("menuitemcheckbox", { name: "Done" })),
    ).toBe(true);
    expect(screen.queryByText("Status no longer in Jira")).toBeNull();
    expect(document.body.textContent).not.toContain("5b10");
  });

  it("counts a person Jira no longer lists and never shows the account id", async () => {
    const server = createServer({
      intercept: answerJiraLists,
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: ["5b10-dana", "5b10-gone"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, MOUNT);

    await screen.findByText(
      "All projects · Issues assigned to Dana Lee, 1 more",
    );
    expect(screen.getByText("Person no longer in Jira")).not.toBeNull();
    await openEdit(user, "All projects");
    await screen.findByRole("button", {
      name: "Assignee: Dana Lee, Person no longer in Jira",
    });
    expect(document.body.textContent).not.toContain("5b10");
  });
});

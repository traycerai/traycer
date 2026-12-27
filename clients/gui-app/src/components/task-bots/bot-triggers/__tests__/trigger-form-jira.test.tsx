/**
 * Jira's trigger form and rows: people and statuses are chosen by name, and no
 * account id is ever on screen. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE,
  createServer,
  deferred,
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
  PEOPLE,
  answerJiraLists,
  jiraRow,
} from "./jira-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const MOUNT = { ...BASE, services: [JIRA_FORM] };

/** The people and status lists are a search box over their options. */
function closeList(): void {
  fireEvent.keyDown(screen.getByPlaceholderText(/^Search /), { key: "Escape" });
}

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
    await user.click(await screen.findByRole("option", { name: "Dana Lee" }));
    closeList();
    await user.click(screen.getByRole("checkbox", { name: "Issues moved to" }));
    await user.click(screen.getByRole("button", { name: /^New status: / }));
    await user.click(await screen.findByRole("option", { name: "Done" }));
    closeList();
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
    expect(isChecked(await screen.findByRole("option", { name: "Done" }))).toBe(
      true,
    );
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

  it("asks for a pick once the last person is unticked, and keeps their row", async () => {
    const server = createServer({
      intercept: answerJiraLists,
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: ["5b10-gone"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await openEdit(user, "All projects");
    await user.click(
      await screen.findByRole("button", {
        name: "Assignee: Person no longer in Jira",
      }),
    );
    const gone = (): HTMLElement =>
      screen.getByRole("option", {
        name: "Person no longer in Jira",
      });
    await screen.findByRole("option", { name: "Dana Lee" });

    await user.click(gone());

    expect(isChecked(gone())).toBe(false);
    expect(isChecked(screen.getByRole("option", { name: "Anyone" }))).toBe(
      false,
    );
    await user.click(gone());
    expect(isChecked(gone())).toBe(true);
    await user.click(gone());
    closeList();
    expect(
      screen.getByRole("button", { name: "Assignee: Choose people" }),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: /^Assignee: / }));
    await user.click(await screen.findByRole("option", { name: "Anyone" }));
    closeList();
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([{ kind: "issue.assigned", parameters: {} }]);
  });

  it("holds Save for a new trigger whose last status was unticked", async () => {
    const server = createServer({ intercept: answerJiraLists });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await openService("Jira");
    await user.click(screen.getByRole("checkbox", { name: "Issues moved to" }));
    await user.click(screen.getByRole("button", { name: /^New status: / }));
    const done = await screen.findByRole("option", { name: "Done" });
    await user.click(done);
    await user.click(screen.getByRole("option", { name: "Done" }));
    closeList();

    expect(
      screen.getByRole("button", { name: "New status: Choose statuses" }),
    ).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("narrows the people to what is typed, and forgets it once closed", async () => {
    const server = createServer({ intercept: answerJiraLists });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await openService("Jira");
    await user.click(
      screen.getByRole("checkbox", { name: "Issues assigned to" }),
    );
    await user.click(screen.getByRole("button", { name: /^Assignee: / }));
    await screen.findByRole("option", { name: "Dana Lee" });

    await user.type(screen.getByPlaceholderText("Search people"), "nobody");

    expect(screen.queryByRole("option", { name: "Dana Lee" })).toBeNull();
    // Enter takes the first row, which must not be the one that unticks all.
    expect(screen.queryByRole("option", { name: "Anyone" })).toBeNull();
    expect(screen.getByText("No matches")).not.toBeNull();

    closeList();
    await user.click(screen.getByRole("button", { name: /^Assignee: / }));
    expect(
      await screen.findByRole("option", { name: "Dana Lee" }),
    ).not.toBeNull();
    expect(screen.getByRole("option", { name: "Anyone" })).not.toBeNull();
  });

  it("reads a stored empty list as anyone, and saves past it", async () => {
    const server = createServer({
      intercept: answerJiraLists,
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: [] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await openEdit(user, "All projects");

    expect(
      await screen.findByRole("button", { name: "Assignee: Anyone" }),
    ).not.toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "New issues" }));
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([
      { kind: "issue.assigned", parameters: {} },
      { kind: "issue.created", parameters: {} },
    ]);
  });

  it("shows no account id while the people load, or once they fail", async () => {
    const people = deferred();
    const server = createServer({
      intercept: (request) => {
        if (request.op !== "options.list") return null;
        return people.promise.then(() => ({ kind: "unavailable" }));
      },
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: ["5b10-dana"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await screen.findByText("All projects · Issues assigned to 1 person");
    await openEdit(user, "All projects");
    await screen.findByRole("button", { name: "Assignee: Loading people" });
    await user.click(screen.getByRole("button", { name: /^Assignee: / }));
    expect(
      screen.getByRole("option", { name: "Someone in Jira" }),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain("5b10");

    people.resolve();

    await screen.findByText("Couldn't load people", undefined, {
      timeout: 10_000,
    });
    closeList();
    expect(
      screen.getByRole("button", { name: "Assignee: Someone in Jira" }),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain("5b10");
  });

  it("says on a row that a status is no longer in Jira", async () => {
    const server = createServer({
      intercept: answerJiraLists,
      bindings: [
        jiraRow([
          {
            kind: "issue.assigned",
            parameters: { assigneeAccountIds: ["5b10-dana"] },
          },
          {
            kind: "issue.transitioned",
            parameters: { toStatuses: ["Shipped"] },
          },
        ]),
      ],
    });
    mount(server, MOUNT);

    expect(await screen.findByText("Status no longer in Jira")).not.toBeNull();
    expect(screen.queryByText("Person no longer in Jira")).toBeNull();
  });

  it("reads each page of the people once for all rows and the form", async () => {
    const row = (id: string, accountId: string) => ({
      ...jiraRow([
        {
          kind: "issue.assigned",
          parameters: { assigneeAccountIds: [accountId] },
        },
      ]),
      id,
    });
    const cursors: Array<string | null> = [];
    const server = createServer({
      bindings: [row("jr1", "5b10-dana"), row("jr2", "5b10-sam")],
      intercept: (request) => {
        if (request.op !== "options.list") return null;
        if (request.query.scopeKind !== "assigneeAccountIds") return null;
        const cursor = request.query.cursor ?? null;
        cursors.push(cursor);
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            page:
              cursor === null
                ? { options: [PEOPLE[0]], nextCursor: "page-2" }
                : { options: [PEOPLE[1]], nextCursor: null },
          },
        });
      },
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await screen.findByText("All projects · Issues assigned to Sam Ortiz");
    await openEdit(user, "All projects · Issues assigned to Sam Ortiz");
    await screen.findByRole("button", { name: "Assignee: Sam Ortiz" });

    expect(cursors).toEqual([null, "page-2"]);
  });
});

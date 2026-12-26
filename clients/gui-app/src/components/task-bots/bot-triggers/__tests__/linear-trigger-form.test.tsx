/**
 * The statuses under Linear's "Issue status changed", and what a saved row
 * says of them. Over a fake connector client (`bot-triggers-test-support.tsx`).
 */
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorBindingDetails,
  ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BASE,
  choosePlace,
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
  type Server,
} from "./bot-triggers-test-support";
import {
  LINEAR_FORM,
  TEAMS,
  answerStatuses,
  linearRow,
  type Status,
} from "./linear-trigger-test-support";
import { closeMenu, openFilter } from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const NAMES = ["Triage", "Backlog", "Todo", "In Progress", "In Review", "Done"];
const STATUSES: readonly Status[] = NAMES.map((label) => ({ label }));

function linearServer(
  statuses: readonly Status[],
  bindings: ConnectorBindingDetails[],
): Server {
  return createServer({
    options: TEAMS,
    bindings,
    intercept: answerStatuses(statuses),
  });
}

/** Opens the statuses and waits until the whole list is read. */
async function openStatuses(user: UserEvent): Promise<void> {
  await openFilter(user, "Changed to");
  await screen.findByRole("menuitem", { name: "Refresh" });
}

function rows(): readonly (string | null)[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitemcheckbox")
    .map((row) => row.textContent);
}

function item(name: string): HTMLElement {
  return screen.getByRole("menuitemcheckbox", { name });
}

function box(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name });
}

async function sentTriggers(
  server: Server,
  op: "bindings.create" | "bindings.update",
): Promise<ConnectorBindingWrite["triggers"]> {
  await waitFor(() => {
    expect(only(server, op)).toHaveLength(1);
  });
  return single(only(server, op)).binding.triggers;
}

describe("the statuses of a Linear trigger", () => {
  it("lists them for a new trigger and stores the names of the ticked ones", async () => {
    const server = linearServer(STATUSES, []);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openService("Linear");
    expect(isChecked(box("Issue created"))).toBe(false);
    expect(isChecked(box("Issue status changed"))).toBe(false);

    await user.click(box("Issue status changed"));
    expect(screen.queryByRole("textbox")).toBeNull();
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", ...NAMES]);
    expect(isChecked(item("Any status"))).toBe(true);
    await user.click(item("In Review"));
    await user.click(item("Done"));
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Changed to: In Review, Done" }),
    ).toBeTruthy();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.create")).toStrictEqual([
      {
        kind: "issue.status_changed",
        parameters: { statusNames: ["In Review", "Done"] },
      },
    ]);
  });

  it("removes the names, and what stood behind them, when Any status is chosen", async () => {
    const server = linearServer(STATUSES, [
      linearRow("all", {
        statusNames: ["Done"],
        stateIds: ["s-done"],
        stateTypes: ["completed"],
      }),
    ]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "All teams");
    await openStatuses(user);
    await user.click(item("Done"));
    expect(isChecked(item("Any status"))).toBe(false);
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Changed to: Choose statuses" }),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);

    await openStatuses(user);
    await user.click(item("Any status"));
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Changed to: Any status" }),
    ).toBeTruthy();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "issue.status_changed", parameters: {} },
    ]);
  });

  it.each<Record<string, string[]>>([{}, { stateTypes: ["completed"] }])(
    "allows a team edit with an empty saved status list and %j",
    async (kept) => {
      const server = linearServer(STATUSES, [
        linearRow("all", { statusNames: [], ...kept }),
      ]);
      const user = userEvent.setup();
      mount(server, { ...BASE, services: [LINEAR_FORM] });
      await openEdit(user, "All teams");
      await openStatuses(user);
      expect(isChecked(item("Any status"))).toBe(true);
      closeMenu();
      await choosePlace(user, "linear", "Design");
      await user.click(saveButton());

      expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
        { kind: "issue.status_changed", parameters: kept },
      ]);
    },
  );

  it("offers a trigger on one team the statuses of that team", async () => {
    const engineering = { key: "team:1", name: "Engineering" };
    const design = { key: "team:2", name: "Design" };
    const server = linearServer(
      [
        { label: "Todo", projects: [engineering, design] },
        { label: "In Review", projects: [engineering] },
        { label: "Sketching", projects: [design] },
      ],
      [linearRow("team:1", {})],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "Engineering");
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", "Todo", "In Review"]);
    closeMenu();

    await choosePlace(user, "linear", "Design");
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", "Todo", "Sketching"]);
  });

  it("marks a saved status that Linear no longer has, in the row and in the list", async () => {
    const server = linearServer(STATUSES, [
      linearRow("all", { statusNames: ["Done", "QA"] }),
    ]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });

    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect((await within(list).findByRole("alert")).textContent).toBe(
      "Status no longer in Linear",
    );
    expect(within(list).getByText("Done, QA")).toBeTruthy();

    await openEdit(user, "All teams");
    await openStatuses(user);
    expect(rows()).toEqual([
      "Any status",
      ...NAMES,
      "QAStatus no longer in Linear",
    ]);
  });

  const engineering = { key: "team:1", name: "Engineering" };
  const design = { key: "team:2", name: "Design" };
  const inProgress = {
    statusNames: ["In Progress"],
    stateIds: ["e-1", "d-1"],
    stateTypes: ["started"],
  };
  const doing: Status = {
    label: "Doing",
    projects: [engineering, design],
    ids: ["e-1", "d-1"],
  };

  it.each<{
    readonly name: string;
    readonly scopeKey: string;
    readonly statuses: readonly Status[];
    readonly says: string;
    readonly gone: boolean;
  }>([
    {
      name: "renamed in every team",
      scopeKey: "all",
      statuses: [doing],
      says: "Doing",
      gone: false,
    },
    {
      name: "renamed in one team of all",
      scopeKey: "all",
      statuses: [
        { label: "Doing", projects: [engineering], ids: ["e-1"] },
        { label: "In Progress", projects: [design], ids: ["d-1"] },
      ],
      says: "In Progress",
      gone: false,
    },
    {
      name: "renamed in the trigger's own team only",
      scopeKey: "team:1",
      statuses: [
        { label: "Doing", projects: [engineering], ids: ["e-1"] },
        { label: "In Progress", projects: [design], ids: ["d-1"] },
      ],
      says: "Doing",
      gone: false,
    },
    {
      name: "deleted",
      scopeKey: "all",
      statuses: [{ ...doing, ids: ["e-2"] }],
      says: "In Progress",
      gone: true,
    },
    {
      name: "renamed, from a server that sends no ids",
      scopeKey: "all",
      statuses: [{ label: "Doing" }],
      says: "In Progress",
      gone: true,
    },
  ])(
    "says what a saved status is called now: $name",
    async ({ scopeKey, statuses, says, gone }) => {
      const server = linearServer(statuses, [linearRow(scopeKey, inProgress)]);
      mount(server, { ...BASE, services: [LINEAR_FORM] });
      const list = await screen.findByRole("list", { name: "Event triggers" });
      if (gone) await within(list).findByRole("alert");
      expect(await within(list).findByText(says)).toBeTruthy();
      expect(within(list).queryByRole("alert")?.textContent ?? null).toBe(
        gone ? "Status no longer in Linear" : null,
      );
    },
  );

  it("ticks one line for a status that teams renamed differently", async () => {
    const server = linearServer(
      [
        { label: "Todo", ids: ["e-0"] },
        { label: "Doing", ids: ["e-1"] },
        { label: "Active", ids: ["d-1"] },
      ],
      [linearRow("all", inProgress)],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect(await within(list).findByText("Doing, Active")).toBeTruthy();

    await openEdit(user, "All teams");
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", "Todo", "Doing, Active"]);
    expect(isChecked(item("Doing, Active"))).toBe(true);
    await user.click(item("Todo"));
    expect(rows()).toEqual(["Any status", "Todo", "Doing", "Active"]);
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      {
        kind: "issue.status_changed",
        parameters: { statusNames: ["Todo", "Doing", "Active"] },
      },
    ]);
  });

  it("keeps one of two renamed statuses under today's name when the other is taken off", async () => {
    const server = linearServer(
      [
        { label: "Next", ids: ["e-0"] },
        { label: "Doing", ids: ["e-1"] },
      ],
      [
        linearRow("all", {
          statusNames: ["In Progress", "Todo"],
          stateIds: ["e-1", "e-0"],
        }),
      ],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "All teams");
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", "Next", "Doing"]);
    await user.click(item("Doing"));
    expect(isChecked(item("Next"))).toBe(true);
    expect(isChecked(item("Doing"))).toBe(false);
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "issue.status_changed", parameters: { statusNames: ["Next"] } },
    ]);
  });

  it("doesn't give a deleted status the name of a renamed one taken off", async () => {
    const server = linearServer(
      [{ label: "Doing", ids: ["e-1"] }],
      [
        linearRow("all", {
          statusNames: ["In Progress", "QA"],
          stateIds: ["e-1", "e-9"],
        }),
      ],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "All teams");
    await openStatuses(user);
    await user.click(item("Doing"));
    expect(rows()).toEqual([
      "Any status",
      "Doing",
      "QAStatus no longer in Linear",
    ]);
    expect(isChecked(item("Doing"))).toBe(false);
  });

  it("ticks a status typed in other capitals, and sends it back as saved", async () => {
    const typed = {
      statusNames: ["in review"],
      stateIds: ["s-1"],
      stateTypes: ["started"],
    };
    const server = linearServer(STATUSES, [linearRow("all", typed)]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "All teams");
    await openStatuses(user);
    expect(rows()).toEqual(["Any status", ...NAMES]);
    expect(isChecked(item("In Review"))).toBe(true);
    closeMenu();
    await user.click(box("Issue created"));
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "issue.status_changed", parameters: typed },
      { kind: "issue_created", parameters: {} },
    ]);
  });
});

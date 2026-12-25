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
        kind: "issue_status_changed",
        parameters: { statusNames: ["In Review", "Done"] },
      },
    ]);
  });

  it("removes the names when Any status is chosen", async () => {
    const server = linearServer(STATUSES, [
      linearRow("all", { statusNames: ["Done"] }),
    ]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [LINEAR_FORM] });
    await openEdit(user, "All teams");
    await openStatuses(user);
    await user.click(item("Any status"));
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Changed to: Any status" }),
    ).toBeTruthy();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "issue_status_changed", parameters: {} },
    ]);
  });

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
      { kind: "issue_status_changed", parameters: typed },
      { kind: "issue_created", parameters: {} },
    ]);
  });
});

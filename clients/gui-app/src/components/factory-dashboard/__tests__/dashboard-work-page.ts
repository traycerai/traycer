/**
 * The dashboard's dialog on Work, over `dashboard-changes-fixture`'s computer,
 * and what a person does there to ask for a change. A file that uses it calls
 * `resetWork` after each test.
 */
import { screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { FactoryDashboardRequestAbout } from "@traycer/protocol/host/factory-dashboard";
import {
  createDashboardChangesHost,
  type DashboardChangesHost,
} from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { openDashboard } from "@/components/factory-dashboard/__tests__/dashboard-page";
import {
  resetTaskDashboard,
  type RenderedTaskDashboard,
  type RenderTaskDashboardInput,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

export function resetWork(): void {
  resetTaskDashboard();
  disposeAllChatSessions();
  useComposerDraftStore.setState({ drafts: {} });
  // The next sign-in would bring this person's drafts back.
  window.localStorage.clear();
}

/** The dialog on Work, over a computer whose agents change dashboards. */
export async function openWork(
  methods: RenderTaskDashboardInput["methods"],
  before: (task: DashboardChangesHost) => void | Promise<void>,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  await before(task);
  const page = await openDashboard({
    surface: { kind: "dialog", initialTabId: "work" },
    overrides: task.handlers,
    methods,
  });
  return { task, page };
}

/** The request is made, and no message with it is sent yet. */
export async function madeRequest(
  task: DashboardChangesHost,
  about: FactoryDashboardRequestAbout,
): Promise<string> {
  await task.handlers["host.factory.dashboard.request"]?.({
    action: "create",
    epicId: DASHBOARD_EPIC_ID,
    operationId: crypto.randomUUID(),
    about,
    agentId: "agent-boot",
    note: "Count reviews apart",
  });
  const made = task.dashboard().requests.at(-1);
  if (made === undefined) throw new Error("no request was made");
  return made.requestId;
}

/** An agent has the request, as if the person had sent it. */
export async function sentRequest(
  task: DashboardChangesHost,
  about: FactoryDashboardRequestAbout,
): Promise<string> {
  const requestId = await madeRequest(task, about);
  task.send(requestId);
  return requestId;
}

export async function continueInChat(
  { user }: RenderedTaskDashboard,
  note: string,
): Promise<void> {
  const field = screen.getByRole("textbox", { name: "What should change" });
  await user.clear(field);
  await user.type(field, note);
  await user.click(screen.getByRole("button", { name: "Continue in chat" }));
  await waitFor(() =>
    expect(screen.queryByTestId("dashboard-change-form")).toBeNull(),
  );
}

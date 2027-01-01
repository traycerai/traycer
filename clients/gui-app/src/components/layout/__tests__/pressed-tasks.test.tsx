import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PressedTasks } from "@/components/layout/pressed-tasks";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const TASK = "epic-pressed";
const HREF = `/task/${TASK}/tab-1`;

/** What is pressed inside a row that links to `href`. */
function row(href: string): HTMLElement {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PressedTasks />
      <a href={href} onClick={(event) => event.preventDefault()}>
        <span>Task</span>
      </a>
    </QueryClientProvider>,
  );
  return screen.getByText("Task");
}

/** Whether this window holds the task, as it does for an open tab. */
function isStarted(): boolean {
  return getEpicSessionController().readPresentation(TASK) !== null;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  useImportedUnseenStore.getState().markSeen(TASK);
  __resetEpicParkingForTests();
  __getOpenEpicRegistryForTests().disposeAll();
  vi.useRealTimers();
});

describe("a pressed link to a task", () => {
  it("starts the task without marking it seen, and lets it go again when no tab opened", () => {
    useImportedUnseenStore.getState().markImported(TASK, "claude");
    fireEvent.pointerDown(row(HREF), { pointerType: "mouse" });
    expect(isStarted()).toBe(true);
    expect(useImportedUnseenStore.getState().unseen).toHaveProperty(TASK);

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(isStarted()).toBe(false);
  });

  it("waits for the click of a finger, which may be starting to scroll", () => {
    const label = row(HREF);
    fireEvent.pointerDown(label, { pointerType: "touch" });
    expect(isStarted()).toBe(false);

    fireEvent.click(label);
    expect(isStarted()).toBe(true);
  });

  it.each([
    ["a press that selects", HREF, { ctrlKey: true }],
    ["another button", HREF, { button: 1 }],
    ["a phase", `${HREF}?migrationSource=phase`, {}],
    ["another website", `https://example.com${HREF}`, {}],
  ])("leaves the task alone on %s", (_name, href, init) => {
    fireEvent.pointerDown(row(href), { pointerType: "mouse", ...init });
    expect(isStarted()).toBe(false);
  });
});

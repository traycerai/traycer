import { StrictMode, useState, type ReactNode } from "react";
import { LaunchContext, WindowLaunch } from "@/components/host/launch-position";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { SavedPane } from "../first-canvas-fallback";
import {
  TaskWait,
  FirstChatPane,
  FirstChatScope,
  FirstChatSurface,
  CalmChatWait,
} from "../first-chat-wait";

afterEach(cleanup);

function Window({ children }: { readonly children: ReactNode }) {
  const [launch] = useState(() => new WindowLaunch());
  return <LaunchContext value={launch}>{children}</LaunchContext>;
}

function open(child: ReactNode) {
  return render(child, { wrapper: Window });
}

const tile = {
  type: "chat" as const,
  instanceId: "saved",
  id: "chat",
  hostId: "host",
  name: "Chat",
};
function task(stage: "empty" | "saved" | "live" | "ready", active: boolean) {
  return (
    <EpicSurfaceActiveContext value={active}>
      <FirstChatScope epicId="task" tabId="tab" enabled>
        {stage === "empty" && <TaskWait />}
        {stage === "saved" && <SavedPane tile={tile} paneId="p" engaged />}
        {(stage === "live" || stage === "ready") && (
          <FirstChatPane tile={tile} paneId="p" engaged />
        )}
      </FirstChatScope>
      {stage !== "saved" && stage !== "empty" ? (
        <FirstChatSurface instanceId={tile.instanceId}>
          {stage === "ready" ? "A real message" : <CalmChatWait />}
        </FirstChatSurface>
      ) : null}
    </EpicSurfaceActiveContext>
  );
}

const boot = <HostBootSurface startup testId="host-runtime-boot-surface" />;
const mark = () => screen.queryByTestId("brand-entrance-mark-shimmer");

it("continues launch through both waiting panes and ends with the first answer", () => {
  const view = open(boot);
  expect(mark()).toBeTruthy();
  view.rerender(task("saved", true));
  expect(mark()).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain(
    "Loading conversation…",
  );
  view.rerender(task("live", true));
  expect(mark()).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain(
    "Loading conversation…",
  );
  view.rerender(task("ready", true));
  expect(screen.getByText("A real message")).toBeTruthy();
  expect(mark()).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("does not restart the animation when a task opens from the list", () => {
  const view = open(boot);
  view.rerender(<button type="button">Open task</button>);
  view.rerender(task("saved", true));
  expect(screen.getByText("Loading conversation…")).toBeTruthy();
  expect(mark()).toBeNull();
});

it("does not start a mark from a task wait in a running window", () => {
  const view = open(<HostBootSurface testId="task-launch-mark" />);
  view.rerender(task("saved", true));
  expect(mark()).toBeNull();
});

it("spends the launch on a non-chat destination, including after a reconnect", () => {
  const view = open(boot);
  view.rerender(<p>Settings</p>);
  view.rerender(boot);
  view.rerender(task("saved", true));
  expect(mark()).toBeNull();
});
it("preserves the launch across the gate and both Strict Mode mounts", () => {
  const view = open(<StrictMode>{boot}</StrictMode>);
  view.rerender(
    <StrictMode>
      <HostBootSurface testId="gate" key="gate" />
    </StrictMode>,
  );
  view.rerender(<StrictMode>{task("saved", true)}</StrictMode>);
  expect(mark()).toBeTruthy();
  view.rerender(<StrictMode>{task("live", true)}</StrictMode>);
  expect(mark()).toBeTruthy();
});
it("never draws the mark over a conversation that is already ready", () => {
  const view = open(boot);
  view.rerender(task("ready", true));
  expect(screen.getByText("A real message")).toBeTruthy();
  expect(mark()).toBeNull();
});

it("does not take the mark back on returning to a background task", () => {
  const view = open(boot);
  view.rerender(task("saved", true));
  expect(mark()).toBeTruthy();
  view.rerender(task("saved", false));
  expect(mark()).toBeNull();
  view.rerender(task("saved", true));
  view.rerender(task("live", true));
  expect(mark()).toBeNull();
});

it("never gives a hidden task the launch", () => {
  const view = open(boot);
  view.rerender(task("saved", false));
  view.rerender(task("live", true));
  expect(mark()).toBeNull();
});

it("keeps one static position through an intermediate task with no tabs", () => {
  const view = open(boot);
  view.rerender(task("empty", true));
  expect(mark()).toBeTruthy();
  view.rerender(task("saved", true));
  expect(mark()).toBeTruthy();
  expect(
    screen.getByText("Loading conversation…").classList.contains("sr-only"),
  ).toBe(true);
  view.rerender(task("live", true));
  expect(mark()).toBeTruthy();
  view.rerender(task("ready", true));
  expect(mark()).toBeNull();
});
it("keeps list opens text-only even when the saved tabs are delayed", () => {
  const view = open(boot);
  view.rerender(<button type="button">Open task</button>);
  view.rerender(task("empty", true));
  expect(mark()).toBeNull();
  expect(screen.getByText("Loading task…")).toBeTruthy();
  view.rerender(task("saved", true));
  expect(mark()).toBeNull();
  expect(
    screen.getByText("Loading conversation…").classList.contains("sr-only"),
  ).toBe(false);
});

it("does not invent a launch when a running task list is the first picture", () => {
  const view = open(<button type="button">Open task</button>);
  view.rerender(task("empty", true));
  expect(mark()).toBeNull();
  view.rerender(task("saved", true));
  expect(mark()).toBeNull();
});

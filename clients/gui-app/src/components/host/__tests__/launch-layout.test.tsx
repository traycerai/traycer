import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostBootSurface } from "../host-boot-surface";
import { LaunchContext, WindowLaunch } from "../launch-position";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { LaunchPanel } from "@/lib/windows/types";
import { LaunchPanelReporter } from "../launch-panel-reporter";

const state = vi.hoisted(() => ({
  pathname: "/",
  pending: true,
  placement: "top",
  applied: 1,
  report: vi.fn(async () => {}),
}));
vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridge: () => ({ reportLaunchPanel: state.report }),
  useWindowsBridgeHydrated: () => true,
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", () => ({
  agreedDesktopLandingAdmission: () => state.applied,
  desktopRestoredRouteWaiting: () => state.pending,
}));
vi.mock("@/stores/tabs/desktop-landing-admission", () => ({
  desktopLandingAdmission: () => state,
  subscribeDesktopLandingAdmission: () => () => {},
  desktopSavedTabsPending: () => false,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: state.pathname }, status: "idle" }),
}));
vi.mock("@/components/layout/tabs/use-tab-strip-placement", () => ({
  useTabStripPlacement: () => state.placement,
}));
vi.mock("@/stores/tabs/tab-split-mode", () => ({
  useUsesModalTaskPanel: () => false,
}));
vi.mock("@/lib/layout-overrides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/layout-overrides")>()),
  useArrangementValue: (key: string) =>
    key === "tabStripPlacement" ? "top" : "left",
}));
const panel = { side: "left", width: 326, folded: false, strip: null } as const;
function start(hint: LaunchPanel | null) {
  const launch = new WindowLaunch(hint);
  const view = render(
    <LaunchContext value={launch}>
      <HostBootSurface startup testId="boot" />
    </LaunchContext>,
  );
  return {
    node: screen.getByTestId("boot"),
    gate() {
      view.rerender(
        <LaunchContext value={launch}>
          <HostBootSurface key="gate" testId="gate" />
        </LaunchContext>,
      );
      return screen.getByTestId("gate");
    },
    close: view.unmount,
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useSideTabStripStore.setState(useSideTabStripStore.getInitialState(), true);
});
it("starts over the body using the saved width and never rereads it at the gate", () => {
  const view = start(panel);
  expect(view.node.style.translate).toBe("163px");
  useLeftPanelStore.getState().setSidebarWidthPx(400);
  expect(view.gate().style.translate).toBe("163px");
});
it("keeps window center when the layout only arrives later", () => {
  const view = start(null);
  expect(view.node.style.translate).toBe("");
  useLeftPanelStore.getState().setSidebarWidthPx(400);
  expect(view.gate().style.translate).toBe("");
});
it.each([
  ["left", null, "1.5rem"],
  ["right", null, "-1.5rem"],
  ["left", { side: "right", width: 240 }, "calc(-120px + 1.5rem)"],
  ["right", { side: "left", width: 240 }, "calc(120px - 1.5rem)"],
  ["left", { side: "left", width: 60 }, "calc(30px + 1.5rem)"],
  ["right", { side: "right", width: 60 }, "calc(-30px - 1.5rem)"],
] as const)(
  "uses the folded %s rail with strip %j through the gate",
  (side, strip, offset) => {
    vi.stubGlobal("innerWidth", 1280);
    const view = start({ side, folded: true, width: 400, strip });
    expect(view.node.style.translate).toBe(offset);
    expect(view.gate().style.translate).toBe(offset);
  },
);
it("uses the second window's own panel after a folded first window", () => {
  const folded = start({ ...panel, folded: true });
  expect(folded.node.style.translate).toBe("1.5rem");
  folded.close();
  expect(
    start({ ...panel, side: "right", width: 400 }).node.style.translate,
  ).toBe("-200px");
});
it("respects the half-window cap during a resize and leaves a phone launch centered", () => {
  vi.stubGlobal("innerWidth", 1440);
  const view = start({ ...panel, width: 600 });
  expect(view.node.style.translate).toBe("300px");
  vi.stubGlobal("innerWidth", 960);
  window.dispatchEvent(new Event("resize"));
  expect(view.node.style.translate).toBe("240px");
  view.close();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  expect(start(panel).node.style.translate).toBe("");
});
it("only reports settled geometry changes and reports again after a rebind", () => {
  const view = render(<LaunchPanelReporter />);
  expect(state.report).not.toHaveBeenCalled();
  state.pending = false;
  // The route bridge can consume the pending route before the router
  // has replaced the provisional slash.
  state.applied = 2;
  view.rerender(<LaunchPanelReporter />);
  expect(state.report).not.toHaveBeenCalled();
  state.applied = 1;
  state.pathname = "/epics/task/tab";
  useLeftPanelStore.getState().setSidebarWidthPx(326);
  view.rerender(<LaunchPanelReporter />);
  view.rerender(<LaunchPanelReporter />);
  expect(state.report.mock.calls).toEqual([[1, panel]]);
  state.applied = 2;
  view.rerender(<LaunchPanelReporter />);
  expect(state.report).toHaveBeenLastCalledWith(2, panel);
  act(() => useLeftPanelStore.getState().setMainCollapsed("tab", true));
  expect(state.report).toHaveBeenLastCalledWith(2, { ...panel, folded: true });
  act(() => useLeftPanelStore.getState().setSidebarWidthPx(400));
  expect(state.report).toHaveBeenLastCalledWith(2, {
    ...panel,
    folded: true,
    width: 400,
  });
  state.pathname = "/epics";
  view.rerender(<LaunchPanelReporter />);
  expect(state.report).toHaveBeenLastCalledWith(2, null);
});

it("centers the mark between side tabs and the task panel on restart", () => {
  vi.stubGlobal("innerWidth", 1280);
  const left = { side: "left", width: 240 } as const;
  const right = { ...panel, side: "right", width: 400, strip: left } as const;
  const view = start(right);
  expect(view.node.style.translate).toBe("-80px");
  expect(view.gate().style.translate).toBe("-80px");
  view.close();
  const folded = start({
    ...right,
    folded: true,
    strip: { side: "left", width: 60 },
  });
  expect(folded.node.style.translate).toBe("calc(30px - 1.5rem)");
  folded.close();
  expect(
    start({ ...panel, strip: { side: "right", width: 240 } }).node.style
      .translate,
  ).toBe("43px");
});
it("reports the committed strip across resizing, collapse, and a change of edge", () => {
  state.pending = false;
  state.pathname = "/epics/task/tab";
  state.placement = "left";
  state.applied = 3;
  state.report.mockClear();
  useLeftPanelStore.getState().setSidebarWidthPx(326);
  const view = render(<LaunchPanelReporter />);
  expect(state.report).toHaveBeenLastCalledWith(3, {
    ...panel,
    strip: { side: "left", width: 240 },
  });
  act(() => useSideTabStripStore.getState().setDragCollapsed(true));
  expect(state.report).toHaveBeenCalledTimes(1);
  act(() => useSideTabStripStore.getState().setDragCollapsed(null));
  act(() => useSideTabStripStore.getState().setWidthPx(310));
  expect(state.report).toHaveBeenLastCalledWith(3, {
    ...panel,
    strip: { side: "left", width: 310 },
  });
  act(() => useSideTabStripStore.getState().setCollapsed(true));
  expect(state.report).toHaveBeenLastCalledWith(3, {
    ...panel,
    strip: { side: "left", width: 60 },
  });
  state.placement = "right";
  view.rerender(<LaunchPanelReporter />);
  expect(state.report).toHaveBeenLastCalledWith(3, {
    ...panel,
    strip: { side: "right", width: 60 },
  });
});
it("caps two left columns independently and clears the inset on a phone", () => {
  vi.stubGlobal("innerWidth", 800);
  const view = start({
    ...panel,
    width: 600,
    strip: { side: "left", width: 400 },
  });
  expect(view.node.style.translate).toBe("360px");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  window.dispatchEvent(new Event("resize"));
  expect(view.node.style.translate).toBe("");
});

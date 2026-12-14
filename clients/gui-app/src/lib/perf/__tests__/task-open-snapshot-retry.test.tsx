import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SnapshotErrorBanner } from "@/components/epic-canvas/snapshots/snapshot-error-banner";
import { abandonTaskOpen, selectRoute } from "../task-open";

const boundary = vi.hoisted(() => ({ request: vi.fn(), epicId: "selected" }));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicRequestFreshSnapshot: () => boundary.request,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => ({ epicId: boundary.epicId }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => null,
}));
vi.mock("@/lib/clock/use-server-clock-skew", () => ({
  useServerClockSkew: () => ({ verdict: "unknown", offsetMs: null }),
}));
vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: () => null,
}));

afterEach(() => {
  cleanup();
  abandonTaskOpen();
  localStorage.clear();
  boundary.request.mockClear();
  boundary.epicId = "selected";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("the real snapshot Retry starts one new attempt on the original journey clock", () => {
  vi.useFakeTimers();
  localStorage.setItem("traycer:perf:telemetry", "1");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  selectRoute({ epicId: "selected", tabId: "tab" }, "link");
  vi.advanceTimersByTime(64_000);
  boundary.epicId = "other";
  render(
    <SnapshotErrorBanner
      error={{
        code: "UNAUTHORIZED",
        message: "Synthetic failure",
        upgradeGuidance: null,
      }}
      className={undefined}
    />,
  );
  fireEvent.click(screen.getByTestId("snapshot-error-retry"));
  expect(boundary.request).toHaveBeenCalledTimes(1);
  expect(
    warn.mock.calls.map(([line]) => String(line)).join("\n"),
  ).not.toContain('"stage":"retry"');
  boundary.epicId = "selected";
  cleanup();
  render(
    <SnapshotErrorBanner
      error={{
        code: "UNAUTHORIZED",
        message: "Synthetic failure",
        upgradeGuidance: null,
      }}
      className={undefined}
    />,
  );
  fireEvent.click(screen.getByTestId("snapshot-error-retry"));
  expect(boundary.request).toHaveBeenCalledTimes(2);
  const lines = warn.mock.calls.map(([line]) => String(line));
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain('"stage":"retry"');
  expect(lines[1]).toContain('"generation":2');
  expect(lines[1]).toContain('"elapsedMs":64000');
  expect(lines[1]).toContain('"attemptMs":0');
  const ids = lines.map((line) => /"journeyId":"([^"]+)"/.exec(line)?.[1]);
  expect(ids[0]).toBeDefined();
  expect(ids[1]).toBe(ids[0]);
  expect(lines.join("\n")).not.toContain('"stage":"useful-paint"');
});

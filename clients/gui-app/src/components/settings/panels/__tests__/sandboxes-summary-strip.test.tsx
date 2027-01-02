import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxesAwakePrice } from "@/lib/sandboxes/sandbox-row-lines";
import { SandboxesSummaryStrip } from "../sandboxes-summary-strip";

afterEach(cleanup);
const mac = sandboxSummaryFixture({ os: "macos", priceMcPerHour: null });
function strip(rows: (typeof mac)[]) {
  render(
    <SandboxesSummaryStrip
      awake={rows.length}
      total={rows.length}
      price={sandboxesAwakePrice(rows)}
      todayMc={16}
      onOpenTeamUsage={null}
      nothingRunning={0}
      onReview={() => {}}
    />,
  );
  return screen.getByTestId("sandboxes-summary").textContent;
}
it("preserves real spend without an hourly amount or fallback for a Mac alone", () => {
  const text = strip([mac]);
  expect(text).toContain("$0.02 today");
  expect(text).not.toContain("hour");
});
it.each(["linux", "windows"] as const)(
  "excludes a Mac from the %s subtotal and missing-price count",
  (os) => {
    const peer = sandboxSummaryFixture({ os });
    expect(strip([mac, peer])).toContain("$0.12an hour");
    expect(screen.queryByText(/from/)).toBeNull();
    cleanup();
    const unknown = { ...peer, priceMcPerHour: null };
    expect(strip([mac, unknown])).toContain("Billed by the hour while awake");
    cleanup();
    expect(strip([mac, peer, unknown])).toContain("from $0.12");
  },
);

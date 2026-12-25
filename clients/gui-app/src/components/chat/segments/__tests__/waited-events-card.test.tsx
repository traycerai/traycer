import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitedIncidents } from "@/components/chat/__tests__/incident-fixtures";
import {
  waitedEventLines,
  type WaitedEvents,
} from "@/components/chat/segments/past-events";
import { WaitedEventsCard } from "@/components/chat/segments/waited-events-card";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { OpenLink } from "@/lib/links/open-link";

const openLink = vi.hoisted(() => vi.fn<OpenLink>(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

/** A Friday morning. */
const NOW = new Date(2026, 11, 25, 8, 6).getTime();
const WAITED = waitedIncidents(NOW);
const [GATEWAY, SEARCH, PAYMENTS] = WAITED.events;
const clock = courierClockLabel;

function draw(waited: WaitedEvents): HTMLElement {
  render(
    <TooltipProvider>
      <WaitedEventsCard blockId="waited-1" waited={waited} />
    </TooltipProvider>,
  );
  return screen.getByRole("group", { name: "PagerDuty incidents that waited" });
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

afterEach(() => {
  cleanup();
  openLink.mockClear();
  vi.useRealTimers();
});

describe("WaitedEventsCard", () => {
  it("lists each incident with when it came in, how it stands and its service", () => {
    expect(draw(WAITED).textContent).toBe(
      [
        `Mobile gateway timeouts${clock(GATEWAY.at)} · Resolved at ${clock(GATEWAY.resolvedAt ?? 0)} · mobile-gateway`,
        `Search latency above 2 s${clock(SEARCH.at)} · Resolved at ${clock(SEARCH.resolvedAt ?? 0)} · search`,
        `Payments webhook retries${clock(PAYMENTS.at)} · Still open · payments`,
      ].join(""),
    );
  });

  it("opens an incident in PagerDuty", () => {
    const card = draw(WAITED);

    fireEvent.click(
      within(card).getByRole("button", {
        name: "Open Payments webhook retries in PagerDuty",
      }),
    );

    expect(openLink.mock.calls.map(([url]) => url)).toEqual([PAYMENTS.url]);
  });

  it("offers no way to an incident without a safe address", () => {
    const card = draw({
      ...WAITED,
      events: [
        { ...GATEWAY, url: null },
        { ...SEARCH, url: "http://acme.pagerduty.com/incidents/Q5SEARCH" },
      ],
    });

    expect(within(card).queryAllByRole("button")).toEqual([]);
  });

  it("names the day once it is no longer today, and of the end only where it is another", () => {
    const nextDay = NOW + 24 * 60 * 60 * 1000;
    const dayAfter = {
      ...GATEWAY,
      resolvedAt: GATEWAY.at + 24 * 60 * 60 * 1000,
    };

    expect(waitedEventLines(GATEWAY, nextDay).facts).toBe(
      `${clock(GATEWAY.at)}, Yesterday · Resolved at ${clock(GATEWAY.resolvedAt ?? 0)} · mobile-gateway`,
    );
    expect(waitedEventLines(dayAfter, nextDay).facts).toBe(
      `${clock(GATEWAY.at)}, Yesterday · Resolved at ${clock(dayAfter.resolvedAt)}, Today · mobile-gateway`,
    );
  });
});

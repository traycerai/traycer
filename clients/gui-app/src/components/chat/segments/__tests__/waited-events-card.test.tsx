import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INCIDENT,
  incidentMessage,
  waitedIncidents,
} from "@/components/chat/__tests__/incident-fixtures";
import { IncidentNewsContext } from "@/components/chat/segments/incident-news";
import {
  waitedEventLines,
  type WaitedEvents,
} from "@/components/chat/segments/past-events";
import { WaitedEventsCard } from "@/components/chat/segments/waited-events-card";
import { newestIncidentNews } from "@/components/courier/courier-incidents";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { OpenLink } from "@/lib/links/open-link";
import type { ChatMessage } from "@/stores/composer/chat-store";

const openLink = vi.hoisted(() => vi.fn<OpenLink>(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

/** A Friday morning. */
const NOW = new Date(2026, 11, 25, 8, 6).getTime();
const WAITED = waitedIncidents(NOW);
const [GATEWAY, SEARCH, PAYMENTS] = WAITED.events;
const clock = courierClockLabel;

function draw(waited: WaitedEvents): HTMLElement {
  return drawIn(waited, []);
}

/** The list as it was read at `NOW`, in a chat of `messages`. */
function drawIn(
  waited: WaitedEvents,
  messages: ReadonlyArray<ChatMessage>,
): HTMLElement {
  render(
    <TooltipProvider>
      <IncidentNewsContext value={newestIncidentNews(messages)}>
        <WaitedEventsCard blockId="waited-1" waited={waited} readAt={NOW} />
      </IncidentNewsContext>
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

  it("says how an incident stands by what the chat was told since", () => {
    const told = (
      index: number,
      url: string | null,
      word: string,
      at: number,
    ) => incidentMessage(index, at, { ...INCIDENT, url, facts: [word] });
    const [resolvedAt, reopenedAt] = [NOW + 60_000, NOW + 120_000];

    const card = drawIn(WAITED, [
      // What the list itself already knew.
      told(0, SEARCH.url, "Incident triggered", SEARCH.at),
      told(1, PAYMENTS.url, "Incident resolved", resolvedAt),
      told(2, GATEWAY.url, "Incident reopened", reopenedAt),
    ]);

    expect(card.textContent).toBe(
      [
        `Mobile gateway timeouts${clock(GATEWAY.at)} · Still open · mobile-gateway`,
        `Search latency above 2 s${clock(SEARCH.at)} · Resolved at ${clock(SEARCH.resolvedAt ?? 0)} · search`,
        `Payments webhook retries${clock(PAYMENTS.at)} · Resolved at ${clock(resolvedAt)} · payments`,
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

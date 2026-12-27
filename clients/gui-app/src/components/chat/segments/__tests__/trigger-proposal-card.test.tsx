import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  proposalFindText,
  triggerProposalText,
} from "@/components/chat/segments/proposal-card-text";
import { ProposalRequestShell } from "@/components/chat/segments/request-shell";
import { TriggerProposalCard } from "@/components/chat/segments/trigger-proposal-card";

afterEach(cleanup);

const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: ["sentry-install-a"] },
  dismissed: false,
};

it("does not show a raw PagerDuty service key from a legacy proposal label", () => {
  const text = triggerProposalText(
    {
      ...PROPOSAL,
      catalogueId: "pagerduty",
      scopeKey: "service:P1",
      scopeLabel: "service:P1",
      eventKind: "incident.triggered",
      filters: {},
    },
    "Incident triggered",
    null,
  );

  expect(text.scope).toBe("1 service");
  expect(text.scope).not.toContain("service:P1");
});

function renderCard(input: {
  readonly status?: string | null;
  readonly disconnected?: boolean;
  readonly actions?: ReactNode;
}) {
  return render(
    <TriggerProposalCard
      blockId="proposal-block"
      proposal={PROPOSAL}
      eventLabel="Issue created"
      status={input.status ?? null}
      disconnected={input.disconnected ?? false}
      actions={input.actions ?? null}
    />,
  );
}

describe("TriggerProposalCard", () => {
  it("shows only the action for the proposal's current install and binding state", () => {
    const onConnect = vi.fn();
    const onAllow = vi.fn();
    const onManage = vi.fn();
    const view = renderCard({
      status: null,
      disconnected: true,
      actions: (
        <>
          <button type="button" onClick={onConnect}>
            Not now
          </button>
          <button type="button" onClick={onConnect}>
            Connect
          </button>
        </>
      ),
    });

    expect(screen.getByText("Add trigger")).toBeTruthy();
    expect(screen.getByText("Issue created")).toBeTruthy();
    expect(screen.getByText("checkout-web")).toBeTruthy();
    expect(screen.getByText("Fatal")).toBeTruthy();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage" })).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onAllow).not.toHaveBeenCalled();
    expect(onManage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(onConnect).toHaveBeenCalledTimes(1);

    view.rerender(
      <TriggerProposalCard
        blockId="proposal-block"
        proposal={PROPOSAL}
        eventLabel="Issue created"
        status={null}
        disconnected={false}
        actions={
          <>
            <button type="button" onClick={onAllow}>
              Not now
            </button>
            <button type="button" onClick={onAllow}>
              Allow
            </button>
          </>
        }
      />,
    );
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onAllow).toHaveBeenCalledTimes(1);

    view.rerender(
      <TriggerProposalCard
        blockId="proposal-block"
        proposal={PROPOSAL}
        eventLabel="Issue created"
        status="Trigger added"
        disconnected={false}
        actions={
          <button type="button" onClick={onManage}>
            Manage
          </button>
        }
      />,
    );
    expect(screen.getByText("Trigger added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("shows a status chip without replacing the event and scope labels", () => {
    renderCard({ status: "Paused" });

    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByText("Issue created")).toBeTruthy();
    expect(screen.getByText("checkout-web")).toBeTruthy();
  });

  it.each([
    ["gitlab", "merge_request.opened", "All connected projects"],
    ["sentry", "issue.created", "All projects"],
    ["github", "issue_opened", "All repositories"],
    ["atlassian", "issue_created", "All projects"],
    ["not-known-yet", "thing_created", "All places"],
  ])(
    "names every place of %s, which the server calls all",
    (catalogueId, eventKind, place) => {
      const proposal: TriggerProposalStamp = {
        ...PROPOSAL,
        catalogueId,
        eventKind,
        scopeKey: "all",
        scopeLabel: "all",
        filters: {},
      };
      render(
        <TriggerProposalCard
          blockId="proposal-block"
          proposal={proposal}
          eventLabel="Event"
          status={null}
          disconnected={false}
          actions={null}
        />,
      );

      expect(screen.getByText(place)).toBeTruthy();
      expect(
        proposalFindText({ triggerProposal: proposal }, () => null),
      ).toContain(place);
    },
  );

  it("formats Atlassian filter keys and unknown camelCase keys as words", () => {
    const proposal: TriggerProposalStamp = {
      catalogueId: "atlassian",
      scopeKey: "project:ENG",
      scopeLabel: "Engineering",
      eventKind: "issue_updated",
      filters: {
        toStatuses: ["In Review"],
        assigneeAccountIds: ["acc-1", "acc-2"],
        issuePriority: "High",
      },
      reason: "Watch ENG review updates.",
      installSnapshot: { state: "connected", installKeys: ["jira-install-a"] },
      dismissed: false,
    };

    render(
      <TriggerProposalCard
        blockId="proposal-block"
        proposal={proposal}
        eventLabel="Issue updated"
        status={null}
        disconnected={false}
        actions={null}
      />,
    );

    expect(screen.getByText("Atlassian (Jira, Confluence)")).toBeTruthy();
    expect(screen.getByText("New status: In Review")).toBeTruthy();
    expect(screen.getByText("Assignee: 2 people")).toBeTruthy();
    expect(screen.getByText("Issue priority: High")).toBeTruthy();
  });

  function drawHeld(
    heldBecause: TriggerProposalStamp["heldBecause"],
    view: "plain" | "bubble",
  ) {
    return render(
      <TriggerProposalCard
        blockId="proposal-block"
        proposal={{ ...PROPOSAL, heldBecause }}
        eventLabel="Issue created"
        status={null}
        disconnected={false}
        actions={null}
        renderRequest={
          view === "bubble"
            ? (request) => (
                <ProposalRequestShell
                  blockId="proposal-block"
                  request={request}
                  askedAt={1}
                />
              )
            : undefined
        }
      />,
    );
  }

  it.each(["plain", "bubble"] as const)(
    "draws a paused trigger as one to resume, in lines, in the %s card",
    (view) => {
      drawHeld("paused", view);

      screen.getByText("Resume trigger");
      expect(screen.queryByText("Add trigger")).toBeNull();
      expect(screen.queryByText("Trigger")).toBeNull();
      expect(screen.getByText(/^checkout-web/).textContent).toBe(
        "checkout-web · Issue created",
      );
      screen.getByText("Fatal");
      expect(screen.queryByText("Issue created")).toBeNull();
    },
  );

  it.each(["turned_down", "allow", undefined] as const)(
    "draws the ordinary card for a trigger held because of %s",
    (heldBecause) => {
      drawHeld(heldBecause, "plain");

      screen.getByText("Add trigger");
      screen.getByText("checkout-web");
      screen.getByText("Issue created");
      screen.getByText("Fatal");
      expect(screen.queryByText("Resume trigger")).toBeNull();
    },
  );
});

describe("a settled trigger's closed row", () => {
  it.each<{
    readonly proposal: Partial<TriggerProposalStamp>;
    readonly eventLabel: string;
    readonly verdict: string;
    readonly subject: string;
  }>([
    {
      proposal: {},
      eventLabel: "Issue created",
      verdict: "Trigger added",
      subject: "Sentry · checkout-web · Issue created · Fatal",
    },
    {
      proposal: { filters: { levels: ["fatal", "error"] } },
      eventLabel: "Issue created",
      verdict: "Trigger added",
      subject: "Sentry · checkout-web · Issue created · Fatal, Error",
    },
    {
      proposal: {
        eventKind: "alert.triggered",
        filters: { rules: ["id:7:Checkout error spike"] },
      },
      eventLabel: "Alert triggered",
      verdict: "Trigger added",
      subject: "Sentry · checkout-web · Alert triggered · Checkout error spike",
    },
    {
      proposal: { scopeKey: "all", scopeLabel: "all", filters: {} },
      eventLabel: "Issue created",
      verdict: "Trigger added",
      subject: "Sentry · All projects · Issue created · All levels",
    },
    {
      proposal: { heldBecause: "paused" },
      eventLabel: "Issue created",
      verdict: "Trigger resumed",
      subject: "Sentry · checkout-web · Issue created · Fatal",
    },
  ])("reads $subject", ({ proposal, eventLabel, verdict, subject }) => {
    render(
      <TriggerProposalCard
        blockId="proposal-block"
        proposal={{ ...PROPOSAL, ...proposal }}
        eventLabel={eventLabel}
        status={null}
        disconnected={false}
        actions={null}
        verdict={verdict}
        renderRequest={(request) => (
          <ProposalRequestShell
            blockId="proposal-block"
            request={request}
            askedAt={1}
          />
        )}
      />,
    );

    const toggle = screen.getByRole("button", { expanded: false });
    expect(toggle.lastElementChild?.textContent).toBe(subject);
  });
});

/** The card for `proposal`, and the words Find counts in it. */
function drawAndCount(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): string | null {
  render(
    <TriggerProposalCard
      blockId="proposal-block"
      proposal={proposal}
      eventLabel="Issue created"
      status={null}
      disconnected={false}
      actions={null}
    />,
  );
  return proposalFindText(
    "state" in proposal
      ? { deferredTriggerProposal: proposal }
      : { triggerProposal: proposal },
    () => null,
  );
}

it("says which tasks a Traycer proposal is for, without ids or keys", () => {
  const traycer: TriggerProposalStamp = {
    ...PROPOSAL,
    catalogueId: "traycer",
    scopeKey: "all",
    scopeLabel: "Billing, Checkout",
    eventKind: "notification",
    filters: {
      taskIds: ["t1", "t2"],
      kinds: ["needs_action", "failure"],
      throttleMs: 600_000,
    },
  };
  drawAndCount(traycer);

  screen.getByText("Billing, Checkout");
  screen.getByText("Needs action, Failure");
  screen.getByText("All categories");
  screen.getByText(
    "Groups notifications that arrive within 5 s, waits at most 1 min, and sends at most one message every 10 min",
  );
  expect(document.body.textContent).not.toMatch(
    /t1|taskIds|startedByMe|throttleMs|debounceMs|maxWaitMs/,
  );
  cleanup();
  drawAndCount({ ...traycer, filters: { startedByMe: true } });
  screen.getByText("Tasks Tracy started");
});

it.each([
  ["work", { changes: ["revised"] }, ["Revised"], "changes"],
  ["task.created", {}, [], "new tasks"],
])(
  "says what a %s proposal is for and what to do, as Find counts it",
  (eventKind, filters, chips, grouped) => {
    const instruction = "Read the revision.\nSay what changed.";
    const timings = `Groups ${grouped} that arrive within 5 s, waits at most 1 min, and sends at most one message every 5 min`;
    const found = drawAndCount({
      ...PROPOSAL,
      catalogueId: "traycer",
      scopeKey: "all",
      scopeLabel: "all",
      eventKind,
      filters,
      instruction,
    });
    const texts = ["All tasks you own", ...chips, timings];

    for (const text of texts) screen.getByText(text);
    expect(screen.getByText("What to do").nextElementSibling?.textContent).toBe(
      instruction,
    );
    expect(found).toBe(["Traycer", ...texts, instruction].join("\n"));
  },
);

function textsAfter(first: Element, skipped: number): ReadonlyArray<string> {
  return Array.from(first.parentElement?.children ?? [])
    .slice(skipped)
    .map((element) => element.textContent);
}

describe("a trigger's filters on its card, as Find counts them", () => {
  it.each<{
    readonly catalogueId: string;
    readonly eventKind: string;
    readonly filters: TriggerProposalStamp["filters"];
    readonly lines: ReadonlyArray<string>;
  }>([
    {
      catalogueId: "sentry",
      eventKind: "issue.created",
      filters: { levels: ["fatal", "error"] },
      lines: ["Fatal, Error"],
    },
    {
      catalogueId: "sentry",
      eventKind: "alert.triggered",
      filters: { rules: ["id:7:Checkout error spike"] },
      lines: ["Checkout error spike"],
    },
    {
      catalogueId: "sentry",
      eventKind: "alert.triggered",
      filters: { rules: ["id:7:Checkout error spike", "id:9"] },
      lines: ["Checkout error spike, Rule 9"],
    },
    {
      catalogueId: "sentry",
      eventKind: "alert.triggered",
      filters: { rules: ["My rule"] },
      lines: ["My rule"],
    },
    {
      catalogueId: "sentry",
      eventKind: "issue.created",
      filters: {},
      lines: ["All levels"],
    },
    {
      catalogueId: "sentry",
      eventKind: "issue.regressed",
      filters: { levels: [] },
      lines: ["All levels"],
    },
    {
      catalogueId: "sentry",
      eventKind: "alert.triggered",
      filters: {},
      lines: ["Any rule"],
    },
    {
      catalogueId: "sentry",
      eventKind: "issue.resolved",
      filters: {},
      lines: [],
    },
    {
      catalogueId: "github",
      eventKind: "issue.created",
      filters: {},
      lines: [],
    },
  ])(
    "says $lines on the resume card of $catalogueId $eventKind with $filters",
    ({ catalogueId, eventKind, filters, lines }) => {
      const found = drawAndCount({
        ...PROPOSAL,
        catalogueId,
        eventKind,
        filters,
        heldBecause: "paused",
      });

      const scope = screen.getByText(/^checkout-web/);
      // The card's name and its scope stand above the lines.
      expect(textsAfter(scope, 2)).toEqual(lines);
      expect(found?.split("\n").slice(2)).toEqual(lines);
    },
  );

  const CHIPS: ReadonlyArray<{
    readonly eventKind: string;
    readonly filters: TriggerProposalStamp["filters"];
    readonly chips: ReadonlyArray<string>;
  }> = [
    {
      eventKind: "alert.triggered",
      filters: { rules: ["id:7:Checkout error spike"] },
      chips: ["Checkout error spike"],
    },
    {
      eventKind: "alert.triggered",
      filters: { rules: ["id:9"] },
      chips: ["Rule 9"],
    },
    {
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
      chips: ["Fatal"],
    },
    {
      eventKind: "alert.triggered",
      filters: { rules: [] },
      chips: ["Any rule"],
    },
  ];

  it.each(CHIPS)(
    "draws the chips $chips on the ordinary card",
    ({ eventKind, filters, chips }) => {
      const found = drawAndCount({ ...PROPOSAL, eventKind, filters });

      // The event's chip stands first.
      expect(textsAfter(screen.getByText("Issue created"), 1)).toEqual(chips);
      expect(found?.split("\n").slice(2)).toEqual(chips);
    },
  );

  it.each(CHIPS)(
    "draws the chips $chips on the waiting card",
    ({ eventKind, filters, chips }) => {
      const { catalogueId, scopeKey, reason, installSnapshot } = PROPOSAL;
      const found = drawAndCount({
        catalogueId,
        scopeKey,
        eventKind,
        filters,
        reason,
        installSnapshot,
        state: "waiting",
      });

      expect(textsAfter(screen.getByText("Issue created"), 1)).toEqual(chips);
      // A waiting card's event is counted too.
      expect(found?.split("\n").slice(3)).toEqual(chips);
    },
  );
});

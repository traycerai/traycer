import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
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
    expect(screen.getByText("Level · fatal")).toBeTruthy();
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
    expect(screen.getByText("New status · In Review")).toBeTruthy();
    expect(
      screen.getByText("Assignee account IDs · acc-1, acc-2"),
    ).toBeTruthy();
    expect(screen.getByText("Issue priority · High")).toBeTruthy();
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
      expect(screen.queryByText("Level · fatal")).toBeNull();
    },
  );

  it.each(["turned_down", "allow", undefined] as const)(
    "draws the ordinary card for a trigger held because of %s",
    (heldBecause) => {
      drawHeld(heldBecause, "plain");

      screen.getByText("Add trigger");
      screen.getByText("checkout-web");
      screen.getByText("Issue created");
      screen.getByText("Level · fatal");
      expect(screen.queryByText("Resume trigger")).toBeNull();
    },
  );
});

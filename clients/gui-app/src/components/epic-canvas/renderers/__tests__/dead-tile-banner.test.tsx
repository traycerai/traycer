import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ChatCatchingUpBanner,
  ChatDeadTileBanner,
  TerminalDeadTileBanner,
  type ChatDeadTileBannerReason,
} from "../dead-tile-banner";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

// Surfaced rather than stubbed to null: the report context is what a support
// ticket carries, and it is the one part of this banner a reader never sees on
// screen - so nothing but a test can catch it contradicting the sentence it
// sits beside.
vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: (props: {
    readonly context: {
      readonly title: string;
      readonly message: string | null;
    };
  }) => (
    <span
      data-testid="report-context"
      data-title={props.context.title}
      data-message={props.context.message ?? ""}
    />
  ),
}));

afterEach(() => {
  cleanup();
});

/**
 * `TerminalDeadTileBanner` is shared by two owners with OPPOSITE durability
 * semantics, so the copy is owner-aware rather than one shared string:
 *
 *   - a raw Terminal really is gone when its Host goes away
 *   - an Agent on the Terminal interface is durable and returns with its Host
 *
 * Telling an Agent's owner the session is "permanently closed" would say the
 * opposite of the Edge-state contract, so each variant is pinned here.
 */
describe("<TerminalDeadTileBanner />", () => {
  it("tells a raw Terminal owner the session is permanently gone", () => {
    render(
      <TerminalDeadTileBanner
        reason="host-unreachable"
        hostLabel="mac-mini"
        ownerKind="terminal"
        destroyedLine={null}
        onClose={() => undefined}
        testId="terminal-tile-1"
      />,
    );

    expect(screen.getByTestId("terminal-tile-1").textContent).toContain(
      "This terminal is permanently closed.",
    );
  });

  it("tells a Terminal-interface Agent owner the Agent survives its Host", () => {
    render(
      <TerminalDeadTileBanner
        reason="host-unreachable"
        hostLabel="mac-mini"
        ownerKind="agent"
        destroyedLine={null}
        onClose={() => undefined}
        testId="agent-tile-1"
      />,
    );

    const text = screen.getByTestId("agent-tile-1").textContent;
    // Unavailable until the Host returns - not destroyed.
    expect(text).toContain("unavailable until that host is back");
    expect(text).toContain("agent and its transcript are kept");
    // Closing the tab must not read as deleting the Agent.
    expect(text).toContain("only removes it from the canvas");
    expect(text).not.toContain("permanently closed");
  });

  it("reports an agent with no record without naming a host or a cause", () => {
    render(
      <TerminalDeadTileBanner
        reason="record-unavailable"
        hostLabel="mac-mini"
        ownerKind="agent"
        destroyedLine={null}
        onClose={() => undefined}
        testId="agent-tile-1"
      />,
    );

    const report = screen.getByTestId("report-context");
    expect(report.getAttribute("data-title")).toBe("Agent could not be loaded");
    expect(report.getAttribute("data-message")).toBe(
      "The agent's record is not available on this device.",
    );
  });

  it("says who destroyed the sandbox and when, for a terminal or an agent", () => {
    for (const ownerKind of ["terminal", "agent"] as const) {
      render(
        <TerminalDeadTileBanner
          reason="sandbox-destroyed"
          hostLabel="e2e-sbx-win2"
          ownerKind={ownerKind}
          destroyedLine="e2e-sbx-win2 was destroyed by you at 11:01."
          onClose={() => undefined}
          testId={`tile-${ownerKind}`}
        />,
      );

      const text = screen.getByTestId(`tile-${ownerKind}`).textContent;
      expect(text).toContain("e2e-sbx-win2 was destroyed by you at 11:01.");
      expect(text).not.toContain("unreachable");
      expect(text).not.toContain("permanently closed");
    }
  });

  it("tells an agent on a stopped sandbox to start it", () => {
    render(
      <TerminalDeadTileBanner
        reason="sandbox-stopped"
        hostLabel="e2e-sbx-p1"
        ownerKind="agent"
        destroyedLine={null}
        onClose={() => undefined}
        testId="agent-tile-stopped"
      />,
    );

    const text = screen.getByTestId("agent-tile-stopped").textContent;
    expect(text).toContain(
      "e2e-sbx-p1 is stopped. Start it to use this terminal again.",
    );
    expect(text).not.toContain("unreachable");
  });

  it("tells a terminal on a stopped sandbox to start it, not that it is permanently closed", () => {
    render(
      <TerminalDeadTileBanner
        reason="sandbox-stopped"
        hostLabel="e2e-sbx-p1"
        ownerKind="terminal"
        destroyedLine={null}
        onClose={() => undefined}
        testId="terminal-tile-1"
      />,
    );

    expect(screen.getByTestId("terminal-tile-1").textContent).toContain(
      "e2e-sbx-p1 is stopped. Start it to use this terminal again.",
    );
    expect(screen.getByTestId("terminal-tile-1").textContent).not.toContain(
      "permanently closed",
    );
  });

  it("keeps the close action available on both variants", () => {
    render(
      <TerminalDeadTileBanner
        reason="host-unreachable"
        hostLabel="h"
        ownerKind="agent"
        destroyedLine={null}
        onClose={() => undefined}
        testId="t-agent"
      />,
    );
    expect(screen.getByRole("button", { name: "Close tab" })).toBeTruthy();
  });
});

describe("<ChatDeadTileBanner />", () => {
  it("offers to move the chat and names the offline host (host-offline)", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="host-offline"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead"
        className={undefined}
      />,
    );

    expect(screen.getByTestId("chat-dead").textContent).toContain(
      'Continue this worker on another computer while "mac-mini" is offline.',
    );
    expect(screen.getByTestId("chat-dead").textContent).not.toContain(
      "on this device",
    );
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    // "thread" is outside the approved vocabulary.
    expect(screen.getByTestId("chat-dead").textContent).not.toContain(
      "Continue this thread",
    );
  });

  it("says the host unquoted when no label has resolved, never a raw id (host-offline)", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel={null}
        reason="host-offline"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-null"
        className={undefined}
      />,
    );

    const text = screen.getByTestId("chat-dead-null").textContent;
    expect(text).toContain("the host");
    expect(text).not.toContain('"');
  });

  // A reachable host can still have nothing to serve for this
  // chat (`chat.subscribe` terminated CHAT_NOT_VISIBLE) - "is offline" would
  // be false here, so this variant must say something else while keeping
  // the same Clone offer and two-Agents disclosure.
  it("does NOT claim the host is offline when the chat itself is confirmed absent", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="chat-not-visible"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-absent"
        className={undefined}
      />,
    );

    const text = screen.getByTestId("chat-dead-absent").textContent;
    expect(text).toContain(
      `This worker's history isn't available on "mac-mini". Continuing here creates a new bot on the connected computer. This one stays on "mac-mini".`,
    );
    expect(text).not.toContain("is offline");
    expect(text).toContain("history isn't available");
    // ...and it is still talking about ANOTHER machine, which is the whole
    // reason the same-host case below cannot reuse it.
    expect(text).toContain("mac-mini");
  });

  // The connected computer answered, so promising a return to it would mislead.
  it("names no host, and no bound-host disclosure, when this device's own host answered that the chat is not here", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="chat-not-on-this-host"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-here"
        className={undefined}
      />,
    );

    const text = screen.getByTestId("chat-dead-here").textContent;
    expect(text).toContain("no longer on this host");
    expect(text).not.toContain("mac-mini");
    expect(text).not.toContain("is offline");
    expect(text).not.toContain("This one stays on");
    // The published copy is named, so the reader knows what they are reading.
    expect(text).toContain("last published copy");
    // The Clone offer survives the reword - a copy with no way forward is
    // what this banner exists to avoid.
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  // The banner appears (and swaps between reasons) mid-session with no focus
  // move, and WHICH of the three truths is on screen lives only in this
  // sentence. A state a screen reader is never told about is a state that
  // does not exist for that reader - so the copy has to reach the accessible
  // tree as a live region, not just as pixels.
  // multi-host-chats record layer: the taxonomy's final member. The only one
  // that is not about a HOST at all - the chat exists, its host is fine, and
  // what changed is this viewer's entitlement. Naming a host here would send
  // the reader to inspect a perfectly healthy machine.
  it("says the agent is no longer shared, names no host, and offers no clone", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="chat-no-longer-shared"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-revoked"
        className={undefined}
      />,
    );

    const banner = screen.getByTestId("chat-dead-revoked");
    const text = banner.textContent;
    expect(text).toContain("no longer shared with you");
    expect(text).not.toContain("mac-mini");
    expect(text).not.toContain("is offline");
    expect(text).not.toContain("This one stays on");
    // Every OTHER reason ends in "clone it and carry on". This one cannot: the
    // clone would have to read a transcript the server just stopped serving
    // this viewer, so the button would be an invitation to a failure.
    // Ablation: render the Clone button unconditionally and this goes red.
    expect(
      screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
    ).toBeNull();
    // The reason still reaches the DOM for the canvas tests to key on.
    expect(banner.getAttribute("data-reason")).toBe("chat-no-longer-shared");
  });

  it.each([
    ["host-offline", "Continue this worker"],
    ["chat-not-visible", "history isn't available"],
    ["chat-not-on-this-host", "no longer on this host"],
    ["chat-no-longer-shared", "no longer shared with you"],
  ] as const)(
    "exposes the %s state through an announced live region",
    (reason, phrase) => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="mac-mini"
          reason={reason}
          ownedByViewer
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy={false}
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId={`chat-dead-${reason}`}
          className={undefined}
        />,
      );

      expect(screen.getByRole("status").textContent).toContain(phrase);
    },
  );

  // Shared-chat support: a collaborator's chat reaches this banner because the
  // owner's machine can never appear in the viewer's host directory - every
  // "unreachable" verdict for it is a fact about THIS account's fleet, not
  // evidence the machine is off. The pre-existing copy asserted exactly that
  // liveness ("is offline") about a raw host id, which is the misleading
  // banner this arm exists to replace.
  describe("collaborator-owned chat (ownedByViewer=false)", () => {
    it("says whose worker it is, claims no liveness, and names no host", () => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="085b919a-f0a6-42e5-b05e-241738d3dd6a"
          reason="host-offline"
          ownedByViewer={false}
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId="chat-dead-foreign"
          className={undefined}
        />,
      );

      const text = screen.getByTestId("chat-dead-foreign").textContent;
      expect(text).toContain("belongs to another collaborator");
      expect(text).toContain("last published copy");
      // The two claims this copy must NOT make: the machine's liveness, and
      // a host id label the reader can do nothing with.
      expect(text).not.toContain("is offline");
      expect(text).not.toContain("085b919a-f0a6-42e5-b05e-241738d3dd6a");
      // An editor keeps the way out - the host's fork path deliberately
      // permits a cross-user source in a shared epic.
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    });

    it.each([
      [
        "host-offline" as const,
        "Ada Lovelace",
        "Ada's Mac",
        "This worker belongs to Ada Lovelace and runs on their computer, which isn't connected here. Showing the last published copy. Cloning creates your own bot on Ada's Mac.",
      ],
      [
        "host-offline" as const,
        null,
        null,
        "This worker belongs to another collaborator and runs on their computer, which isn't connected here. Showing the last published copy. Cloning creates your own bot on the connected computer.",
      ],
      [
        "chat-not-visible" as const,
        "Ada Lovelace",
        "Ada's Mac",
        "This worker belongs to Ada Lovelace, and its history isn't available here. Showing the last published copy. Cloning creates your own bot on Ada's Mac.",
      ],
      [
        "chat-not-on-this-host" as const,
        null,
        null,
        "This worker belongs to another collaborator, and its history isn't available here. Showing the last published copy. Cloning creates your own bot on the connected computer.",
      ],
    ])(
      "names the collaborator and the clone target for %s (%s, %s)",
      (reason, ownerName, cloneTargetLabel, sentence) => {
        render(
          <ChatDeadTileBanner
            chatKind="agent"
            hostLabel="085b919a-f0a6-42e5-b05e-241738d3dd6a"
            reason={reason}
            ownedByViewer={false}
            ownerName={ownerName}
            cloneTargetLabel={cloneTargetLabel}
            environmentOwned={false}
            showsPublishedCopy
            continueTargetLabel={null}
            onDeleteCopy={null}
            actionPending={false}
            onAction={() => undefined}
            testId="chat-dead-foreign-named"
            className={undefined}
          />,
        );

        expect(
          screen.getByTestId("chat-dead-foreign-named").textContent,
        ).toContain(sentence);
      },
    );

    // The first cut claimed "showing the last published
    // copy" unconditionally, but the live tile mounts this banner above a
    // load state or a cached live session - the claim must follow the
    // mounting surface's presentation, not the reason.
    it("claims no published copy when the mounting surface shows none", () => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="some-host-id"
          reason="host-offline"
          ownedByViewer={false}
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy={false}
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId="chat-dead-foreign-no-copy"
          className={undefined}
        />,
      );

      const text = screen.getByTestId("chat-dead-foreign-no-copy").textContent;
      expect(text).toContain("belongs to another collaborator");
      expect(text).not.toContain("published copy");
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    });

    // `chat-not-visible` / `chat-not-on-this-host` are
    // picked only after a reachable host ANSWERED, so the foreign sentence
    // must keep the missing-history fact there - "isn't connected" would
    // invert the evidence.
    it("keeps the missing-history fact - not a connectivity claim - when a host answered", () => {
      for (const reason of [
        "chat-not-visible",
        "chat-not-on-this-host",
      ] as const) {
        const { unmount } = render(
          <ChatDeadTileBanner
            chatKind="agent"
            hostLabel="mac-mini"
            reason={reason}
            ownedByViewer={false}
            ownerName={null}
            cloneTargetLabel={null}
            environmentOwned={false}
            showsPublishedCopy
            continueTargetLabel={null}
            onDeleteCopy={null}
            actionPending={false}
            onAction={() => undefined}
            testId={`chat-dead-foreign-${reason}`}
            className={undefined}
          />,
        );

        const text = screen.getByTestId(
          `chat-dead-foreign-${reason}`,
        ).textContent;
        expect(text).toContain("belongs to another collaborator");
        expect(text).toContain("history isn't available");
        expect(text).not.toContain("isn't connected");
        expect(text).not.toContain("mac-mini");
        unmount();
      }
    });

    it("keeps the revoked copy for a collaborator chat - that reason is about the viewer, not a host", () => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="mac-mini"
          reason="chat-no-longer-shared"
          ownedByViewer={false}
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy={false}
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId="chat-dead-foreign-revoked"
          className={undefined}
        />,
      );

      const text = screen.getByTestId("chat-dead-foreign-revoked").textContent;
      expect(text).toContain("no longer shared with you");
      expect(text).not.toContain("belongs to another collaborator");
    });
  });

  // The report rides along invisibly, so it can drift from the sentence
  // without anyone noticing. For the two reasons a host ANSWERED on, claiming
  // a disconnected host would file a ticket contradicting the screen.
  it("files a foreign-owner report that matches the reason on screen", () => {
    for (const reason of [
      "chat-not-visible",
      "chat-not-on-this-host",
    ] as const) {
      const { unmount } = render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="mac-mini"
          reason={reason}
          ownedByViewer={false}
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId={`chat-dead-report-${reason}`}
          className={undefined}
        />,
      );

      const report = screen.getByTestId("report-context");
      expect(report.getAttribute("data-message")).not.toContain(
        "isn't connected",
      );
      expect(report.getAttribute("data-message")).toContain("history");
      unmount();
    }

    // The unreachable arm keeps the connectivity claim, which is true there.
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="host-offline"
        ownedByViewer={false}
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-report-offline"
        className={undefined}
      />,
    );
    expect(
      screen.getByTestId("report-context").getAttribute("data-message"),
    ).toContain("isn't connected here");
  });
});

describe("<ChatDeadTileBanner /> for a team environment's chat (environmentOwned)", () => {
  const HOST_FACT = "This worker's host isn't available.";

  it("distinguishes an unavailable host from missing history, with the copy shown", () => {
    for (const reason of [
      "host-offline",
      "chat-not-visible",
      "chat-not-on-this-host",
    ] as const) {
      const testId = `chat-dead-env-${reason}`;
      const { unmount } = render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="team-computer"
          reason={reason}
          ownedByViewer={false}
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned
          showsPublishedCopy
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId={testId}
          className={undefined}
        />,
      );

      const text = screen.getByTestId(testId).textContent;
      const fact =
        reason === "host-offline"
          ? HOST_FACT
          : "This worker's history isn't available here.";
      expect(text).toContain(`${fact} Showing the last published copy.`);
      expect(text).not.toContain("collaborator");
      expect(text).not.toContain("Cloning creates");
      expect(text).not.toContain("team-computer");
      if (reason !== "host-offline") {
        expect(
          screen.getByTestId("report-context").getAttribute("data-message"),
        ).toBe(
          reason === "chat-not-visible"
            ? "The agent's history could not be found on its bound host."
            : "The connected host answered that it no longer has this agent's history.",
        );
      }
      unmount();
    }
  });

  it("claims no published copy when the mounting surface shows none, and outranks the own-chat copy", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="mac-mini"
        reason="host-offline"
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-env-live"
        className={undefined}
      />,
    );

    const text = screen.getByTestId("chat-dead-env-live").textContent;
    expect(text).toContain(HOST_FACT);
    expect(text).not.toContain("published copy");
    expect(text).not.toContain("mac-mini");
  });

  it("files a report that names the host without assuming its kind", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="team-computer"
        reason="host-offline"
        ownedByViewer={false}
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned
        showsPublishedCopy
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-env-report"
        className={undefined}
      />,
    );

    const report = screen.getByTestId("report-context");
    expect(report.getAttribute("data-title")).toBe(
      "Agent host isn't available",
    );
    expect(report.getAttribute("data-message")).toBe(
      "The agent's host isn't available.",
    );
  });

  it("keeps the revoked-access copy, which is about the viewer and not about any host", () => {
    render(
      <ChatDeadTileBanner
        chatKind="agent"
        hostLabel="team-sandbox"
        reason="chat-no-longer-shared"
        ownedByViewer={false}
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned
        showsPublishedCopy
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-env-revoked"
        className={undefined}
      />,
    );

    const text = screen.getByTestId("chat-dead-env-revoked").textContent;
    expect(text).toContain("no longer shared with you");
    expect(text).not.toContain(HOST_FACT);
  });

  describe("removed sandbox continue target", () => {
    it("names the sandbox the agent continues on, in the sentence and on the button", () => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel="l-e2e-team-f11"
          reason="sandbox-removed"
          ownedByViewer
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned
          showsPublishedCopy
          actionPending={false}
          onAction={() => undefined}
          continueTargetLabel="l-e2e-team-e7"
          onDeleteCopy={null}
          testId="chat-dead-sandbox-removed"
          className={undefined}
        />,
      );

      const banner = screen.getByTestId("chat-dead-sandbox-removed");
      expect(banner.textContent).toContain("l-e2e-team-f11");
      expect(banner.textContent).toContain(
        "was removed. Continue this worker on l-e2e-team-e7, with its history.",
      );
      expect(banner.textContent).not.toContain("your sandbox");
      expect(
        screen.getByRole("button", { name: "Continue on l-e2e-team-e7" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Continue here" }),
      ).toBeNull();
    });

    it("opens with the agent's sandbox, not 'the host', while the host label is unresolved", () => {
      render(
        <ChatDeadTileBanner
          chatKind="agent"
          hostLabel={null}
          reason="sandbox-removed"
          ownedByViewer
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned
          showsPublishedCopy
          actionPending={false}
          onAction={() => undefined}
          continueTargetLabel="l-e2e-team-e7"
          onDeleteCopy={null}
          testId="chat-dead-sandbox-removed-unlabelled"
          className={undefined}
        />,
      );

      const text = screen.getByTestId(
        "chat-dead-sandbox-removed-unlabelled",
      ).textContent;
      expect(text).toContain(
        "This worker's sandbox was removed. Continue this worker on l-e2e-team-e7, with its history.",
      );
      expect(text).not.toContain("the host");
    });
  });
});

describe("the chat banners name the chat by its kind", () => {
  function renderBanner(input: {
    readonly chatKind: ChatTitleKind;
    readonly reason: ChatDeadTileBannerReason;
    readonly ownedByViewer: boolean;
    readonly environmentOwned: boolean;
    readonly hostLabel: string | null;
  }): string {
    render(
      <ChatDeadTileBanner
        chatKind={input.chatKind}
        hostLabel={input.hostLabel}
        reason={input.reason}
        ownedByViewer={input.ownedByViewer}
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={input.environmentOwned}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="named-banner"
        className={undefined}
      />,
    );
    return screen.getByTestId("named-banner").textContent;
  }

  it.each(["bot", "thread"] as const)(
    "says 'this %s' in the own-chat host-offline sentence, and keeps the button words",
    (kind) => {
      const text = renderBanner({
        chatKind: kind,
        reason: "host-offline",
        ownedByViewer: true,
        environmentOwned: false,
        hostLabel: "mac-mini",
      });
      expect(text).toContain(
        `Continue this ${kind} on another computer while "mac-mini" is offline.`,
      );
      expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    },
  );

  it.each(["bot", "thread"] as const)(
    "says 'This %s' for a collaborator's chat",
    (kind) => {
      const text = renderBanner({
        chatKind: kind,
        reason: "host-offline",
        ownedByViewer: false,
        environmentOwned: false,
        hostLabel: null,
      });
      expect(text).toContain(`This ${kind} belongs to another collaborator`);
    },
  );

  it.each(["bot", "thread"] as const)(
    "says 'This %s' for a team environment's chat",
    (kind) => {
      const text = renderBanner({
        chatKind: kind,
        reason: "host-offline",
        ownedByViewer: false,
        environmentOwned: true,
        hostLabel: "team-computer",
      });
      expect(text).toContain(`This ${kind}'s host isn't available.`);
    },
  );

  it("names the kind in the history-gone, no-longer-shared and removed-sandbox sentences", () => {
    const own = (chatKind: ChatTitleKind, reason: ChatDeadTileBannerReason) =>
      renderBanner({
        chatKind,
        reason,
        ownedByViewer: true,
        environmentOwned: false,
        hostLabel: null,
      });
    expect(own("bot", "chat-no-longer-shared")).toContain(
      "This bot is no longer shared with you.",
    );
    cleanup();
    expect(own("thread", "chat-not-on-this-host")).toContain(
      "This thread's history is no longer on this host.",
    );
    cleanup();
    expect(own("bot", "sandbox-removed")).toContain(
      "This bot's sandbox was removed.",
    );
  });

  it("an unsettled chat still reads agent", () => {
    const text = renderBanner({
      chatKind: "chat",
      reason: "host-offline",
      ownedByViewer: true,
      environmentOwned: false,
      hostLabel: "mac-mini",
    });
    expect(text).toContain("Continue this agent on another computer");
  });
});

describe("<ChatCatchingUpBanner />", () => {
  it.each([
    [
      "bot",
      "transfer",
      "Moving this bot to its sandbox. It goes live here when ready.",
    ],
    [
      "thread",
      "transfer",
      "Moving this thread to its sandbox. It goes live here when ready.",
    ],
    ["bot", "final-publication", "Saving this bot's latest messages."],
    ["thread", "final-publication", "Saving this thread's latest messages."],
    ["chat", "final-publication", "Saving this agent's latest messages."],
    ["bot", "indexing", "The latest messages appear here in a moment."],
  ] as const)("%s / %s says %s", (chatKind, reason, line) => {
    render(
      <ChatCatchingUpBanner
        reason={reason}
        chatKind={chatKind}
        testId="catching-up"
      />,
    );
    // The spinner prints its own glyphs ahead of the words.
    expect(
      screen
        .getByTestId("catching-up")
        .textContent.endsWith(`Catching up. ${line}`),
    ).toBe(true);
  });
});

describe("<ChatDeadTileBanner />: the clone is always a bot", () => {
  const REASONS = ["chat-not-visible", "chat-not-on-this-host"] as const;

  function bannerText(
    reason: "host-offline" | "chat-not-visible" | "chat-not-on-this-host",
    chatKind: "bot" | "thread" | "agent",
  ): string {
    render(
      <ChatDeadTileBanner
        chatKind={chatKind}
        hostLabel="mac-mini"
        reason={reason}
        ownedByViewer
        ownerName={null}
        cloneTargetLabel={null}
        environmentOwned={false}
        showsPublishedCopy={false}
        continueTargetLabel={null}
        onDeleteCopy={null}
        actionPending={false}
        onAction={() => undefined}
        testId="chat-dead-kind"
        className={undefined}
      />,
    );
    return screen.getByTestId("chat-dead-kind").textContent;
  }

  it.each(["bot", "thread", "agent"] as const)(
    "labels the button Clone, never Clone agent, for a %s",
    (chatKind) => {
      for (const reason of REASONS) {
        bannerText(reason, chatKind);
        expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: /^Clone agent$/ }),
        ).toBeNull();
        cleanup();
      }
    },
  );

  it("says a thread's clone creates a new bot, while the sentence about the chat names the thread", () => {
    const text = bannerText("chat-not-visible", "thread");
    expect(text).toContain(
      `This thread's history isn't available on "mac-mini". Continuing here creates a new bot on the connected computer. This one stays on "mac-mini".`,
    );
  });

  it("says a bot's host-offline sentence names the bot and the button offers Change host", () => {
    const text = bannerText("host-offline", "bot");
    expect(text).toContain(
      'Continue this bot on another computer while "mac-mini" is offline.',
    );
  });

  it("says the published-copy clone clause is your own bot for every kind", () => {
    for (const chatKind of ["bot", "thread", "agent"] as const) {
      render(
        <ChatDeadTileBanner
          chatKind={chatKind}
          hostLabel="mac-mini"
          reason="host-offline"
          ownedByViewer={false}
          ownerName="Ada Lovelace"
          cloneTargetLabel="Ada's Mac"
          environmentOwned={false}
          showsPublishedCopy
          continueTargetLabel={null}
          onDeleteCopy={null}
          actionPending={false}
          onAction={() => undefined}
          testId="chat-dead-copy"
          className={undefined}
        />,
      );
      const text = screen.getByTestId("chat-dead-copy").textContent;
      expect(text).toContain("Cloning creates your own bot on Ada's Mac.");
      expect(text).not.toMatch(/Cloning creates your own (agent|thread)/);
      cleanup();
    }
  });

  it("says a thread's cloning of a missing-history chat creates a new bot from the copy", () => {
    expect(bannerText("chat-not-on-this-host", "thread")).toContain(
      "This thread's history is no longer on this host. Showing the last published copy; cloning creates a new bot from it.",
    );
  });
});

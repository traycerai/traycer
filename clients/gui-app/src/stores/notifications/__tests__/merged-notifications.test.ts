import { describe, expect, it } from "vitest";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV111,
  HostNotificationsCloudFeedRowV116,
} from "@traycer/protocol/host/notifications/contracts";
import {
  appLocalFeedId,
  rowFromAppLocalEntry,
  rowFromCloudFeedRow,
  rowFromHostEntry,
} from "@/stores/notifications/merged-notifications";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import { notificationSummaryContribution } from "@/lib/notifications/dropped-notification-kinds";
import { EVERY_SEVERITY_COUNTED } from "@/lib/notifications/notification-count-gate";
import type { AppLocalNotificationEntry } from "@/stores/notifications/app-local-notifications-store";
import type { HostNotificationFeedEntry } from "@/stores/notifications/host-notifications-store";
import { collabInviteRow } from "./collab-invite-row-fixture";
import { CONNECTOR_APPROVED_ROW } from "./connector-approved-row-fixture";

function hostEntry(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "approval.requested",
    sourceRef: "approval-1",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      approvalId: "approval-1",
    },
  };
}

function appLocalEntry(
  id: string,
  updatedAt: number,
  readAt: number | null,
): AppLocalNotificationEntry {
  return {
    id,
    originHostId: "host-a",
    updatedAt,
    readAt,
    kind: "stream.transport.error",
    sourceRef: id,
    payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    message: "Agent stream closed unexpectedly",
    detail: null,
    displayedUpdatedAt: null,
  };
}

describe("merged notifications feed", () => {
  it("derives actionable approval payloads from host entries", () => {
    expect(rowFromHostEntry(hostEntry("approval", 10, null)).payload).toEqual({
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      approvalId: "approval-1",
      sessionId: undefined,
      artifactId: undefined,
    });
  });

  it("targets the terminal agent from TUI completion rows", () => {
    const entry: HostNotificationEntry = {
      id: "agent.stopped:tui-1",
      updatedAt: 10,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "tui-1",
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "tui-1",
      payload: {
        kind: "epic",
        epicId: "epic-1",
        tuiAgentId: "tui-1",
        agentName: "Terminal agent",
        taskTitle: "Checkout notifications",
        outcome: "completed",
      },
    };

    const row = rowFromHostEntry(entry);
    expect(row.payload).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "tui-1",
    });
    expect(row.agentSurface).toBe("tui");
  });

  describe("a row's chat sender", () => {
    const sender = {
      chatKind: "thread",
      hostId: "host-a",
      bot: { chatId: "bot-1", title: "Docs bot", appearance: null },
    };

    const approvalWithSender = (): HostNotificationFeedEntry => ({
      id: "approval",
      updatedAt: 10,
      readAt: null,
      kind: "approval.requested",
      sourceRef: "approval-1",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        approvalId: "approval-1",
        sender,
      },
    });

    it("is read from a host entry's payload", () => {
      const row = rowFromHostEntry(approvalWithSender());

      expect(row.chatSender).toEqual(sender);
    });

    it("is read from a cloud row's entry payload", () => {
      const row = rowFromCloudFeedRow({
        entryId: "entry-sender",
        originHostId: "host-a",
        coalesceKey: "approval.requested:chat-1",
        entry: approvalWithSender(),
        presentation: { epicTitle: null, chatTitle: null },
      });

      expect(row.chatSender).toEqual(sender);
    });

    const withoutApprovalId = (): HostNotificationFeedEntry => ({
      id: "approval",
      updatedAt: 10,
      readAt: null,
      kind: "approval.requested",
      sourceRef: "approval-1",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        sender,
      },
    });

    it("is none on a malformed approval, which also has no route", () => {
      const row = rowFromHostEntry(withoutApprovalId());

      expect(row.payload).toBeNull();
      expect(row.chatSender ?? null).toBeNull();
    });

    it("is none on a malformed cloud approval", () => {
      const row = rowFromCloudFeedRow({
        entryId: "entry-malformed",
        originHostId: "host-a",
        coalesceKey: "approval.requested:chat-1",
        entry: withoutApprovalId(),
        presentation: { epicTitle: null, chatTitle: null },
      });

      expect(row.chatSender ?? null).toBeNull();
    });

    const browserEntry = (): HostNotificationFeedEntry => ({
      id: "browser-1",
      updatedAt: 10,
      readAt: null,
      kind: "browser.human.needed",
      sourceRef: "session-1",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "browser_human_needed",
        epicId: "epic-1",
        chatId: "chat-1",
        sessionId: "session-1",
        tabId: "tab-1",
        reason: "sign in",
        sender,
      },
    });

    it("names the chat that asked on a browser request, and keeps its sender, from a host entry", () => {
      const row = rowFromHostEntry(browserEntry());

      expect(row.payload).toMatchObject({
        kind: "browserSession",
        sessionId: "session-1",
        tabId: "tab-1",
        requestingChatId: "chat-1",
      });
      expect(row.chatSender).toEqual(sender);
    });

    it("names the chat that asked on a browser request, and keeps its sender, from a cloud row", () => {
      const row = rowFromCloudFeedRow({
        entryId: "entry-browser",
        originHostId: "host-a",
        coalesceKey: "browser.human.needed:session-1",
        entry: browserEntry(),
        presentation: { epicTitle: null, chatTitle: null },
      });

      expect(row.payload).toMatchObject({ requestingChatId: "chat-1" });
      expect(row.chatSender).toEqual(sender);
    });

    it("files a prompt under its payload's chat name from a host entry", () => {
      expect(rowFromHostEntry(approvalWithSender()).filedChatTitle).toBe(
        "Deploy checkout fix",
      );
    });

    it("files a cloud prompt under its presentation's chat name before its payload's", () => {
      const cloudRow = (chatTitle: string | null) =>
        rowFromCloudFeedRow({
          entryId: "entry-filed",
          originHostId: "host-a",
          coalesceKey: "approval.requested:chat-1",
          entry: approvalWithSender(),
          presentation: { epicTitle: null, chatTitle },
        });

      expect(cloudRow("Renamed in the cloud").filedChatTitle).toBe(
        "Renamed in the cloud",
      );
      expect(cloudRow(null).filedChatTitle).toBe("Deploy checkout fix");
    });

    it("is none on a terminal agent's row, even when its payload carries one", () => {
      const row = rowFromHostEntry({
        id: "agent.stopped:tui-1",
        updatedAt: 10,
        readAt: null,
        kind: "agent.stopped",
        sourceRef: "tui-1",
        severity: "done",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "tui-1",
        payload: {
          kind: "epic",
          epicId: "epic-1",
          tuiAgentId: "tui-1",
          agentName: "Terminal agent",
          taskTitle: "Checkout notifications",
          outcome: "completed",
          sender,
        },
      });

      expect(row.chatSender).toBeNull();
    });
  });

  it("preserves transcript anchors from failure and qualified Done rows", () => {
    const base: HostNotificationEntry = {
      id: "agent.stopped:chat-1",
      updatedAt: 10,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "chat-1",
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "chat-host",
        agentName: "Agent",
        taskTitle: "Task",
        outcome: "completed",
        messageId: "assistant-message-1",
        backgroundWorkRunning: true,
      },
    };

    const qualifiedDone = rowFromHostEntry(base);
    expect(qualifiedDone.payload).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "chat-host",
      messageId: "assistant-message-1",
      eventId: undefined,
    });
    expect(qualifiedDone.agentSurface).toBe("gui");
    expect(
      rowFromHostEntry({
        ...base,
        id: "agent.failed:chat-1:occurrence-1",
        severity: "failure",
        outcome: "errored",
        payload: {
          ...base.payload,
          outcome: "errored",
          occurrenceId: "occurrence-1",
          messageId: undefined,
          eventId: "send-failed-event-1",
        },
      }).payload,
    ).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "chat-host",
      messageId: undefined,
      eventId: "send-failed-event-1",
    });

    expect(
      rowFromHostEntry({
        ...base,
        payload: {
          ...base.payload,
          backgroundWorkRunning: false,
        },
      }).payload,
    ).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "chat-host",
      messageId: undefined,
      eventId: undefined,
      scrollToEnd: true,
    });
  });

  it("opens the bot's own chat from a bot.service row", () => {
    const entry: HostNotificationFeedEntry = {
      id: "notification-bot-service",
      updatedAt: 10,
      readAt: null,
      kind: "bot.service",
      sourceRef: null,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "bot_service",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Triage bot",
        taskTitle: "Checkout",
        service: "slack",
        cause: "credits",
        account: null,
      },
    };

    expect(rowFromHostEntry(entry).payload).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
    });
  });

  it("labels a paused completed chat row and keeps its Done navigation", () => {
    const row = rowFromHostEntry({
      id: "agent.stopped:chat-1",
      updatedAt: 10,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "chat-1",
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "chat-host",
        agentName: "Agent",
        taskTitle: "Task",
        outcome: "completed",
        messageId: "assistant-message-1",
        eventId: "event-1",
        unverified: true,
      },
    });

    expect(row.body).toBe("Agent • Paused, not verified");
    expect(row.severity).toBe("done");
    expect(row.outcome).toBe("completed");
    expect(row.payload).toEqual({
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "chat-host",
      messageId: undefined,
      eventId: undefined,
      scrollToEnd: true,
    });
  });

  it("uses embedded cloud payload titles when the presentation snapshot is absent", () => {
    const embedded: HostNotificationsCloudFeedRow = {
      entryId: "entry-legacy",
      originHostId: "host-a",
      coalesceKey: "agent.stopped:legacy",
      entry: {
        id: "agent.stopped:legacy",
        updatedAt: 10,
        readAt: null,
        kind: "agent.stopped",
        sourceRef: "legacy",
        severity: "done",
        outcome: "completed",
        epicId: "epic-legacy",
        chatId: "chat-legacy",
        payload: {
          kind: "chat",
          epicId: "epic-legacy",
          chatId: "chat-legacy",
          agentName: "Legacy agent",
          taskTitle: "Legacy task",
          outcome: "completed",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };

    expect(rowFromCloudFeedRow(embedded)).toMatchObject({
      title: "Legacy task",
      body: "Legacy agent • Done",
    });
    expect(
      rowFromCloudFeedRow({
        ...embedded,
        entryId: "entry-untitled",
        coalesceKey: "agent.stopped:untitled",
        entry: {
          ...embedded.entry,
          id: "agent.stopped:untitled",
          sourceRef: "untitled",
          payload: {
            kind: "chat",
            epicId: "epic-legacy",
            chatId: "chat-legacy",
            outcome: "completed",
          },
        },
      }),
    ).toMatchObject({
      title: "Task",
      body: "Agent • Done",
    });
  });

  it("uses the cloud task title as the header with the chat title as fallback", () => {
    const cloudRow: HostNotificationsCloudFeedRow = {
      entryId: "entry-completed",
      originHostId: "host-a",
      coalesceKey: "agent.stopped:chat-1",
      entry: {
        id: "agent.stopped:chat-1",
        updatedAt: 10,
        readAt: null,
        kind: "agent.stopped",
        sourceRef: "chat-1",
        severity: "done",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "chat",
          epicId: "epic-1",
          chatId: "chat-1",
          agentName: "Test Code Execution",
          taskTitle: "Stale task title",
          outcome: "completed",
        },
      },
      presentation: {
        epicTitle: "Notification improvements",
        chatTitle: "Test Code Execution",
      },
    };

    expect(rowFromCloudFeedRow(cloudRow)).toMatchObject({
      title: "Notification improvements",
      body: "Test Code Execution • Done",
    });
    expect(
      rowFromCloudFeedRow({
        ...cloudRow,
        presentation: {
          ...cloudRow.presentation,
          epicTitle: "",
        },
      }),
    ).toMatchObject({
      title: "Test Code Execution",
      body: "Test Code Execution • Done",
    });
    expect(
      rowFromCloudFeedRow({
        ...cloudRow,
        presentation: {
          epicTitle: "",
          chatTitle: "",
        },
      }),
    ).toMatchObject({
      title: "Stale task title",
      body: "Test Code Execution • Done",
    });
  });

  it("shows a feed invitation title with its collaboration context", () => {
    expect(
      rowFromCloudFeedRow(
        collabInviteRow({ entryId: "global", epicId: "epic-1", readAt: null }),
      ),
    ).toMatchObject({
      title: "Roadmap",
      body: "Alice invited you to collaborate",
    });
  });

  it("uses the task title in host notification copy", () => {
    const base = {
      id: "notification-1",
      updatedAt: 10,
      readAt: null,
      sourceRef: "agent-1",
      epicId: "epic-1",
      chatId: "chat-1",
    } as const;
    const stopped: HostNotificationEntry = {
      ...base,
      kind: "agent.stopped",
      severity: "done",
      outcome: "completed",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        outcome: "completed",
      },
    };
    const rateLimited: HostNotificationEntry = {
      ...base,
      kind: "agent.stopped",
      severity: "failure",
      outcome: "errored",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        outcome: "errored",
        code: "RATE_LIMIT",
      },
    };
    const stalled: HostNotificationEntry = {
      ...base,
      kind: "agent.stalled",
      severity: "failure",
      outcome: "errored",
      payload: {
        kind: "agent_stalled",
        epicId: "epic-1",
        chatId: "chat-1",
        agentId: "chat-1",
        agentName: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        reason: "provider_buffering",
        title: "Provider is buffering",
        outcome: "errored",
      },
    };
    const workspaceFailure: HostNotificationEntry = {
      ...base,
      kind: "workspace.operation.failed",
      severity: "failure",
      outcome: "errored",
      payload: {
        kind: "workspace_operation_failed",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        operation: "provision",
        title: "Worktree creation failed",
        message: "Couldn't create worktree.",
        outcome: "errored",
      },
    };
    const interviewPayload = {
      kind: "interview" as const,
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      interviewBlockId: "block-1",
    };
    const interviewWaiting: HostNotificationEntry = {
      ...base,
      kind: "interview.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: interviewPayload,
    };
    // resolvedAt is the only resolved/unresolved signal for this kind
    // (outcome is always null) - presentation must branch on that field alone.
    const interviewResolved: HostNotificationEntry = {
      ...base,
      id: "notification-interview-resolved",
      kind: "interview.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: 99,
      payload: interviewPayload,
    };
    const approvalPayload = {
      kind: "approval" as const,
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      approvalId: "approval-1",
    };
    const approvalWaiting: HostNotificationEntry = {
      ...base,
      id: "notification-approval-waiting",
      kind: "approval.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: approvalPayload,
    };
    const feedbackDraftWaiting: HostNotificationFeedEntry = {
      ...base,
      id: "notification-feedback-draft",
      kind: "feedback.drafted",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: {
        kind: "feedback_draft",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        blockId: "block-feedback",
      },
    };
    const requestWaiting: HostNotificationFeedEntry = {
      ...base,
      id: "notification-request-waiting",
      kind: "request.opened",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: {
        kind: "agent_request",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        requestId: "request-1",
        requestKind: "input",
        blockId: "block-1",
      },
    };
    // Same resolvableRequestStatus branch as interview - resolvedAt only.
    const approvalResolved: HostNotificationEntry = {
      ...base,
      id: "notification-approval-resolved",
      kind: "approval.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: 99,
      payload: approvalPayload,
    };

    expect(rowFromHostEntry(stopped)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Done",
    });
    expect(rowFromHostEntry(rateLimited)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Rate limit reached",
    });
    expect(rowFromHostEntry(stalled)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Provider is taking longer than expected",
    });
    expect(rowFromHostEntry(workspaceFailure)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Worktree creation failed",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    });
    expect(rowFromHostEntry(interviewWaiting)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Question waiting",
    });
    expect(rowFromHostEntry(interviewResolved)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Question resolved",
    });
    expect(rowFromHostEntry(approvalWaiting)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Approval requested",
    });
    expect(rowFromHostEntry(feedbackDraftWaiting)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Feedback draft to review",
      payload: {
        kind: "feedbackDraft",
        epicId: "epic-1",
        chatId: "chat-1",
        blockId: "block-feedback",
      },
    });
    expect(rowFromHostEntry(requestWaiting)).toMatchObject({
      title: "Checkout notifications",
      hostKind: "request.opened",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        requestId: "request-1",
        requestBlockId: "block-1",
      },
    });
    expect(rowFromHostEntry(approvalResolved)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Approval resolved",
    });
  });

  it("renders safe semantic failure copy without exposing raw messages", () => {
    const base = {
      id: "notification-semantic",
      updatedAt: 10,
      readAt: null,
      sourceRef: "agent-1",
      epicId: "epic-1",
      chatId: "chat-1",
      kind: "agent.stopped",
      severity: "failure",
      outcome: "errored",
    } as const;
    const entry = (
      reason: string | undefined,
      code: string,
      providerId: string | undefined,
    ): HostNotificationEntry => ({
      ...base,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Debug notifications",
        taskTitle: "Notification errors",
        outcome: "errored",
        code,
        message: "raw /Users/alice/private-path and provider output",
        reason,
        providerId,
      },
    });

    expect(
      rowFromHostEntry(entry("auth", "auth", "claude-code")),
    ).toMatchObject({
      body: "Debug notifications • Claude Code is signed out. Reconnect to continue.",
    });
    expect(
      rowFromHostEntry(entry("rate_limit", "future-code", "claude-code")),
    ).toMatchObject({
      body: "Debug notifications • Claude Code rate limit reached",
    });
    expect(
      rowFromHostEntry(entry("future-reason", "future-code", undefined)),
    ).toMatchObject({
      body: "Debug notifications • Failed",
    });
    expect(rowFromHostEntry(entry(undefined, "auth", undefined))).toMatchObject(
      {
        body: "Debug notifications • Provider is signed out. Reconnect to continue.",
      },
    );
    expect(
      rowFromHostEntry(entry("auth", "auth", "future-provider")),
    ).toMatchObject({
      body: "Debug notifications • Provider is signed out. Reconnect to continue.",
    });
    expect(
      rowFromHostEntry(entry(undefined, "MISSING_API_KEY", "claude-code")),
    ).toMatchObject({
      body: "Debug notifications • Failed",
    });
  });

  it("presents known typed payloads and degrades unknown ones generically", () => {
    const base = {
      id: "notification-typed",
      updatedAt: 10,
      readAt: null,
      sourceRef: "chat-1",
      epicId: "epic-1",
      chatId: "chat-1",
    } as const;
    // A fully typed payload from a current host: presentation and the
    // navigation deep-link both come from the second-stage semantic parse.
    const typed: HostNotificationEntry = {
      ...base,
      kind: "agent.stopped",
      severity: "done",
      outcome: "completed",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        outcome: "completed",
      },
    };
    expect(rowFromHostEntry(typed)).toMatchObject({
      title: "Checkout notifications",
      body: "Deploy checkout fix • Done",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    });

    // A payload kind from a NEWER host: unknown here, so the row renders
    // generically with no deep-link - it must never vanish or crash
    // presentation.
    const futureShape: HostNotificationEntry = {
      ...base,
      id: "notification-future",
      kind: "agent.stopped",
      severity: "done",
      outcome: "completed",
      payload: {
        kind: "future_shape",
        epicId: "epic-1",
        chatId: "chat-1",
        taskTitle: "Checkout notifications",
        outcome: "completed",
      },
    };
    expect(rowFromHostEntry(futureShape)).toMatchObject({
      title: "Task",
      body: "Agent • Done",
      payload: null,
    });

    // Cross-kind corruption: a well-formed payload under the WRONG row kind
    // must not mint contradictory copy or a deep-link.
    const crossKind: HostNotificationEntry = {
      ...base,
      id: "notification-cross-kind",
      kind: "approval.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Deploy checkout fix",
        taskTitle: "Checkout notifications",
        outcome: "completed",
      },
    };
    expect(rowFromHostEntry(crossKind)).toMatchObject({
      title: "Task",
      body: "Agent • Approval requested",
      payload: null,
    });

    // Wrongly-typed display fields fail the semantic parse and degrade the
    // same way.
    const malformed: HostNotificationEntry = {
      ...base,
      id: "notification-malformed",
      kind: "agent.stopped",
      severity: "done",
      outcome: "completed",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: 42,
        taskTitle: null,
        outcome: "completed",
      },
    };
    expect(rowFromHostEntry(malformed)).toMatchObject({
      title: "Task",
      body: "Agent • Done",
      payload: null,
    });
  });

  it("formats app-local rows with their own payload and kind", () => {
    expect(rowFromAppLocalEntry(appLocalEntry("setup", 10, null))).toEqual({
      feedId: appLocalFeedId("setup"),
      source: "app-local",
      sourceId: "setup",
      createdAt: 10,
      readAt: null,
      title: "Agent stream closed unexpectedly",
      body: "Traycer notification",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      hostKind: null,
      appLocalKind: "stream.transport.error",
      severity: "failure",
      outcome: null,
      resolvedAt: null,
      sourceRef: null,
      originHostId: "host-a",
      category: "system",
    });
  });

  it("projects host resolvedAt and category onto merged rows", () => {
    const unresolved = hostEntry("approval", 10, null);
    expect(rowFromHostEntry(unresolved)).toMatchObject({
      resolvedAt: null,
      category: "task",
      severity: "needs_action",
    });

    // Build a resolved approval row without spreading a union-typed entry
    // (TS loses the `approval.requested` arm under `{...entry, resolvedAt}`).
    const resolved = hostEntry("approval", 10, null);
    expect(
      rowFromHostEntry({
        id: resolved.id,
        updatedAt: resolved.updatedAt,
        readAt: resolved.readAt,
        kind: "approval.requested",
        sourceRef: resolved.sourceRef,
        severity: "needs_action",
        outcome: null,
        resolvedAt: 99,
        epicId: resolved.epicId,
        chatId: resolved.chatId,
        payload: resolved.payload,
      }),
    ).toMatchObject({
      resolvedAt: 99,
      category: "task",
    });
  });

  it("projects a feed invitation as the attention-grade collaboration event", () => {
    const invited = rowFromCloudFeedRow(
      collabInviteRow({ entryId: "global", epicId: "epic-1", readAt: null }),
    );
    expect(invited).toMatchObject({
      category: "collaboration",
      resolvedAt: null,
      severity: "needs_action",
    });
    expect(classifyNotificationLifecycle(invited)).toEqual({
      section: "attention",
      tier: "invitation",
    });

    const commented = rowFromCloudFeedRow({
      entryId: "comment",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "collab:comment:threadCreated:thread-1",
      entry: {
        id: "comment",
        updatedAt: 11,
        readAt: null,
        kind: "collab.thread.created",
        sourceRef: null,
        severity: "info",
        outcome: "completed",
        epicId: "epic-1",
        chatId: null,
        payload: {
          kind: "collab_thread_created",
          epicId: "epic-1",
          artifactType: "spec",
          artifactId: "artifact-1",
          threadId: "thread-1",
          actorName: "Alice",
        },
      },
      presentation: { epicTitle: "Roadmap", chatTitle: null },
    });
    expect(commented).toMatchObject({
      category: "collaboration",
      severity: "info",
    });
    expect(classifyNotificationLifecycle(commented)).toEqual({
      section: "recent",
    });
  });

  it("projects a role change as collaboration on both lanes, not as their task", () => {
    // The row the member is told their own role moved by, which mirrors the
    // task-sharing role change — a `global`, Collaboration row. Both lanes say
    // task, so each has to read the kind for the filter to keep the row under
    // Collaboration; the cloud lane is asserted beside the host one because it
    // is the lane that carries the row between hosts. Its title comes with it:
    // a cloud row prefers the epic and chat titles its producer snapshotted
    // over the composed copy, and this is the first kind the center carries
    // that belongs to no epic, so those titles have to be absent for the
    // member to read what happened.
    const entry = {
      id: "role-1",
      updatedAt: 10,
      readAt: null,
      kind: "team.role.changed",
      sourceRef: null,
      severity: "info",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "team_role_changed",
        environmentId: "env-1",
        teamName: "Acme",
        from: "editor",
        to: "admin",
      },
    } as const satisfies HostNotificationFeedEntry;

    expect(rowFromHostEntry(entry)).toMatchObject({
      category: "collaboration",
      severity: "info",
    });
    expect(
      rowFromCloudFeedRow({
        entryId: entry.id,
        originHostId: "host-a",
        coalesceKey: entry.id,
        entry,
        presentation: { epicTitle: null, chatTitle: null },
      }),
    ).toMatchObject({
      category: "collaboration",
      title: "Your role changed",
    });
  });

  it("routes a parked managed-command delivery back to the chat holding it", () => {
    expect(
      rowFromHostEntry({
        id: "managed-command.delivery:command-3",
        updatedAt: 10,
        readAt: null,
        kind: "host.operation.finished",
        sourceRef: "command-3",
        severity: "needs_action",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "managed_command_delivery_parked",
          operation: "managed-command.delivery",
          title: "Command output is waiting",
          message:
            "A managed command finished but the chat couldn't receive it.",
          commandId: "command-3",
          epicId: "epic-1",
          chatId: "chat-1",
        },
      }),
    ).toMatchObject({
      title: "Command output is waiting",
      body: "A managed command finished but the chat couldn't receive it.",
      payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    });
  });

  it("leaves a legacy parked-delivery row (no epicId/chatId) with no destination", () => {
    const row = rowFromHostEntry({
      id: "managed-command.delivery:command-4",
      updatedAt: 10,
      readAt: null,
      kind: "host.operation.finished",
      sourceRef: "command-4",
      severity: "needs_action",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "managed_command_delivery_parked",
        operation: "managed-command.delivery",
        title: "Command output is waiting",
        message: "A managed command finished but the chat couldn't receive it.",
        commandId: "command-4",
      },
    });
    expect(row).toMatchObject({
      title: "Command output is waiting",
      body: "A managed command finished but the chat couldn't receive it.",
    });
    expect(row.payload).toBeNull();
  });

  it("renders a newer host's unknown operation payload from its common fields, with no destination", () => {
    const row = rowFromHostEntry({
      id: "testbox.provision:command-2",
      updatedAt: 10,
      readAt: null,
      kind: "host.operation.finished",
      sourceRef: "command-2",
      severity: "done",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "testbox_provision",
        operation: "testbox.provision",
        title: "Test box ready",
        message: "Provisioned 1 test box.",
      },
    });
    expect(row).toMatchObject({
      title: "Test box ready",
      body: "Provisioned 1 test box.",
    });
    // Readable and acknowledgeable, but never routed by guesswork.
    expect(row.payload).toBeNull();
  });

  describe("a bot's row", () => {
    function botEntry(
      payload: HostNotificationFeedEntry["payload"],
    ): HostNotificationFeedEntry {
      return {
        id: "bot-row-1",
        updatedAt: 10,
        readAt: null,
        kind: "host.operation.finished",
        sourceRef: "row-1",
        severity: "done",
        outcome: "completed",
        epicId: "bot-1",
        chatId: null,
        payload,
      };
    }

    const verdict = {
      kind: "bot_thread_verdict",
      operation: "bot.thread.verdict",
      title: "Tracy answered",
      message: "Your question about the release",
      botId: "bot-1",
      threadId: "thread-1",
      replyMessageId: "reply-1",
    };
    const conversation = {
      kind: "bot_conversation",
      event: "bot.reply",
      operation: "bot.reply",
      title: "Tracy",
      message: "Something in the thread",
      botId: "bot-1",
      conversationId: "conversation-1",
      threadId: "thread-1",
      messageId: "message-1",
      authorUserId: null,
      mention: false,
    };

    const planes = [
      {
        plane: "host feed",
        rowOf: (entry: HostNotificationFeedEntry) => rowFromHostEntry(entry),
      },
      {
        plane: "cloud feed",
        rowOf: (entry: HostNotificationFeedEntry) =>
          rowFromCloudFeedRow({
            entryId: entry.id,
            originHostId: "host-a",
            coalesceKey: entry.id,
            entry,
            presentation: { epicTitle: null, chatTitle: null },
          }),
      },
    ];

    it.each(planes)(
      "reads a verdict row with its own copy and opens nothing, from the $plane",
      ({ rowOf }) => {
        const row = rowOf(botEntry(verdict));

        expect(row.payload).toBeNull();
        expect(row).toMatchObject({
          title: "Tracy answered",
          body: "Your question about the release",
        });
      },
    );

    it.each(planes)(
      "reads a conversation row with its own copy and opens nothing, from the $plane",
      ({ rowOf }) => {
        const row = rowOf(botEntry(conversation));

        expect(row.payload).toBeNull();
        expect(row).toMatchObject({
          title: "Tracy",
          body: "Something in the thread",
        });
      },
    );

    it.each(planes)(
      "routes no other finished operation, from the $plane",
      ({ rowOf }) => {
        const row = rowOf(
          botEntry({
            kind: "test_box",
            operation: "testbox.provision",
            title: "Test box ready",
            message: "Provisioned 1 test box.",
          }),
        );

        expect(row.payload).toBeNull();
      },
    );
  });

  describe("collaboration cloud rows", () => {
    it("projects collab.invited as a collaboration invitation counted as unread and attention", () => {
      const feedRow = collabInviteRow({
        entryId: "collab-invite-1",
        epicId: "epic-1",
        readAt: null,
      });

      const row = rowFromCloudFeedRow(feedRow);
      expect(row.category).toBe("collaboration");
      expect(row.payload).toEqual({ kind: "epic", epicId: "epic-1" });
      expect(classifyNotificationLifecycle(row)).toEqual({
        section: "attention",
        tier: "invitation",
      });
      expect(
        notificationSummaryContribution(feedRow.entry, EVERY_SEVERITY_COUNTED),
      ).toEqual({ unread: 1, attention: 1 });
    });

    it("projects collab.thread.created as a recent artifact collaboration row counted toward unread", () => {
      const feedRow: HostNotificationsCloudFeedRowV111 = {
        entryId: "collab-thread-1",
        originHostId: "00000000-0000-0000-0000-000000000000",
        coalesceKey: "collab:comment:threadCreated:thread-1",
        entry: {
          id: "collab-thread-1",
          updatedAt: 200,
          readAt: null,
          kind: "collab.thread.created",
          sourceRef: null,
          severity: "info",
          outcome: "completed",
          epicId: "epic-1",
          chatId: null,
          payload: {
            kind: "collab_thread_created",
            epicId: "epic-1",
            artifactType: "spec",
            artifactId: "artifact-1",
            threadId: "thread-1",
            actorName: "Bob",
          },
        },
        presentation: { epicTitle: "Roadmap", chatTitle: null },
      };

      const row = rowFromCloudFeedRow(feedRow);
      expect(row.category).toBe("collaboration");
      expect(row.payload).toEqual({
        kind: "artifact",
        epicId: "epic-1",
        artifactId: "artifact-1",
        threadId: "thread-1",
      });
      expect(classifyNotificationLifecycle(row)).toEqual({
        section: "recent",
      });
      expect(
        notificationSummaryContribution(feedRow.entry, EVERY_SEVERITY_COUNTED),
      ).toEqual({ unread: 1, attention: 0 });
    });
  });
  describe("a team's review decision cloud rows", () => {
    const reviewRow = (
      payload: Record<string, unknown>,
    ): HostNotificationsCloudFeedRowV111 => ({
      entryId: "review-decided-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review:review-1",
      entry: {
        id: "review-decided-1",
        updatedAt: 300,
        readAt: null,
        kind: "a2a.review.decided",
        sourceRef: null,
        severity: "info",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "chat-1",
        payload,
      },
      presentation: { epicTitle: null, chatTitle: null },
    });

    it("opens the sending agent's chat on the payload's host, with the decision's title", () => {
      const row = rowFromCloudFeedRow(
        reviewRow({
          kind: "a2a_review_decided",
          reviewId: "review-1",
          decision: "withheld",
          epicId: "epic-1",
          chatId: "chat-1",
          hostId: "host-sender",
          surface: "chat",
        }),
      );

      expect(row.title).toBe("Approved, but not released: access changed");
      expect(row.body).toBe("Your agent's message to a team's bot");
      expect(row.category).toBe("task");
      expect(row.payload).toEqual({
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-sender",
        surface: "chat",
      });
    });

    it("marks a terminal sender's navigation, so it is resolved when opened and never opened as a chat it may not be", () => {
      const row = rowFromCloudFeedRow(
        reviewRow({
          kind: "a2a_review_decided",
          reviewId: "review-1",
          decision: "approved",
          epicId: "epic-1",
          chatId: "chat-1",
          hostId: "host-sender",
          surface: "terminal",
        }),
      );

      expect(row.payload).toEqual({
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-sender",
        surface: "terminal",
      });
    });

    it("still renders the fallback title when the payload does not parse", () => {
      const row = rowFromCloudFeedRow(
        reviewRow({ kind: "a2a_review_decided", decision: "approved" }),
      );

      expect(row.title).toBe("Message reviewed");
    });
  });

  describe("a team's waiting review count cloud rows", () => {
    const pendingRow = (
      payload: Record<string, unknown>,
    ): HostNotificationsCloudFeedRowV116 => ({
      entryId: "review-pending-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review-queue:env-1",
      entry: {
        id: "review-pending-1",
        updatedAt: 300,
        readAt: null,
        kind: "a2a.review.pending",
        sourceRef: null,
        severity: "needs_action",
        outcome: "completed",
        epicId: null,
        chatId: null,
        payload,
      },
      presentation: { epicTitle: null, chatTitle: null },
    });

    it("titles the count, names the queue and opens the review queue", () => {
      const row = rowFromCloudFeedRow(
        pendingRow({
          kind: "a2a_review_pending",
          environmentId: "env-1",
          pendingCount: 3,
          revision: 9,
        }),
      );

      expect(row.title).toBe("3 messages waiting for your team's review");
      expect(row.body).toBe("Open the review queue to approve or reject them");
      expect(row.category).toBe("collaboration");
      expect(row.severity).toBe("needs_action");
      expect(row.reviewQueue).toEqual({
        environmentId: "env-1",
        pendingCount: 3,
      });
      expect(row.payload).toEqual({
        kind: "a2aReviewQueue",
        environmentId: "env-1",
      });
    });

    it("says only that messages wait, and carries no queue, when the payload does not parse", () => {
      const row = rowFromCloudFeedRow(
        pendingRow({ kind: "a2a_review_pending", pendingCount: "many" }),
      );

      expect(row.title).toBe("Messages waiting for your team's review");
      expect(row.reviewQueue).toBeNull();
    });
  });

  describe("personReply rows", () => {
    const markdownEntry: HostNotificationEntry = {
      id: "reply-md-1",
      updatedAt: 300,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "agent.stopped:chat-1",
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "build_bot_1",
        taskTitle: "Give/Take Control",
        outcome: "completed",
        personReply: {
          count: 1,
          preview:
            "[#6215](https://github.com/traycerai/traycer/pull/6215) squash-merged as `c41184a3ba`. **Browser checks** are running.",
        },
      },
    };

    it("opens the first unread reply, then the previewed reply on host and cloud", () => {
      const entry = {
        ...markdownEntry,
        payload: {
          ...markdownEntry.payload,
          messageId: "first",
          personReply: {
            count: 3,
            preview: "Latest",
            blockId: "first-block",
            latest: { messageId: "last", blockId: "last-block" },
          },
        },
      };
      for (const readAt of [null, 400]) {
        const current = { ...entry, readAt };
        const cloud = rowFromCloudFeedRow({
          entryId: "cloud-reply",
          originHostId: "host-a",
          coalesceKey: "agent.stopped:chat-1",
          entry: current,
          presentation: { epicTitle: null, chatTitle: null },
        });
        for (const row of [rowFromHostEntry(current), cloud]) {
          expect(row.payload).toMatchObject(
            readAt === null
              ? { messageId: "first", personReply: { blockId: "first-block" } }
              : { messageId: "last", personReply: { blockId: "last-block" } },
          );
        }
      }
      const legacy = rowFromHostEntry({
        ...entry,
        readAt: 400,
        payload: {
          ...entry.payload,
          personReply: { count: 3, preview: "Latest", blockId: "first-block" },
        },
      });
      expect(legacy.payload).toMatchObject({
        messageId: "first",
        personReply: { blockId: "first-block" },
      });
      const read = rowFromHostEntry({
        ...entry,
        readAt: 400,
        payload: {
          ...entry.payload,
          personReply: {
            ...entry.payload.personReply,
            latest: { messageId: "last" },
          },
        },
      });
      expect(read.payload).toMatchObject({
        messageId: "last",
        personReply: { blockId: undefined },
      });
    });

    it("strips markdown from personReply preview on host rows without altering the agent name", () => {
      const row = rowFromHostEntry(markdownEntry);
      expect(row.body).toBe(
        "build_bot_1 • #6215 squash-merged as c41184a3ba. Browser checks are running.",
      );
    });

    it("strips markdown from personReply preview on cloud rows", () => {
      const feedRow: HostNotificationsCloudFeedRowV116 = {
        entryId: "cloud-reply-md-1",
        originHostId: "00000000-0000-0000-0000-000000000000",
        coalesceKey: "agent.stopped:chat-1",
        entry: markdownEntry,
        presentation: { epicTitle: "Give/Take Control", chatTitle: null },
      };
      const row = rowFromCloudFeedRow(feedRow);
      expect(row.body).toBe(
        "build_bot_1 • #6215 squash-merged as c41184a3ba. Browser checks are running.",
      );
    });
  });

  describe("bot.told and connector.approved rows", () => {
    function botToldEntry(
      blockId: string | undefined,
    ): HostNotificationsCloudFeedRowV116["entry"] {
      return {
        id: "told-1",
        updatedAt: 320,
        readAt: null,
        kind: "bot.told",
        sourceRef: "told-1",
        severity: "done",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "bot-1",
        payload: {
          kind: "bot_told",
          epicId: "epic-1",
          chatId: "bot-1",
          messageId: "answer-1",
          ...(blockId === undefined ? {} : { blockId }),
          title: "Incident triage found a cause",
          message: "Carts reach the summary page without a total.",
        },
      };
    }

    it.each([
      {
        where: "the message alone",
        blockId: undefined,
        told: {},
      },
      {
        where: "the answer block",
        blockId: "block-7",
        told: { blockId: "block-7" },
      },
    ])(
      "projects bot.told to $where and keeps the bot's own title over the task's",
      ({ blockId, told }) => {
        const entry = botToldEntry(blockId);
        const expectedPayload = {
          kind: "chat",
          epicId: "epic-1",
          chatId: "bot-1",
          messageId: "answer-1",
          told,
        };

        const hostRow = rowFromHostEntry(entry);
        const cloudRow = rowFromCloudFeedRow({
          entryId: "cloud-told-1",
          originHostId: "host-a",
          coalesceKey: "bot.told:told-1",
          entry,
          presentation: {
            epicTitle: "Checkout reliability",
            chatTitle: "Incident triage",
          },
        });

        for (const row of [hostRow, cloudRow]) {
          expect(row).toMatchObject({
            title: "Incident triage found a cause",
            body: "Carts reach the summary page without a total.",
          });
          expect(row.payload).toEqual(expectedPayload);
        }
      },
    );

    it("projects connector.approved to that environment's Connectors service", () => {
      const row = rowFromCloudFeedRow(CONNECTOR_APPROVED_ROW);

      expect(row).toMatchObject({
        title: "A Sentry admin approved Acme",
        body: "Sentry",
        category: "collaboration",
      });
      expect(row.payload).toEqual({
        kind: "connectors",
        environmentId: "env-1",
        catalogueId: "sentry",
      });
    });
  });
});

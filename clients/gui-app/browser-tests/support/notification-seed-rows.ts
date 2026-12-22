/** Two unread chat rows, the newest three minutes old, as the host feed sends them. */
export const notificationSeedRows = `
import("/src/stores/notifications/host-notifications-store.ts").then((m) => {
  const now = Date.now();
  const row = (id, agentName, ago) => ({
    id,
    sourceRef: id,
    epicId: "narrow-epic",
    chatId: id,
    severity: "done",
    readAt: null,
    kind: "agent.stopped",
    outcome: "completed",
    updatedAt: now - ago,
    payload: {
      kind: "chat",
      epicId: "narrow-epic",
      chatId: id,
      agentName,
      taskTitle: "Quarterly release notes and compliance documentation",
      outcome: "completed",
    },
  });
  const entries = [
    row("narrow-1", "Notes", 3 * 60_000),
    row("narrow-2", "Docs work", 20 * 60_000),
  ];
  m.useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries, nextCursor: null },
    summary: { unreadCount: entries.length, attentionCount: 0 },
  });
});
`;

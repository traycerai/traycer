export const uiQueryKeys = {
  workspaceEntries: (query: string) =>
    ["composer:workspace-entries", query] as const,
  hostPicker: (directoryId: string) => ["host-picker", directoryId] as const,
  hostPickerMissing: () => ["host-picker", "missing"] as const,
  cloudEpicTasksDisabled: () =>
    ["host", "missing", "cloud.listTasks", "disabled"] as const,
  /**
   * One host's update observation — HOST-KEYED, one cache entry per machine.
   *
   * A shared key would apply the fastest refetch interval across the fleet,
   * polling idle machines as often as one with an active update.
   *
   * Per-host keys make cadence per-host, which is what the rule ("two seconds
   * only while the host itself reports an active operation") always said. The
   * burst bound that the old batched loop provided moves to
   * `fleet-read-gate.ts`, where it applies across the whole fleet rather than
   * within one call.
   *
   * They also make RETENTION per-host: a read that declines keeps that host's
   * previous observation instead of vanishing from a rebuilt map, which is what
   * lets an offline row still say "last seen downloading".
   */
  hostUpdateObservation: (hostId: string) =>
    ["host-update-observation", hostId] as const,
};

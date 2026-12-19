export const agentMutationKeys = {
  stop: () => ["agent.stop"] as const,
  stopTarget: (hostId: string, epicId: string, agentId: string) =>
    ["agent.stop", hostId, epicId, agentId] as const,
  configure: () => ["agent.configure"] as const,
  setGlobalSelectionGuide: () => ["agent.selectionGuide.setGlobal"] as const,
  resetGlobalSelectionGuide: () =>
    ["agent.selectionGuide.resetGlobalToDefault"] as const,
};

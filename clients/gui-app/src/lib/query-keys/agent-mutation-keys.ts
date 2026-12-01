export const agentMutationKeys = {
  stop: () => ["agent.stop"] as const,
  configure: () => ["agent.configure"] as const,
  setGlobalSelectionGuide: () => ["agent.selectionGuide.setGlobal"] as const,
  resetGlobalSelectionGuide: () =>
    ["agent.selectionGuide.resetGlobalToDefault"] as const,
};

export const epicMutationKeys = {
  create: () => ["epic.create"] as const,
  batchDelete: () => ["epic.batchDelete"] as const,
  discardCreated: () => ["epic.discardCreated"] as const,
  sweepWorktrees: () => ["epic.sweepWorktrees"] as const,
  setPinned: () => ["epic.setPinned"] as const,
  reorderPinned: () => ["epic.reorderPinned"] as const,
  recordViewed: () => ["epic.recordViewed"] as const,
  sendQueuedInvites: () => ["epic.sendQueuedInvites"] as const,
  createChat: () => ["epic.createChat"] as const,
  attachEnvironment: () => ["epic.attachEnvironment"] as const,
  continueSubagent: () => ["epic.continueSubagent"] as const,
  exportArtifacts: () => ["epic.exportArtifacts"] as const,
  downloadHtmlArtifact: (hostId: string, artifactId: string) =>
    ["epic.downloadHtmlArtifact", hostId, artifactId] as const,
  downloadChatFile: (hostId: string, chatId: string, hash: string) =>
    ["epic.downloadChatFile", hostId, chatId, hash] as const,
  updateChatRunSettings: () => ["epic.updateChatRunSettings"] as const,
  updateChatProfile: () => ["epic.updateChatProfile"] as const,
  setChatArchived: () => ["epic.setChatArchived"] as const,
  setChatAppearance: () => ["epic.setChatAppearance"] as const,
  setChatDescription: () => ["epic.setChatDescription"] as const,
  setCloudChatVisibility: () => ["epic.setCloudChatVisibility"] as const,
  setChatSharingDefault: () => ["epic.setChatSharingDefault"] as const,
  /**
   * Shared family for both sharing writes so a per-chat flip and the
   * master toggle are one in-flight scope per viewer. The coordinator
   * does not serialize them; this key is the client-side gate's identity.
   */
  chatSharing: (viewerUserId: string) =>
    ["epic.chatSharing", viewerUserId] as const,
  prepareArtifactImage: () => ["epic.prepareArtifactImage"] as const,
  finishArtifactImage: () => ["epic.finishArtifactImage"] as const,
  addImageToArtifact: () => ["epic.addImageToArtifact"] as const,
  archiveChats: () => ["epic.archiveChats"] as const,
  saveBotSettings: () => ["epic.saveBotSettings"] as const,
  removeBot: () => ["epic.removeBot"] as const,
  restoreBot: () => ["epic.restoreBot"] as const,
  restoreBotThreads: () => ["epic.restoreBotThreads"] as const,
  loadOlderArtifactVersions: () => ["epic.loadOlderArtifactVersions"] as const,
  restoreArtifactVersion: () => ["epic.restoreArtifactVersion"] as const,
  reviveDeletedArtifact: () => ["epic.reviveDeletedArtifact"] as const,
  /** A deleted HTML or file artifact's restore; each attempt is read back per entry. */
  reviveDeletedObjectArtifact: (hostId: string, epicId: string) =>
    ["epic.reviveDeletedObjectArtifact", hostId, epicId] as const,
  restoreKeptFile: () => ["epic.restoreKeptFile"] as const,
  removeKeptFile: () => ["epic.removeKeptFile"] as const,
  setArtifactVersionCaptureEnabled: () =>
    ["epic.setArtifactVersionCaptureEnabled"] as const,
  setArtifactVersionRetentionPolicy: () =>
    ["epic.setArtifactVersionRetentionPolicy"] as const,
  clearArtifactVersionHistory: () =>
    ["epic.clearArtifactVersionHistory"] as const,
  deleteArtifact: () => ["epic.deleteArtifact"] as const,
  deleteAgentSubtree: () => ["epic.deleteAgentSubtree"] as const,
};

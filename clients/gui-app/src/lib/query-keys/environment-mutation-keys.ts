/**
 * Write keys for the Personal settings the host forwards to the person's
 * environment (`environment.*`): setup retries, the move, a team configuration's
 * items and policy, members, and the retrospective sheet's record.
 */
export const environmentMutationKeys = {
  connectorServiceWrite: () => ["environment.connectorServices.write"] as const,
  connectorReturn: () => ["environment.connectorReturn"] as const,
  githubUnlink: () => ["environment.github.unlink"] as const,
  githubUnlinkCost: () => ["environment.github.unlinkCost"] as const,
  gitlabUnlink: () => ["environment.gitlab.unlink"] as const,
  telegramPersonLink: () => ["environment.telegramPersonLink"] as const,
  discordAccountUnlink: () => ["environment.discordAccount.unlink"] as const,
  setupRetry: () => ["environment.setup.retry"] as const,
  moveDiagnosticsExport: () => ["environment.move.diagnosticsExport"] as const,
  undo: () => ["environment.undo"] as const,
  moveStart: () => ["environment.move.start"] as const,
  moveStop: () => ["environment.move.stop"] as const,
  configurationItemsPut: () => ["environment.configuration.items.put"] as const,
  configurationItemsDelete: () =>
    ["environment.configuration.items.delete"] as const,
  configurationMcpServersPut: () =>
    ["environment.configuration.mcpServers.put"] as const,
  configurationMcpServersCheck: () =>
    ["environment.configuration.mcpServers.check"] as const,
  configurationMcpServersDelete: () =>
    ["environment.configuration.mcpServers.delete"] as const,
  configurationMcpServersSetEnabled: () =>
    ["environment.configuration.mcpServers.setEnabled"] as const,
  configurationPolicyPut: () =>
    ["environment.configuration.policy.put"] as const,
  configurationA2aScreeningPolicyPut: () =>
    ["environment.configuration.a2aScreeningPolicy.put"] as const,
  networkRulesPut: (environmentId: string) =>
    ["environment.networkRules.put", environmentId] as const,
  membersInvite: () => ["environment.members.invite"] as const,
  membersSetRole: () => ["environment.members.setRole"] as const,
  membersRemove: () => ["environment.members.remove"] as const,
  membersNoticeSeen: () => ["environment.members.noticeSeen"] as const,
  invitationsAccept: () => ["environment.invitations.accept"] as const,
  reviewRecord: () => ["environment.review.record"] as const,
  providersSetColor: () => ["auth", "profile-record-color"] as const,
  providersSetEnabled: () => ["auth", "profile-record-enabled"] as const,
  providersSignOut: () => ["auth", "profile-record-sign-out"] as const,
  providersRemove: () => ["auth", "profile-record-remove"] as const,
  providersRename: () => ["auth", "profile-record-name"] as const,
  providersReplaceKey: () => ["environment.providers.replaceKey"] as const,
  configurationGuideSet: () => ["environment.configuration.guide.set"] as const,
  configurationGuideReset: () =>
    ["environment.configuration.guide.reset"] as const,
};

export interface ChatTileActivationQueryPolicyInput {
  readonly isCopy: boolean;
  readonly readOnlyNotice: string | null;
  readonly surfaceVisible: boolean;
  readonly surfaceFocused: boolean;
  readonly hasWorktreeBinding: boolean;
}

export interface ChatTileActivationQueryPolicy {
  readonly refreshMissingWorktreePaths: boolean;
  readonly discoverActionSlashCommands: boolean;
}

/** Whether the tile's own controls act on the host that serves it. */
export function actsOnServingHost(
  input: Pick<ChatTileActivationQueryPolicyInput, "isCopy" | "readOnlyNotice">,
): boolean {
  return !input.isCopy && input.readOnlyNotice === null;
}

/**
 * Copies cannot act on the serving host's workspace or command catalog, even
 * when their resting sandbox accepts a message. Ordinary unlocked surfaces,
 * including viewers, keep their activation queries.
 */
export function chatTileActivationQueryPolicy(
  input: ChatTileActivationQueryPolicyInput,
): ChatTileActivationQueryPolicy {
  const liveSurface = actsOnServingHost(input);
  return {
    refreshMissingWorktreePaths:
      liveSurface && input.surfaceVisible && input.hasWorktreeBinding,
    discoverActionSlashCommands: liveSurface && input.surfaceFocused,
  };
}

import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";

interface HeldEnvironmentArmChatReader {
  readonly viewerId: string;
  readonly environmentIds: readonly string[];
  readonly read: (
    taskId: string,
    environmentId: string,
  ) => readonly CloudChatSummaryV17[];
}

const NO_CHATS: readonly CloudChatSummaryV17[] = Object.freeze([]);
let reader: HeldEnvironmentArmChatReader | null = null;

export function publishHeldEnvironmentArmChatReader(
  next: HeldEnvironmentArmChatReader | null,
): void {
  reader = next;
}

/** The team's already held chat rows, without starting or retaining an arm. */
export function readHeldEnvironmentArmChats(
  taskId: string,
  viewerId: string,
  environmentId: string,
): readonly CloudChatSummaryV17[] {
  if (
    reader?.viewerId !== viewerId ||
    !reader.environmentIds.includes(environmentId)
  ) {
    return NO_CHATS;
  }
  return reader.read(taskId, environmentId);
}

import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";

export const PENDING_CLOUD_CHATS: CloudChatListAnswer = {
  data: undefined,
  errorUpdateCount: 0,
  refetch: () => Promise.reject(new Error("This list is never read")),
};

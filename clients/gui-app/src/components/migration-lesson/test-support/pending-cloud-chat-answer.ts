import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";

export const PENDING_CLOUD_CHATS: CloudChatListAnswer = {
  data: undefined,
  error: null,
  errorUpdateCount: 0,
};

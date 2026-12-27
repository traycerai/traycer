import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";

export const PENDING_CLOUD_CHATS: CloudChatListAnswer = {
  status: "pending",
  data: undefined,
  error: null,
};

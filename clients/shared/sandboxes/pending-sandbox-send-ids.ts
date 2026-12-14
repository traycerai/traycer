import { v5 as uuidv5 } from "uuid";

// The desktop journal verifies the same IDs the client will reuse on replay.
export function pendingSandboxSendChatId(sendId: string): string {
  return uuidv5(`pending-sandbox-send:${sendId}:chat`, uuidv5.URL);
}

export function pendingSandboxSendMessageId(sendId: string): string {
  return uuidv5(`pending-sandbox-send:${sendId}:message`, uuidv5.URL);
}

export function pendingSandboxSendActionId(sendId: string): string {
  return uuidv5(`pending-sandbox-send:${sendId}:action`, uuidv5.URL);
}

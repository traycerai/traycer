import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";

/** What each kind of request is called, one and many. */
export const KIND_NOUN: Readonly<
  Record<ChatRequest["kind"], { plural: string; label: string }>
> = {
  input: { plural: "Questions", label: "Question" },
  permission: { plural: "Permissions", label: "Permission" },
  secret: { plural: "Secrets", label: "Secret" },
};

/** "3 need you": how many requests wait on the person. */
export function openRequestsHeadline(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

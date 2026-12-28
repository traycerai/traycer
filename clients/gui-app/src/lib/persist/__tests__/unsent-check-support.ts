import type {
  ChatCheckSend,
  ChatSendStatus,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { LegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { act } from "@testing-library/react";
import { expect } from "vitest";
import { base } from "./mirrored-draft-delivery-test-support";

export function checks(session: LegacyChatSessionHarness) {
  return session.sent.filter((f): f is ChatCheckSend => f.kind === "checkSend");
}

export function firstCheck(session: LegacyChatSessionHarness) {
  const frames = checks(session);
  expect(frames).toHaveLength(1);
  return frames[0];
}

export async function reply(
  session: LegacyChatSessionHarness,
  request: ChatCheckSend,
  status: ChatSendStatus["status"],
) {
  await act(() => {
    session
      .callbacks()
      .onSendStatus?.({ ...request, kind: "sendStatus", status });
    return Promise.resolve();
  });
}

export function grant(session: LegacyChatSessionHarness, allowed: boolean) {
  act(() =>
    session.callbacks().onAccessPublicationChanged({
      ...base,
      kind: "accessPublicationChanged",
      chatRole: { kind: "bot" },
      publication: { kind: "published" },
      accessVerdict: allowed
        ? { kind: "allowed" }
        : { kind: "refused", code: "updating" },
    }),
  );
}

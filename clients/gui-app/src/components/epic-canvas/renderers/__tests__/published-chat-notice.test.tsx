import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { PublishedChatNotice } from "../published-chat-notice";

afterEach(cleanup);

const OWNER = "Ada Lovelace";

const FAILURE = new HostRpcError({
  code: "RPC_ERROR",
  message: "offline",
  requestId: "request-1",
  method: "epic.listCloudChats",
  fatalDetails: null,
});

function mount(state: CloudChatTranscriptState, chatKind: ChatTitleKind) {
  render(
    <PublishedChatNotice
      state={state}
      ownerLabel={OWNER}
      chatKind={chatKind}
      refusal={null}
    />,
  );
}

const NOUNS = [
  ["bot", "bot"],
  ["thread", "thread"],
  ["agent", "worker"],
  ["chat", "agent"],
] as const;

describe("<PublishedChatNotice /> names the chat by its kind", () => {
  it.each(NOUNS)(
    "says the unreachable-cloud body for %s as %s",
    (kind, noun) => {
      mount({ kind: "failed", error: FAILURE }, kind);
      expect(
        screen.getByText(
          `The published copy could not be fetched. Check your connection and reopen this ${noun}.`,
        ),
      ).toBeTruthy();
    },
  );

  it.each(NOUNS)(
    "says the no-published-copy title and body for %s as %s",
    (kind, noun) => {
      mount({ kind: "loading" }, kind);
      expect(
        screen.getByText(`This ${noun} has no published copy yet`),
      ).toBeTruthy();
      expect(
        screen.getByText(
          `${OWNER} has not published this ${noun}, so there is nothing to read from here.`,
        ),
      ).toBeTruthy();
    },
  );

  it("keeps the collective sentence about published agents for every kind", () => {
    for (const [kind] of NOUNS) {
      mount({ kind: "unsupported" }, kind);
      expect(
        screen.getByText(
          "This device's Traycer is too old to read published agents",
        ),
      ).toBeTruthy();
      cleanup();
    }
  });

  it("names no kind in the sign-in notice", () => {
    mount({ kind: "unauthorized" }, "bot");
    expect(
      screen.getByText("Sign in to read this published copy"),
    ).toBeTruthy();
    expect(screen.queryByText(/this (bot|thread|agent)\b/)).toBeNull();
  });
});

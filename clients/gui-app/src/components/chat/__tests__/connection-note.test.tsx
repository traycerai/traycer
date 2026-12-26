import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { connectionNoteId } from "@traycer/protocol/persistence/epic/connection-note-id";
import type { ExternalMessageNote } from "@traycer/protocol/persistence/epic/outside-conversation";
import { plainUserMessage } from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { NewestConnectionNotesContext } from "@/components/chat/newest-connection-notes";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";

const NOTE_ID = connectionNoteId("install-1", "delivery-1");

const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.test/sign-in",
  authnBaseUrl: "https://auth.traycer.test",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: false,
  traycerCli: null,
});

/** The note's row where it is its connection's newest. */
function mountNewest(note: ExternalMessageNote): void {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <RunnerHostContext.Provider value={runnerHost}>
        <ChatTileSessionContext
          value={{ epicId: "epic-1", address: "chat-1", hostId: "host-1" }}
        >
          <NewestConnectionNotesContext value={new Set([NOTE_ID])}>
            <UserMessageBody
              actions={null}
              message={{
                ...plainUserMessage("Stored words"),
                id: NOTE_ID,
                externalMessage: {
                  sender: { displayName: null, provider: "pagerduty" },
                  replyable: false,
                  late: false,
                  note,
                },
              }}
            />
          </NewestConnectionNotesContext>
        </ChatTileSessionContext>
      </RunnerHostContext.Provider>
    </QueryClientProvider>,
  );
}

describe("the card under a connection's newest note", () => {
  afterEach(cleanup);

  it("stands under word that the events ended", async () => {
    mountNewest({ kind: "events_ended", reason: "access_ended", at: 1 });

    expect(
      await screen.findByRole("group", { name: "PagerDuty access ended" }),
    ).toBeTruthy();
    expect(screen.getByTestId("connector-ended")).toBeTruthy();
  });

  it("is not drawn under word that the account changed", () => {
    mountNewest({ kind: "account_changed", from: "Acme", to: "Globex" });

    expect(screen.getByText(/is now connected to Globex/)).toBeTruthy();
    expect(screen.queryByTestId("connector-ended")).toBeNull();
  });
});

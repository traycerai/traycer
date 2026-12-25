import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { placeRow } from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { ListeningTriggers } from "@/components/task-bots/bot-triggers/listening-triggers";

afterEach(cleanup);

describe("what a bot hears in Linear, under Triggers", () => {
  it("says a team at everything gets all comments", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ListeningTriggers
          bot={{
            taskId: "task-1",
            botOwnerKey: "owner-1",
            botChatId: "bot-1",
          }}
          provider="linear"
          rows={[
            placeRow({
              place: "team:engineering",
              name: "Engineering",
              kind: "team",
              level: "everything",
            }),
          ]}
        />
      </QueryClientProvider>,
    );

    expect(
      screen.getByRole("group", { name: "Listening in Linear" }).textContent,
    ).toContain("All comments");
  });
});

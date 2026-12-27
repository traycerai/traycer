/**
 * The places where a post reaches the bot without its name in it, as the
 * Triggers section shows them. Over the fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorPlacesResponse } from "@traycer/protocol/environment/connector-places";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  BASE,
  createServer,
  endTriggersTest,
  mount,
  only,
  startTriggersTest,
} from "./bot-triggers-test-support";

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const ASKING = { ...BASE, onAsk: () => undefined };
const HEARD = placesPage({
  places: [
    placeRow({ place: "C1", name: "#eng", level: "everything" }),
    placeRow({ place: "C2", name: "#ops", level: "mentions" }),
  ],
  threads: [
    placeRow({
      place: "C1",
      thread: "T1",
      name: "Deploy failed",
      inPlace: "#eng",
      level: "replies",
    }),
  ],
});

function heading(): string {
  return screen.getByRole("heading", { level: 2 }).textContent;
}

describe("what the bot hears, in Triggers", () => {
  it("shows the places louder than mentions, to read only", async () => {
    mount(createServer({ places: HEARD }), ASKING);

    const group = await screen.findByRole("group", {
      name: "Listening in Slack",
    });

    expect(within(group).getByText("Slack")).not.toBeNull();
    const rows = within(group)
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^#eng.*Everything$/);
    expect(rows[1]).toMatch(/^“Deploy failed”.*People’s replies$/);
    expect(within(group).queryByRole("combobox")).toBeNull();
    expect(heading()).toBe("Event triggers");
  });

  it.each<{
    readonly server: string;
    readonly places: ConnectorPlacesResponse | null;
  }>([
    {
      server: "hears only mentions",
      places: placesPage({
        places: [placeRow({ place: "C2", name: "#ops" })],
      }),
    },
    { server: "has no list", places: null },
  ])("says No triggers where the bot $server", async ({ places }) => {
    const server = createServer({ places });
    const queryClient = mount(server, ASKING);

    await screen.findByRole("button", { name: "Add by hand" });
    await waitFor(() => {
      expect(only(server, "places.list")).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(heading()).toBe("No triggers");
    expect(
      screen.queryByRole("group", { name: "Listening in Slack" }),
    ).toBeNull();
  });

  it("says Triggers could not load, and Retry reads them", async () => {
    const server = createServer({
      places: HEARD,
      placesFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, ASKING);
    await screen.findByText("Couldn't load Triggers.");
    server.state.placesFailure = null;

    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByRole("group", { name: "Listening in Slack" });
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });
});

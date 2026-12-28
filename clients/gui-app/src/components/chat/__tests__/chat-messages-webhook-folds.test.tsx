import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DAY_ONE,
  renderRows,
  turn,
  words,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  alert,
  answered,
  ran,
  requestRow,
  steer,
  type Scene,
} from "@/components/courier/__tests__/courier-webhook-folds-support";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function rows(input: Scene): ReadonlyArray<ChatMessage> {
  return renderRows(input.messages, {
    events: input.events,
    activeTurn: null,
  });
}

function one(title: string): Scene {
  return {
    messages: [requestRow(alert("r1", DAY_ONE, title))],
    events: [],
  };
}

const LATENCY = "p95 latency above 2 s";
const ANSWER = "The papaya box is fine.";

function dividers(): HTMLElement[] {
  return screen
    .queryAllByTestId("outside-fold")
    .map((fold) => within(fold).getByRole("button"));
}

function alertsPreview(): HTMLElement {
  return screen.getByRole("button", { name: /Alerts.*p95 latency above 2 s/ });
}

async function press(element: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
}

describe("webhook request activity in the list", () => {
  it("renders the webhook preview and expands it to request fields", async () => {
    mount(scene(null, rows(one(LATENCY))));
    await settle();
    expect(dividers()[0].textContent).toContain("Alerts");
    expect(screen.queryByText("quince-7")).toBeNull();

    await press(dividers()[0]);
    const preview = alertsPreview();
    expect(screen.getAllByText(LATENCY).length).toBeGreaterThan(0);
    expect(screen.queryByText("quince-7")).toBeNull();
    await press(preview);

    expect(screen.getByTestId("outside-activity-cards")).toBeTruthy();
    expect(screen.queryByTestId("outside-fold-box")).toBeNull();
    expect(screen.getByText("quince-7")).toBeTruthy();
  });

  it("counts equal ones, and requests one turn took in", async () => {
    const equal = answered(
      [0, 1, 2, 3].map((index) =>
        alert(`q${String(index)}`, DAY_ONE + index * 10, "Queue is growing"),
      ),
    );
    mount(scene(null, rows(equal)));
    await settle();
    expect(dividers().map((d) => d.textContent)).toEqual(["Alerts·4 requests"]);
    cleanup();

    const [a, b, c] = ["One", "Two", "Three"].map((title, index) =>
      alert(`r${String(index)}`, DAY_ONE + index, title),
    );
    mount(
      scene(
        null,
        rows({
          messages: [
            requestRow(a),
            requestRow(b),
            requestRow(c),
            turn("t1", DAY_ONE + 10, [
              steer(b.id, DAY_ONE + 11),
              steer(c.id, DAY_ONE + 12),
              words(ANSWER, DAY_ONE + 13, null),
            ]),
          ],
          events: ran("t1", a.id, DAY_ONE + 10),
        }),
      ),
    );
    await settle();
    expect(dividers().map((d) => d.textContent)).toEqual(["Alerts·3 requests"]);
  });

  it("keeps the activity line open when another webhook request arrives", async () => {
    const initial = one(LATENCY);
    const mounted = mount(scene(null, rows(initial)));
    await settle();
    const initialHeader = dividers()[0];
    if (initialHeader.getAttribute("aria-expanded") === "false")
      await press(initialHeader);
    expect(screen.getByTestId("outside-activity-cards")).toBeTruthy();

    const later = alert("r2", DAY_ONE + 20, "Worker queue backed up");
    const updated: Scene = {
      messages: [...initial.messages, requestRow(later)],
      events: initial.events,
    };
    mounted.update({ messages: rows(updated) });
    await settle();

    const header = dividers()[0];
    expect(header.getAttribute("aria-expanded")).toBe("true");
    const cards = screen.getByTestId("outside-activity-cards");
    expect(
      within(cards).getAllByRole("button", { name: /Alerts/ }),
    ).toHaveLength(2);
    await press(header);
  });
});

/** The scene's chat in the classic view, as the kind of chat `chatKind` says. */
async function mountClassic(chatKind: "bot" | "agent", input: Scene) {
  const mounted = mount({
    ...scene(null, rows(input)),
    courierSkin: false,
  });
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected open task store");
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT]: { ...state.chats.byId[BOT], chatKind },
        },
      },
    }));
  });
  await settle();
  return mounted;
}

describe("webhook activity in a worker chat", () => {
  it("renders and expands the request in the worker transcript", async () => {
    await mountClassic("agent", one(LATENCY));
    expect(dividers()[0].textContent).toContain("Alerts");
    expect(screen.queryByText("quince-7")).toBeNull();

    await press(dividers()[0]);
    await press(alertsPreview());
    expect(screen.getByTestId("outside-activity-cards")).toBeTruthy();
    expect(screen.queryByTestId("outside-fold-box")).toBeNull();
    expect(screen.getByText("quince-7")).toBeTruthy();
  });
});

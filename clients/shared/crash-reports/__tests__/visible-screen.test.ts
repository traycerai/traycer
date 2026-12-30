// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { captureException, flush } from "@sentry/browser";
import { init } from "@sentry/browser";
import {
  approveVisibleScreen,
  pageSentryInitOptions,
} from "@traycer-clients/shared/crash-reports/page-crash-reports";
import {
  eventsFrom,
  fieldOf,
  memoryTransport,
  resetSentry,
} from "./report-test-support";

afterEach(async () => {
  await resetSentry();
});

function startClient(): unknown[] {
  const sent: unknown[] = [];
  const options = pageSentryInitOptions(
    {
      sentryDsn: "https://public@sentry.invalid/1",
      sentryRelease: "",
      environment: "staging",
    },
    memoryTransport(sent),
    true,
    { bundleFolder: "/assets/", ownTags: {} },
  );
  if (options === null) throw new Error("expected options");
  init({ ...options, defaultIntegrations: false, integrations: [] });
  return sent;
}

async function nextEvent(sent: unknown[]): Promise<unknown> {
  const before = sent.length;
  captureException(new Error("synthetic mobile crash"));
  const flushed = await flush(2_000);
  if (!flushed) throw new Error("Sentry client did not flush");
  const event = eventsFrom(sent.slice(before))[0];
  if (event === undefined) throw new Error("Sentry transport sent no event");
  return event;
}

describe("approveVisibleScreen", () => {
  it.each([true, false])(
    "puts the canvas, its counts and whether it is in the canvas page (%s) on a page event, then drops them for chat",
    async (inCanvasPage) => {
      const sent = startClient();
      approveVisibleScreen({
        kind: "canvas",
        counts: { boards: 200, liveBoards: 8, inCanvasPage },
      });
      const canvas = await nextEvent(sent);
      expect(fieldOf(fieldOf(canvas, "tags"), "screen")).toBe("canvas");
      expect(fieldOf(fieldOf(canvas, "contexts"), "screen_details")).toEqual({
        boards: 200,
        live_boards: 8,
        canvas_page: inCanvasPage,
      });

      approveVisibleScreen({ kind: "chat" });
      const chat = await nextEvent(sent);
      expect(fieldOf(fieldOf(chat, "tags"), "screen")).toBe("chat");
      expect(fieldOf(chat, "contexts")).not.toHaveProperty("screen_details");
    },
  );

  it("drops the counts when a canvas has none yet", async () => {
    const sent = startClient();
    approveVisibleScreen({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 8, inCanvasPage: true },
    });
    approveVisibleScreen({ kind: "canvas", counts: null });
    const event = await nextEvent(sent);
    expect(fieldOf(fieldOf(event, "tags"), "screen")).toBe("canvas");
    expect(fieldOf(event, "contexts")).not.toHaveProperty("screen_details");
  });
});

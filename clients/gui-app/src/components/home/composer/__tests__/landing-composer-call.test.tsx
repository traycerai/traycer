import { CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  mountComposer,
  mountComposerInFocusRow,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

const viewport = vi.hoisted(() => ({ phone: false, keyboard: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));
vi.mock("@/hooks/ui/use-keyboard-focus-layout", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-keyboard-focus-layout")
  >()),
  useKeyboardFocusLayoutWithin: () => viewport.keyboard,
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

const { host } = sharedComposerMocks();
beforeEach(() => {
  viewport.phone = false;
  viewport.keyboard = false;
  resetNegotiatedStreamVersions();
  recordNegotiatedStreamMethodVersions(
    "host-test",
    new Map([
      ["chat.subscribe", { major: 1, minor: CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR }],
    ]),
  );
  host.realBody = true;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useVoiceSessionStore.setState({
    availability: "live",
    driver: {
      start: vi.fn(),
      startLanding: vi.fn(),
      end: vi.fn(),
      setMuted: vi.fn(),
    },
  });
  useLandingDraftStore.getState().createDraftWithId("call-draft", null);
});
afterEach(() => {
  resetNegotiatedStreamVersions();
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

it.each([{ phone: false }, { phone: true }])(
  "shows Call beside Send on phone=$phone",
  async ({ phone }) => {
    viewport.phone = phone;
    mountComposer("call-draft", null);
    expect(
      await screen.findByRole("button", { name: "Call the bot" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
  },
);

it("hides Call when voice is unavailable or layout hides it", async () => {
  mountComposer("call-draft", null);
  await screen.findByRole("button", { name: "Call the bot" });
  act(() => useVoiceSessionStore.setState({ availability: "dormant" }));
  expect(screen.queryByRole("button", { name: "Call the bot" })).toBeNull();
  act(() => {
    useVoiceSessionStore.setState({ availability: "live" });
    useLayoutStore.getState().setRegionValues("call", { shown: "hidden" });
  });
  expect(screen.queryByRole("button", { name: "Call the bot" })).toBeNull();
});

it("hides Call in the phone focus row", async () => {
  viewport.phone = true;
  viewport.keyboard = true;
  mountComposerInFocusRow("call-draft");
  await screen.findByRole("button", { name: "Send" });
  expect(screen.queryByRole("button", { name: "Call the bot" })).toBeNull();
});

it("waits for the stream handshake before offering Call", async () => {
  resetNegotiatedStreamVersions();
  mountComposer("call-draft", null);
  const call = await screen.findByRole("button", { name: "Call the bot" });
  expect(call.hasAttribute("disabled")).toBe(true);
  act(() => recordNegotiatedStreamMethodVersions("host-test", new Map()));
  expect(screen.queryByRole("button", { name: "Call the bot" })).toBeNull();
  act(() =>
    recordNegotiatedStreamMethodVersions(
      "host-test",
      new Map([
        [
          "chat.subscribe",
          { major: 1, minor: CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR - 1 },
        ],
      ]),
    ),
  );
  expect(screen.queryByRole("button", { name: "Call the bot" })).toBeNull();
  act(() =>
    recordNegotiatedStreamMethodVersions(
      "host-test",
      new Map([
        [
          "chat.subscribe",
          { major: 1, minor: CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR },
        ],
      ]),
    ),
  );
  expect(
    screen
      .getByRole("button", { name: "Call the bot" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

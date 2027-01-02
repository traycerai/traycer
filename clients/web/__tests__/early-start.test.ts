import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_KEY } from "@traycer-clients/shared/auth/web-session/record";
import { writeLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { connectEarly } from "../src/early-start";

const CONFIG = {
  ...__TRAYCER_WEB_CONFIG__,
  authnBaseUrl: "https://authn.example.invalid",
};
const MINUTE_MS = 60_000;

/** A stored sign-in whose access token has this long to live. */
function signIn(userId: string, lifeLeftMs: number): void {
  const claims = btoa(
    JSON.stringify({ exp: Math.floor((Date.now() + lifeLeftMs) / 1000) }),
  );
  localStorage.setItem(
    WEB_SESSION_KEY,
    JSON.stringify({
      v: 1,
      session: {
        token: `header.${claims}.signature`,
        refreshToken: "refresh",
        savedAt: new Date().toISOString(),
        user: { id: userId, email: `${userId}@example.invalid`, name: userId },
        rotationCode: null,
      },
    }),
  );
}

const asked = vi.fn<(path: string) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  asked.mockClear();
  vi.stubGlobal("fetch", (url: string) => {
    asked(new URL(url).pathname);
    return Promise.reject(new TypeError("Failed to fetch"));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks for the computers and a way to the one used last", async () => {
  signIn("me", 10 * MINUTE_MS);
  writeLastComputer("me", "my-mac");
  connectEarly(CONFIG);
  await vi.waitFor(() =>
    expect(asked.mock.calls.flat()).toEqual([
      "/api/v3/hosts",
      "/api/v3/hosts/my-mac/attach-grant",
    ]),
  );
});

it("never dials the computer another person used here", async () => {
  signIn("me", 10 * MINUTE_MS);
  writeLastComputer("someone-else", "their-mac");
  connectEarly(CONFIG);
  await vi.advanceTimersByTimeAsync(MINUTE_MS);
  expect(asked.mock.calls.flat()).toEqual(["/api/v3/hosts"]);
});

it.each([
  ["nobody is signed in", () => undefined],
  ["the sign-in is about to end", () => signIn("me", MINUTE_MS / 2)],
  [
    "the stored sign-in is a newer build's",
    () => localStorage.setItem(WEB_SESSION_KEY, '{"v":3,"session":{}}'),
  ],
])("asks for nothing when %s", async (_name, arrange) => {
  arrange();
  writeLastComputer("me", "my-mac");
  connectEarly(CONFIG);
  await vi.advanceTimersByTimeAsync(MINUTE_MS);
  expect(asked).not.toHaveBeenCalled();
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { readOlderHostActivity } from "../older-host-activity";

const WEBSOCKET_URL = "ws://127.0.0.1:43210/rpc";
const ANSWER = {
  busy: true,
  terminalsInUse: 99,
  breakdown: {
    workingAgents: [
      {
        agentId: "agent-1",
        epicId: "epic-1",
        tier: "turn",
        reason: null,
      },
    ],
    activeTerminalAgents: 0,
    busyTerminals: 1,
    pendingCreates: 0,
  },
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readOlderHostActivity", () => {
  it("returns only trusted work breakdown fields and ignores terminalsInUse", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(ANSWER, 200));
    vi.stubGlobal("fetch", fetchMock);

    await expect(readOlderHostActivity(WEBSOCKET_URL)).resolves.toEqual({
      workingAgents: [{ agentId: "agent-1", epicId: "epic-1" }],
      activeTerminalAgents: 0,
      busyTerminals: 1,
      pendingCreates: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/activity");
  });

  it("maps a successful idle answer to the literal idle state despite stale breakdown counts", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          busy: false,
          terminalsInUse: 99,
          breakdown: ANSWER.breakdown,
        },
        200,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(readOlderHostActivity(WEBSOCKET_URL)).resolves.toBe("idle");
  });

  it.each([
    [
      "a non-loopback websocket URL",
      "ws://example.com:43210/rpc",
      jsonResponse(ANSWER, 200),
    ],
    [
      "a malformed websocket URL",
      "not a websocket URL",
      jsonResponse(ANSWER, 200),
    ],
    [
      "an older host without the endpoint",
      WEBSOCKET_URL,
      jsonResponse({}, 404),
    ],
    [
      "a malformed response",
      WEBSOCKET_URL,
      jsonResponse({ busy: true, breakdown: null }, 200),
    ],
  ])("returns null for %s", async (_case, websocketUrl, response) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);

    await expect(readOlderHostActivity(websocketUrl)).resolves.toBeNull();
    if (
      websocketUrl.startsWith("ws://example.com") ||
      websocketUrl === "not a websocket URL"
    ) {
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("returns null when the local activity request fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(readOlderHostActivity(WEBSOCKET_URL)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

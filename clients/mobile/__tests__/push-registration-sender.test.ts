import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  nativePushTokenCalls,
  type NativePushRequest,
  type PushRegistrationSenderPluginSlice,
} from "../src/push-registration-sender";

const AUTHN = "https://authn.example/root";
const INPUT = {
  token: "apns-token",
  platform: "ios" as const,
  environment: "sandbox" as const,
  mutedSeverities: ["done", "info"],
};
const EXPECTED_BODY =
  '{"token":"apns-token","platform":"ios","environment":"sandbox","mutedSeverities":["done","info"]}';

const ANSWER_204: PushRegistrationSenderPluginSlice["send"] = async () => ({
  status: 204,
});

function fakeSender(
  send: PushRegistrationSenderPluginSlice["send"],
): PushRegistrationSenderPluginSlice & {
  send: Mock<PushRegistrationSenderPluginSlice["send"]>;
  stage: Mock<PushRegistrationSenderPluginSlice["stage"]>;
} {
  return {
    send: vi.fn(send),
    stage: vi.fn(async () => {}),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("nativePushTokenCalls", () => {
  it.each([
    [204, "ok"],
    [401, "unauthorized"],
    [403, "unauthorized"],
    [400, "rejected"],
    [302, "network-error"],
    [500, "network-error"],
  ] as const)("maps status %i to %s", async (status, kind) => {
    const plugin = fakeSender(async () => ({ status }));
    const calls = nativePushTokenCalls(plugin);

    await expect(calls.registerToken(AUTHN, "bearer", INPUT)).resolves.toEqual({
      kind,
    });
    expect(plugin.send).toHaveBeenCalledTimes(1);
  });

  it("maps a rejected native send to network-error", async () => {
    const plugin = fakeSender(async () => {
      throw new Error("transport details");
    });
    const calls = nativePushTokenCalls(plugin);

    await expect(calls.registerToken(AUTHN, "bearer", INPUT)).resolves.toEqual({
      kind: "network-error",
    });
  });

  it.each([
    ["without trailing slash", "https://authn.example/root"],
    ["with trailing slash", "https://authn.example/root/"],
  ])("joins the register URL %s", async (_label, baseUrl) => {
    const plugin = fakeSender(ANSWER_204);
    await nativePushTokenCalls(plugin).registerToken(baseUrl, "bearer", INPUT);

    expect(plugin.send).toHaveBeenCalledWith({
      url: "https://authn.example/root/api/v3/user/push-tokens",
      bearer: "bearer",
      body: EXPECTED_BODY,
    });
  });

  it("uses byte-identical ordered JSON for stage and send", async () => {
    const plugin = fakeSender(ANSWER_204);
    const calls = nativePushTokenCalls(plugin);
    const staged = {
      bearer: "bearer",
      input: INPUT,
    };

    await calls.stageRegistration(AUTHN, staged);
    await calls.registerToken(AUTHN, "bearer", INPUT);

    const stagedRequest = plugin.stage.mock.calls[0][0].request;
    const sentRequest = plugin.send.mock.calls[0][0];
    expect(stagedRequest).toEqual(sentRequest);
    expect(stagedRequest?.body).toBe(EXPECTED_BODY);
  });

  it("uses the remove URL and token-only body", async () => {
    const plugin = fakeSender(ANSWER_204);
    await nativePushTokenCalls(plugin).removeToken(AUTHN, "bearer", "token-1");

    expect(plugin.send).toHaveBeenCalledWith({
      url: "https://authn.example/root/api/v3/user/push-tokens/remove",
      bearer: "bearer",
      body: '{"token":"token-1"}',
    });
  });

  it("clears a staged request before removing and continues if clearing fails", async () => {
    const order: string[] = [];
    const plugin = {
      send: vi.fn(async (request: { url: string }) => {
        order.push("send:" + request.url);
        return { status: 204 };
      }),
      stage: vi.fn(
        async ({ request }: { request: NativePushRequest | null }) => {
          order.push(request === null ? "stage:null" : "stage:request");
          throw new Error("native stage clear failed");
        },
      ),
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = nativePushTokenCalls(plugin);

    await expect(
      calls.removeToken(AUTHN, "bearer", "token-1"),
    ).resolves.toEqual({ kind: "ok" });

    expect(order).toEqual([
      "stage:null",
      "send:https://authn.example/root/api/v3/user/push-tokens/remove",
    ]);
    expect(warning).toHaveBeenCalled();
  });

  it("passes stage(null) to native", async () => {
    const plugin = fakeSender(ANSWER_204);
    await nativePushTokenCalls(plugin).stageRegistration(AUTHN, null);

    expect(plugin.stage).toHaveBeenCalledWith({ request: null });
  });

  it("returns a native stage rejection for the controller to handle", async () => {
    const plugin = fakeSender(ANSWER_204);
    plugin.stage.mockRejectedValue(new Error("private native detail"));
    const calls = nativePushTokenCalls(plugin);

    await expect(
      calls.stageRegistration(AUTHN, { bearer: "bearer", input: INPUT }),
    ).rejects.toThrow("private native detail");
  });
});

import { describe, expect, it, vi } from "vitest";
import type { VoiceAnswerRequest } from "@traycer-clients/shared/host-client/voice-sessions";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  deviceSignIn,
  externalSessionForUser,
  makeService,
  setupAuthServiceLifecycleFixture,
} from "@/lib/auth/__tests__/auth-service-lifecycle.fixture";

const REQUEST: VoiceAnswerRequest = {
  card: {
    kind: "approval",
    title: "Run the tests",
    fields: [],
    summary: null,
    candidate: null,
  },
  said: "yes",
};

setupAuthServiceLifecycleFixture();

async function startedCall() {
  const { service, host } = makeService();
  await service.start();
  await deviceSignIn(service, host, "call-token");
  const authority = service.captureVoiceCallAuthority();
  if (authority === null) throw new Error("no authority to capture");
  const answerVoiceCard = vi
    .spyOn(host, "answerVoiceCard")
    .mockResolvedValue({ kind: "unavailable" });
  return { service, authority, answerVoiceCard };
}

describe("answerVoiceCard", () => {
  it("sends under the call's account, with its current bearer", async () => {
    const { service, authority, answerVoiceCard } = await startedCall();

    await expect(
      service.answerVoiceCard("vs_123", REQUEST, authority),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(answerVoiceCard.mock.calls).toEqual([
      ["call-token", "vs_123", REQUEST],
    ]);
  });

  it.each<[string, (service: AuthService) => Promise<void> | void]>([
    [
      "another account signed in",
      (service) => {
        service.applyExternalSession(
          externalSessionForUser("user-2", "other-token"),
        );
      },
    ],
    [
      "the person signed out",
      async (service) => {
        await service.signOut();
      },
    ],
  ])("sends nothing once %s", async (_name, leave) => {
    const { service, authority, answerVoiceCard } = await startedCall();
    await leave(service);

    await expect(
      service.answerVoiceCard("vs_123", REQUEST, authority),
    ).resolves.toEqual({ kind: "principal-changed" });
    expect(answerVoiceCard).not.toHaveBeenCalled();
  });
});

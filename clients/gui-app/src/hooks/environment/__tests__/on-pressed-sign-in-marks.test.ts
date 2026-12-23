import { describe, expect, it } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mayHaveReachedHost } from "@traycer-clients/shared/host-transport/host-messenger";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  onPressedSignIn,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";

function pressedOn(current: { live: boolean }): PressedCloudSave {
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "bearer" },
    transport: () => Promise.reject(new Error("the test sends nothing itself")),
    onOriginSignIn: () => current.live,
  };
  return { cloud, notice: { shows: () => true, hold: () => undefined } };
}

async function failureOf(run: () => Promise<unknown>): Promise<HostRpcError> {
  const failure = await run().then(
    () => null,
    (error: unknown) => error,
  );
  if (!(failure instanceof SettingsSaveSignInEndedError))
    throw new Error("expected an ended press");
  return failure;
}

describe("onPressedSignIn's ended failure", () => {
  it("is never sent when the sign-in ended before the run", async () => {
    const sign = { live: false };
    let ran = false;

    const failure = await failureOf(() =>
      onPressedSignIn(pressedOn(sign), "settings.save", null, () => {
        ran = true;
        return Promise.resolve(1);
      }),
    );

    expect(ran).toBe(false);
    expect(wasRequestNotSent(failure)).toBe(true);
    expect(hostWriteFailureOutcome(failure, null)).toBe("not-sent");
  });

  it("may have reached the host when the sign-in ended during a run that failed", async () => {
    const sign = { live: true };

    const failure = await failureOf(() =>
      onPressedSignIn(pressedOn(sign), "settings.save", null, () => {
        sign.live = false;
        return Promise.reject(new Error("the run failed"));
      }),
    );

    expect(wasRequestNotSent(failure)).toBe(false);
    expect(mayHaveReachedHost(failure)).toBe(true);
    expect(hostWriteFailureOutcome(failure, null)).toBe("unknown");
  });

  it("is the run's own failure while the sign-in holds", async () => {
    const sign = { live: true };
    const boom = new Error("the run failed");

    await expect(
      onPressedSignIn(pressedOn(sign), "settings.save", null, () =>
        Promise.reject(boom),
      ),
    ).rejects.toBe(boom);
  });
});

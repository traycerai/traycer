import { describe, expect, it } from "vitest";
import {
  EnvironmentCloudError,
  EnvironmentTransportError,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  markMayHaveReachedHost,
  markRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

describe("mayHaveLanded", () => {
  it.each([
    {
      failure: "a lost answer",
      error: new EnvironmentTransportError("No answer.", new Error("lost")),
      landed: true,
    },
    {
      failure: "a server failure",
      error: new EnvironmentCloudError("unavailable", "Unavailable."),
      landed: true,
    },
    {
      failure: "a refusal",
      error: new EnvironmentCloudError("invalid", "Refused."),
      landed: false,
    },
    {
      failure: "a request that was never sent",
      error: new EnvironmentCloudError("no_response", "Connect."),
      landed: false,
    },
  ])(
    "is $landed for $failure, raw and as the host's error",
    ({ error, landed }) => {
      expect(mayHaveLanded(error)).toBe(landed);
      expect(
        mayHaveLanded(
          environmentCloudHostError("environment.secrets.destroy", error),
        ),
      ).toBe(landed);
    },
  );

  it.each([
    { marked: "may have gone out", mark: markMayHaveReachedHost, landed: true },
    { marked: "was never sent", mark: markRequestNotSent, landed: false },
  ])(
    "is $landed for an ended sign-in whose request $marked",
    ({ mark, landed }) => {
      const error = new SettingsSaveSignInEndedError(
        "environment.secrets.destroy",
        { shows: () => true, hold: () => undefined },
        null,
        null,
      );
      mark(error);

      expect(mayHaveLanded(error)).toBe(landed);
    },
  );
});

import { describe, expect, it } from "vitest";
import {
  EnvironmentCloudError,
  EnvironmentTransportError,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";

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
});

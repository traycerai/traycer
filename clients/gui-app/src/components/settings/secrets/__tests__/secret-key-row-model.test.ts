import { describe, expect, it } from "vitest";
import type { SecretAccessFields } from "@/hooks/environment/team/use-environment-secret-access";
import { secretKeyRowModel } from "@/components/settings/secrets/secret-key-row-model";
import { secretRowFixture } from "./secret-row-test-support";

const SAVED_AT = Date.UTC(2026, 10, 3, 9, 30);
const FIXED: SecretAccessFields = {
  accessMode: "fixed",
  destinationPatterns: [],
  accessRevision: 0,
};

describe("secretKeyRowModel", () => {
  it("gives an environment key every action, its audience and limit, and the date it changed", () => {
    const model = secretKeyRowModel({
      secret: secretRowFixture({ name: "API_KEY", updatedAt: 7 }),
      access: {
        accessMode: "environment",
        destinationPatterns: ["api.stripe.com"],
        accessRevision: 1,
      },
      configurationName: "Personal",
      servers: ["Linear"],
      currentValueSavedAt: SAVED_AT,
    });

    expect(model).toEqual({
      updatedAt: 7,
      openedLine: "All sandboxes in Personal · Only api.stripe.com",
      actions: ["replace", "limits", "remove"],
    });
  });

  it("gives a fixed key Replace and Remove, where it is sent and what uses it, and the date its value was saved", () => {
    const model = secretKeyRowModel({
      secret: secretRowFixture({
        destinations: ["router.huggingface.co", "api.stripe.com"],
        updatedAt: 7,
      }),
      access: FIXED,
      configurationName: "Personal",
      servers: ["A", "B", "C", "D"],
      currentValueSavedAt: SAVED_AT,
    });

    expect(model).toEqual({
      updatedAt: SAVED_AT,
      openedLine:
        "Sent to router.huggingface.co, api.stripe.com · Used by A, B and 2 more",
      actions: ["replace", "remove"],
    });
  });

  it.each([
    {
      part: "its addresses",
      destinations: ["api.stripe.com"],
      servers: [],
      line: "Sent to api.stripe.com",
    },
    {
      part: "its servers",
      destinations: [],
      servers: ["Linear"],
      line: "Used by Linear",
    },
  ])(
    "names only $part when a fixed key has just that",
    ({ destinations, servers, line }) => {
      const model = secretKeyRowModel({
        secret: secretRowFixture({ destinations }),
        access: FIXED,
        configurationName: "Personal",
        servers,
        currentValueSavedAt: SAVED_AT,
      });

      expect(model.openedLine).toBe(line);
    },
  );

  it("falls back to when the key changed until the current value's date is known, and has nothing to open or replace", () => {
    const model = secretKeyRowModel({
      secret: secretRowFixture({
        destinations: [],
        currentVersionId: null,
        updatedAt: 7,
      }),
      access: FIXED,
      configurationName: "Personal",
      servers: [],
      currentValueSavedAt: null,
    });

    expect(model).toEqual({
      updatedAt: 7,
      openedLine: null,
      actions: ["remove"],
    });
  });
  it.each([
    {
      mode: "environment",
      access: {
        accessMode: "environment",
        destinationPatterns: ["api.github.com"],
        accessRevision: 1,
      },
    },
    { mode: "fixed", access: FIXED },
  ] as const)(
    "offers no action on a managed GitHub key in $mode mode",
    ({ access }) => {
      const model = secretKeyRowModel({
        secret: secretRowFixture({
          name: "GH_TOKEN",
          kind: "github",
          currentVersionId: "ver-1",
        }),
        access,
        configurationName: "Personal",
        servers: [],
        currentValueSavedAt: SAVED_AT,
      });

      expect(model.actions).toEqual([]);
    },
  );
});

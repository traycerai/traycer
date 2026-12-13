import { describe, expect, it } from "vitest";
import type { EnvironmentLocalSwitch } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import {
  LOCAL_SANDBOX_LINE,
  SWITCH_TO_LOCAL_OPTION_DETAIL,
} from "@/components/settings/move/switch-to-local-copy";
import { hostSettingsRowModel } from "@/components/settings/panels/host-overview-settings-card-model";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";

const OPERATION_ID = "00000000-0000-4000-8000-0000000000a1";

const PERSONAL_BINDING: EnvironmentHostBinding = {
  hostId: "sandbox",
  environment: {
    environmentId: "personal",
    ownerKind: "user",
    ownerId: "user-a",
    roomId: "room-a",
    label: "Personal",
  },
  explicit: false,
  enrolledByUserId: null,
  canUnbind: false,
};

const OFFERED = { canSwitchToLocal: true, sharingGeneration: 4 };

function statusWith(localSwitch: EnvironmentLocalSwitch | null) {
  return { ...environmentStatusFixture({}), localSwitch };
}

function switchIn(
  state: EnvironmentLocalSwitch["state"],
  failure: EnvironmentLocalSwitch["failure"],
): EnvironmentLocalSwitch {
  return { localOperationId: OPERATION_ID, state, failure };
}

describe("hostSettingsRowModel · Switch to Local", () => {
  it("offers Local as the sandbox's switch only where the sandbox answers canSwitchToLocal", () => {
    const model = hostSettingsRowModel(
      statusWith(null),
      PERSONAL_BINDING,
      { name: "Build box", isSandbox: true },
      OFFERED,
    );
    expect(model).toEqual({
      kind: "select",
      value: "personal",
      description: "Runs Personal",
      options: [
        {
          value: "personal",
          label: "Personal",
          detail: "Runs Personal",
          action: "move",
        },
        {
          value: "local",
          label: "Build box",
          detail: SWITCH_TO_LOCAL_OPTION_DETAIL,
          action: "switch_to_local",
        },
      ],
      notice: null,
    });
  });

  it.each([
    ["the sandbox refuses", { canSwitchToLocal: false, sharingGeneration: 4 }],
    [
      "the sandbox cannot report its arrangement",
      { canSwitchToLocal: true, sharingGeneration: null },
    ],
    ["the sandbox predates the offer", null],
  ] as const)("offers a sandbox only Personal when %s", (_name, offer) => {
    const model = hostSettingsRowModel(
      statusWith(null),
      PERSONAL_BINDING,
      { name: "Build box", isSandbox: true },
      offer,
    );
    expect(model.kind).toBe("select");
    if (model.kind !== "select") return;
    expect(model.options.map((option) => option.action)).toEqual(["move"]);
  });

  it("still offers a computer on the same status its Stop sharing", () => {
    const model = hostSettingsRowModel(
      statusWith(null),
      PERSONAL_BINDING,
      { name: "Build box", isSandbox: false },
      null,
    );
    expect(model.kind).toBe("select");
    if (model.kind !== "select") return;
    expect(model.options.map((option) => option.action)).toEqual([
      "move",
      "stop_sharing",
    ]);
  });

  it.each([
    ["fencing", "fencing"],
    ["cleanup_pending", "cleanup_pending"],
  ] as const)(
    "shows a %s switch as under way, whatever else the status says",
    (state, expected) => {
      expect(
        hostSettingsRowModel(
          {
            ...statusWith(switchIn(state, null)),
            planes: { records: "local", broker: "local", room: "local" },
          },
          null,
          { name: "Build box", isSandbox: true },
          OFFERED,
        ),
      ).toEqual({ kind: "local_switch", state: expected });
    },
  );

  it("says Local, with the owner's terms, only once the sandbox reports it local", () => {
    expect(
      hostSettingsRowModel(
        {
          ...statusWith(switchIn("local", null)),
          principal: null,
          planes: { records: "local", broker: "local", room: "local" },
        },
        null,
        { name: "Build box", isSandbox: true },
        null,
      ),
    ).toEqual({
      kind: "select",
      value: "local",
      description: LOCAL_SANDBOX_LINE,
      options: [
        {
          value: "personal",
          label: "Personal",
          detail: "Runs Personal",
          action: "move",
        },
        {
          value: "local",
          label: "Build box",
          detail: SWITCH_TO_LOCAL_OPTION_DETAIL,
          action: "none",
        },
      ],
      notice: null,
    });
  });

  it("keeps the sandbox on Personal and says why a stopped switch stopped", () => {
    const model = hostSettingsRowModel(
      statusWith(switchIn("failed", "cleanup_unconfirmed")),
      PERSONAL_BINDING,
      { name: "Build box", isSandbox: true },
      OFFERED,
    );
    expect(model).toMatchObject({
      kind: "select",
      value: "personal",
      notice:
        "Switching to Local stopped: shared access could not be confirmed removed.",
    });
  });

  it("says a stale-operation stop without claiming nothing was withdrawn", () => {
    const model = hostSettingsRowModel(
      statusWith(switchIn("failed", "operation_stale")),
      PERSONAL_BINDING,
      { name: "Build box", isSandbox: true },
      OFFERED,
    );
    expect(model).toMatchObject({
      kind: "select",
      notice: "Switching to Local stopped: this sandbox's sharing changed.",
    });
  });

  it("reads an absent switch as none", () => {
    expect(
      hostSettingsRowModel(
        environmentStatusFixture({}),
        PERSONAL_BINDING,
        { name: "Build box", isSandbox: true },
        null,
      ),
    ).toMatchObject({ kind: "select", value: "personal", notice: null });
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import * as sonner from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { z } from "zod";
import type {
  EnvironmentCloudSource,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { createEnvironmentCloud } from "@traycer-clients/shared/environment/__tests__/environment-cloud-test-support";
import type { HostLocalRefusal } from "@traycer-clients/shared/environment/host-local-intent";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentLocalSwitchResponse,
  EnvironmentMoveStopPreviewResponseV13,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  LocalSwitchSession,
  type LocalSwitchHold,
} from "@/components/settings/move/stop-sharing-session";
import {
  localIntentRefusalLine,
  LOCAL_SWITCH_STALE_LINE,
  SWITCH_TO_LOCAL_EFFECT,
  switchPreviewChangedLine,
} from "@/components/settings/move/switch-to-local-copy";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";

const HOST_ID = "local-switch-test-host";

const cloudHarness = vi.hoisted(() => ({
  source: null as EnvironmentCloudSource | null,
}));

vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => cloudHarness.source,
  }),
);

const intentBodySchema = z.object({
  localOperationId: z.string(),
  sharingGeneration: z.number(),
});

/** What authn answers one intent: a refusal, or the state it records. */
type IntentStep =
  | { readonly refusal: HostLocalRefusal }
  | { readonly state: "fencing" | "done" | "abandoned" };

type NeedsChoice = EnvironmentMoveStopPreviewResponseV13["needsChoice"][number];

const NEEDS_EDITOR: NeedsChoice = {
  row: {
    kind: "variable",
    key: "EDITOR",
    os: "any",
    label: "EDITOR",
    detail: null,
  },
  reason: "edited_here",
  origin: "changed_here",
  usedBy: [],
};

function answered(
  outcome: EnvironmentLocalSwitchResponse["outcome"],
): EnvironmentLocalSwitchResponse {
  return {
    outcome,
    sharingGeneration: outcome === "local" ? 5 : null,
    profileResults: null,
    staleSignIns: null,
  };
}

function lostAnswer(): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "answer lost",
    requestId: "switch",
    method: "environment.local.switch",
    fatalDetails: null,
  });
}

interface Scenario {
  /** authn's answers in turn; every later intent is recorded as fencing. */
  readonly intents: IntentStep[];
  /** The sandbox's answer to each switch, in turn; the last one repeats. */
  readonly switches: readonly (() => EnvironmentLocalSwitchResponse)[];
  /** Each preview read, in turn; the last one repeats. */
  readonly previews: readonly (readonly NeedsChoice[])[];
  /** The status read after a switch went out, given that switch's id. */
  readonly status: (operationId: string) => EnvironmentStatusResponseV14;
}

interface Run {
  readonly intents: () => readonly EnvironmentTransportRequest[];
  readonly intentIds: () => string[];
  readonly previewParams: () => readonly unknown[];
  readonly switchParams: () => { localOperationId: string }[];
  readonly say: MockInstance<typeof sonner.toast>;
}

function SwitchView(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const [open, setOpen] = useState(true);
  const [localOperationId, setLocalOperationId] = useState<string | null>(null);
  const hold: LocalSwitchHold = {
    sharingGeneration: 4,
    localOperationId,
    onOperation: setLocalOperationId,
  };
  return (
    <>
      <LocalSwitchSession
        client={props.client}
        hostId={HOST_ID}
        hostName="Build box"
        localSwitch={hold}
        open={open}
        onOpenChange={setOpen}
      />
      {open ? null : <p data-testid="sheet-closed">closed</p>}
    </>
  );
}

function renderSwitch(scenario: Scenario): Run {
  const requests: EnvironmentTransportRequest[] = [];
  const switchParams: { localOperationId: string }[] = [];
  const previewParams: unknown[] = [];
  const cloud = {
    ...createEnvironmentCloud("synthetic-test-bearer"),
    transport: (request: EnvironmentTransportRequest) => {
      requests.push(request);
      const step = scenario.intents.shift() ?? { state: "fencing" };
      const { localOperationId } = intentBodySchema.parse(request.body);
      return Promise.resolve(
        "refusal" in step
          ? { status: 409, text: JSON.stringify({ code: step.refusal }) }
          : {
              status: 200,
              text: JSON.stringify({
                localOperationId,
                state: step.state,
                sharingGeneration: 4,
              }),
            },
      );
    },
  };
  cloudHarness.source = () => cloud;
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.move.stopPreview": (params) => {
        const read =
          scenario.previews[
            Math.min(previewParams.length, scenario.previews.length - 1)
          ];
        previewParams.push(params);
        return { managed: [], needsChoice: [...read] };
      },
      "environment.local.switch": (params) => {
        switchParams.push(params);
        const answer =
          scenario.switches[
            Math.min(switchParams.length - 1, scenario.switches.length - 1)
          ];
        return answer();
      },
      "environment.status": () => {
        const sent = switchParams.at(0);
        return sent === undefined
          ? environmentStatusFixture({})
          : scenario.status(sent.localOperationId);
      },
    },
  });
  recordNegotiatedHostManifest(
    HOST_ID,
    buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  );
  const say = vi.spyOn(sonner, "toast");
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <SwitchView client={client} />
    </QueryClientProvider>,
  );
  return {
    intents: () => requests,
    intentIds: () =>
      requests.map(
        (request) => intentBodySchema.parse(request.body).localOperationId,
      ),
    previewParams: () => previewParams,
    switchParams: () => switchParams,
    say,
  };
}

function scenario(overrides: Partial<Scenario>): Scenario {
  return {
    intents: [],
    switches: [() => answered("local")],
    previews: [[]],
    status: () => environmentStatusFixture({}),
    ...overrides,
  };
}

async function pressSwitch(): Promise<void> {
  const confirm = await screen.findByRole("button", {
    name: "Switch to Local",
  });
  await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
  fireEvent.click(confirm);
}

const LOST = [
  () => {
    throw lostAnswer();
  },
];

beforeEach(() => {
  cloudHarness.source = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
});

describe("<LocalSwitchSession />", () => {
  it("states the owner's terms, then switches under the recorded intent with no Personal sign-in", async () => {
    const run = renderSwitch(scenario({}));

    expect(
      await screen.findByRole("heading", { name: "Switch Build box to Local" }),
    ).toBeTruthy();
    expect(screen.getByText(SWITCH_TO_LOCAL_EFFECT)).toBeTruthy();
    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    const [operationId] = run.intentIds();
    expect(
      run.intents().map(({ method, url, body }) => ({ method, url, body })),
    ).toEqual([
      {
        method: "POST",
        url: `https://authn.example.test/api/v3/hosts/${HOST_ID}/local`,
        body: { localOperationId: operationId, sharingGeneration: 4 },
      },
    ]);
    expect(run.previewParams()).toEqual([{ profileMode: null }]);
    expect(run.switchParams()).toEqual([
      {
        localOperationId: operationId,
        sharingGeneration: 4,
        choices: [],
        profileMode: null,
        profileSignIns: [],
      },
    ]);
  });

  it("closes the sheet without asking the sandbox when another operation is open", async () => {
    const run = renderSwitch(
      scenario({ intents: [{ refusal: "operation_open" }] }),
    );

    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    expect(run.switchParams()).toEqual([]);
    expect(screen.queryByTestId("stop-sharing-refusal")).toBeNull();
  });

  it("keeps the sheet and the operation after a refusal that leaves it open", async () => {
    const run = renderSwitch(
      scenario({ intents: [{ refusal: "host_not_capable" }] }),
    );

    await pressSwitch();
    expect(
      await screen.findByText(localIntentRefusalLine("host_not_capable")),
    ).toBeTruthy();
    expect(screen.queryByTestId("sheet-closed")).toBeNull();
    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    const [firstId, secondId] = run.intentIds();
    expect(secondId).toBe(firstId);
  });

  it("starts a new operation after a refusal that ends it", async () => {
    const run = renderSwitch(
      scenario({ intents: [{ refusal: "sharing_generation_stale" }] }),
    );

    await pressSwitch();
    expect(
      await screen.findByText(
        localIntentRefusalLine("sharing_generation_stale"),
      ),
    ).toBeTruthy();
    await pressSwitch();
    await waitFor(() => expect(run.switchParams()).toHaveLength(1));

    const [firstId, secondId] = run.intentIds();
    expect(secondId).not.toBe(firstId);
  });

  it("keeps the sheet open and starts a new operation when the sandbox answers it stale", async () => {
    const run = renderSwitch(
      scenario({ switches: [() => answered("operation_stale")] }),
    );

    await pressSwitch();
    expect(await screen.findByText(LOCAL_SWITCH_STALE_LINE)).toBeTruthy();
    await pressSwitch();
    await waitFor(() => expect(run.switchParams()).toHaveLength(2));

    const [firstId, secondId] = run.intentIds();
    expect(secondId).not.toBe(firstId);
    expect(screen.queryByTestId("sheet-closed")).toBeNull();
  });

  it("does not ask the sandbox about an intent authn abandoned, and starts a new operation", async () => {
    const run = renderSwitch(scenario({ intents: [{ state: "abandoned" }] }));

    await pressSwitch();
    expect(await screen.findByText(LOCAL_SWITCH_STALE_LINE)).toBeTruthy();
    expect(run.switchParams()).toEqual([]);
    expect(screen.queryByTestId("sheet-closed")).toBeNull();
    await pressSwitch();
    await waitFor(() => expect(run.intentIds()).toHaveLength(2));

    const [firstId, secondId] = run.intentIds();
    expect(secondId).not.toBe(firstId);
  });

  it("still asks the sandbox about an intent authn already finished", async () => {
    const run = renderSwitch(scenario({ intents: [{ state: "done" }] }));

    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    expect(run.switchParams().map((p) => p.localOperationId)).toEqual(
      run.intentIds(),
    );
  });

  it("shows the rows that changed and keeps the operation when the sandbox wants a choice", async () => {
    const run = renderSwitch(
      scenario({
        switches: [() => answered("choices_missing"), () => answered("local")],
        previews: [[], [NEEDS_EDITOR]],
      }),
    );

    await pressSwitch();
    expect(
      (await screen.findByTestId("stop-sharing-preview-changed")).textContent,
    ).toBe(switchPreviewChangedLine(["EDITOR"]));
    fireEvent.click(
      screen.getByTestId("stop-sharing-choice-variable-EDITOR-keep_locally"),
    );
    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    const [firstId, secondId] = run.intentIds();
    expect(secondId).toBe(firstId);
  });

  it("closes the sheet when the sandbox says it is no longer shared", async () => {
    renderSwitch(scenario({ switches: [() => answered("not_shared")] }));

    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
  });

  it("closes the sheet with no toast when a lost answer's status names this operation", async () => {
    const run = renderSwitch(
      scenario({
        switches: LOST,
        status: (operationId) => ({
          ...environmentStatusFixture({}),
          localSwitch: {
            localOperationId: operationId,
            state: "fencing",
            failure: null,
          },
        }),
      }),
    );

    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    expect(run.say).not.toHaveBeenCalled();
  });

  it.each([
    [
      "names no operation",
      () => ({ ...environmentStatusFixture({}), localSwitch: null }),
    ],
    [
      "cannot be read",
      () => {
        throw new Error("status unavailable");
      },
    ],
  ])(
    "says so once and keeps the sheet and the operation when a lost answer's status %s",
    async (_name, status) => {
      const run = renderSwitch(scenario({ switches: LOST, status }));

      await pressSwitch();
      await waitFor(() => expect(run.say).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId("sheet-closed")).toBeNull();
      await pressSwitch();

      await waitFor(() => expect(run.switchParams()).toHaveLength(2));
      const [firstId, secondId] = run.intentIds();
      expect(secondId).toBe(firstId);
    },
  );
});

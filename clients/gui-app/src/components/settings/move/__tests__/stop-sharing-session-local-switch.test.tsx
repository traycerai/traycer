import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  EnvironmentCloudSource,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { createEnvironmentCloud } from "@traycer-clients/shared/environment/__tests__/environment-cloud-test-support";
import type { HostLocalRefusal } from "@traycer-clients/shared/environment/host-local-intent";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { EnvironmentLocalSwitchResponse } from "@traycer/protocol/host/environment/move-contracts";
import { LocalSwitchSession } from "@/components/settings/move/stop-sharing-session";
import {
  localIntentRefusalLine,
  SWITCH_TO_LOCAL_EFFECT,
} from "@/components/settings/move/switch-to-local-copy";
import {
  failed,
  HOST_ID,
  makeHarness,
  preview,
  providerList,
  successful,
  type RemoteHarness,
} from "./stop-sharing-session-test-support";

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

/**
 * authn's intent route: refuses with `refusals` in turn, then records every
 * later intent as the operation it names.
 */
function intentRoute(
  refusals: HostLocalRefusal[],
): EnvironmentTransportRequest[] {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud = {
    ...createEnvironmentCloud("synthetic-test-bearer"),
    transport: (request: EnvironmentTransportRequest) => {
      requests.push(request);
      const refusal = refusals.shift();
      const body =
        refusal === undefined
          ? {
              localOperationId: intentBodySchema.parse(request.body)
                .localOperationId,
              state: "fencing",
              sharingGeneration: 4,
            }
          : { code: refusal };
      return Promise.resolve({
        status: refusal === undefined ? 200 : 409,
        text: JSON.stringify(body),
      });
    },
  };
  cloudHarness.source = () => cloud;
  return requests;
}

function intentIds(requests: readonly EnvironmentTransportRequest[]): string[] {
  return requests.map(
    (request) => intentBodySchema.parse(request.body).localOperationId,
  );
}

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

function sandbox(
  outcome: EnvironmentLocalSwitchResponse["outcome"],
): RemoteHarness {
  return makeHarness(({ method }) => {
    if (method === "environment.move.stopPreview")
      return successful(preview(undefined));
    if (method === "environment.local.switch")
      return successful(answered(outcome));
    if (method === "providers.list") return successful(providerList([]));
    return failed("E_UNEXPECTED", `unexpected method: ${method}`);
  });
}

function SwitchView(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <>
      <LocalSwitchSession
        client={props.client}
        hostId={HOST_ID}
        hostName="Build box"
        localSwitch={{ sharingGeneration: 4 }}
        open={open}
        onOpenChange={setOpen}
      />
      {open ? null : <p data-testid="sheet-closed">closed</p>}
    </>
  );
}

async function renderSwitch(harness: RemoteHarness): Promise<void> {
  harness.session.start();
  await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
  render(
    <QueryClientProvider client={harness.queryClient}>
      <SwitchView client={harness.client} />
    </QueryClientProvider>,
  );
}

function sentParams(harness: RemoteHarness, method: string): unknown[] {
  return harness.relay.unaryRequests
    .filter((request) => request.method === method)
    .map((request) => request.params);
}

async function pressSwitch(): Promise<void> {
  const confirm = await screen.findByRole("button", {
    name: "Switch to Local",
  });
  await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
  fireEvent.click(confirm);
}

beforeEach(() => {
  cloudHarness.source = null;
});

describe("<LocalSwitchSession />", () => {
  it("states the owner's terms, then switches under the recorded intent with no Personal sign-in", async () => {
    const harness = sandbox("local");
    const intents = intentRoute([]);
    await renderSwitch(harness);

    expect(
      await screen.findByRole("heading", { name: "Switch Build box to Local" }),
    ).toBeTruthy();
    expect(screen.getByText(SWITCH_TO_LOCAL_EFFECT)).toBeTruthy();
    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    const [operationId] = intentIds(intents);
    expect(
      intents.map(({ method, url, body }) => ({ method, url, body })),
    ).toEqual([
      {
        method: "POST",
        url: `https://authn.example.test/api/v3/hosts/${HOST_ID}/local`,
        body: { localOperationId: operationId, sharingGeneration: 4 },
      },
    ]);
    expect(sentParams(harness, "environment.local.switch")).toEqual([
      {
        localOperationId: operationId,
        sharingGeneration: 4,
        choices: [],
        profileMode: null,
        profileSignIns: [],
      },
    ]);
    expect(sentParams(harness, "environment.move.stopPreview")).toEqual([
      { profileMode: null },
    ]);
  });

  it("keeps one operation across a retry after a refusal that leaves it open", async () => {
    const harness = sandbox("pending_cleanup");
    const intents = intentRoute(["operation_open"]);
    await renderSwitch(harness);

    await pressSwitch();
    expect(
      await screen.findByText(localIntentRefusalLine("operation_open")),
    ).toBeTruthy();
    expect(sentParams(harness, "environment.local.switch")).toEqual([]);
    await pressSwitch();

    expect(await screen.findByTestId("sheet-closed")).toBeTruthy();
    const [firstId, secondId] = intentIds(intents);
    expect(secondId).toBe(firstId);
  });

  it("starts a new operation after a refusal that ends it", async () => {
    const harness = sandbox("local");
    const intents = intentRoute(["sharing_generation_stale", "operation_open"]);
    await renderSwitch(harness);

    await pressSwitch();
    expect(
      await screen.findByText(
        localIntentRefusalLine("sharing_generation_stale"),
      ),
    ).toBeTruthy();
    await pressSwitch();
    expect(
      await screen.findByText(localIntentRefusalLine("operation_open")),
    ).toBeTruthy();

    const [firstId, secondId] = intentIds(intents);
    expect(secondId).not.toBe(firstId);
    expect(sentParams(harness, "environment.local.switch")).toEqual([]);
  });

  it("keeps the sheet open and starts a new operation when the sandbox answers it stale", async () => {
    const harness = sandbox("operation_stale");
    const intents = intentRoute([]);
    await renderSwitch(harness);

    await pressSwitch();
    expect(
      await screen.findByText(localIntentRefusalLine("operation_stale")),
    ).toBeTruthy();
    await pressSwitch();
    await waitFor(() =>
      expect(sentParams(harness, "environment.local.switch")).toHaveLength(2),
    );

    const [firstId, secondId] = intentIds(intents);
    expect(secondId).not.toBe(firstId);
    expect(screen.queryByTestId("sheet-closed")).toBeNull();
  });
});

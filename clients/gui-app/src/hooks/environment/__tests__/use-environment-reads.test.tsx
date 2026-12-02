import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import { canonicalSettingValue } from "@traycer/protocol/host/environment/settings-save-mapping";
import {
  useEnvironmentReviewRead,
  useEnvironmentStatusRead,
} from "@/hooks/environment/use-environment-reads";
import { useRereadConfigurationOnFocus } from "@/hooks/environment/use-reread-configuration-on-focus";
import {
  createReviewServiceFixture,
  type ReviewServiceFixture,
} from "@/lib/environment/__tests__/review-service-fixture";
import {
  createSettingsSaveCoordinator,
  type SettingsSaveCoordinator,
} from "@/lib/environment/settings-save-coordinator";
import { settingsSaveMemoryKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsSaveMemoryStore } from "@/stores/settings/settings-save-memory-store";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

// Personal's id is read from `environment.list` under the signed-in viewer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

const HOST_ID = "host-a";
const PERSONAL = { environmentId: "env-personal" } as const;

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
});

/** The Personal page's reader of the status, beside the cloud reads it shows. */
function PersonalReaders(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const status = useEnvironmentStatusRead(props.client, HOST_ID, true);
  useHostQuery<HostRpcRegistry, "environment.configuration.mcpServers.list">({
    cacheKeyIdentity: undefined,
    client: props.client,
    method: "environment.configuration.mcpServers.list",
    params: PERSONAL,
    options: {},
  });
  useHostQuery<HostRpcRegistry, "environment.configuration.skills.list">({
    cacheKeyIdentity: undefined,
    client: props.client,
    method: "environment.configuration.skills.list",
    params: PERSONAL,
    options: {},
  });
  return (
    <p data-testid="revision">{String(status.data?.receivedRevision ?? "")}</p>
  );
}

describe("a Personal revision change", () => {
  it("rereads the Personal MCP servers and Skills a change elsewhere moved", async () => {
    let status: EnvironmentStatusResponseV13 = environmentStatusFixture({
      principal: { kind: "personal" },
      receivedRevision: 1,
      appliedRevision: 1,
    });
    let listAsked = 0;
    let mcpAsked = 0;
    let skillsAsked = 0;
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () => status,
      "environment.list": () => {
        listAsked += 1;
        return {
          environments: [
            {
              environmentId: "env-personal",
              ownerKind: "user" as const,
              ownerId: "user-me",
              roomId: "room-personal",
              label: "Personal",
              effectiveRole: "owner" as const,
              kind: "personal" as const,
              hostCount: 1,
              providerHandle: null,
            },
          ],
        };
      },
      "environment.configuration.mcpServers.list": () => {
        mcpAsked += 1;
        return { servers: [] };
      },
      "environment.configuration.skills.list": () => {
        skillsAsked += 1;
        return {
          outcome: "listed" as const,
          revision: null,
          policyRevision: null,
          skills: [],
          deletedBundled: [],
        };
      },
    };
    const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
    const harness = mountTeamPage(personalPoolSource(), handlers);
    recordNegotiatedHostManifest(HOST_ID, {
      "environment.status": { major: 1, minor: 1 },
    });
    render(
      <harness.Wrapper>
        <PersonalReaders client={client} />
      </harness.Wrapper>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("revision").textContent).toBe("1");
      expect(mcpAsked).toBe(1);
      expect(skillsAsked).toBe(1);
      // Personal's id has been read, so the next revision can name it.
      expect(listAsked).toBe(1);
    });

    // The host reports a newer revision on its next status poll.
    status = environmentStatusFixture({
      principal: { kind: "personal" },
      receivedRevision: 2,
      appliedRevision: 2,
    });
    await harness.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
    });

    await waitFor(() => {
      expect(screen.getByTestId("revision").textContent).toBe("2");
    });
    await waitFor(() => {
      expect(mcpAsked).toBe(2);
      expect(skillsAsked).toBe(2);
    });
  });
});

const API_URL_VALUE = { value: "https://api.example" };

/** Another device's Review, as the Personal page mounts it: the held changes, the status that re-reads them, and the re-read on focus. */
function OtherDeviceReview(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const status = useEnvironmentStatusRead(props.client, HOST_ID, true);
  const review = useEnvironmentReviewRead(props.client, HOST_ID, true);
  useRereadConfigurationOnFocus(PERSONAL.environmentId);
  return (
    <>
      <p data-testid="revision">
        {String(status.data?.receivedRevision ?? "")}
      </p>
      <p data-testid="held">
        {review.data === null
          ? ""
          : review.data.entries.map((entry) => entry.key).join(",")}
      </p>
    </>
  );
}

/** One device's coordinator: the computer is not readable from it, so it matches the service's holds alone. */
function deviceCoordinator(
  service: ReviewServiceFixture,
): SettingsSaveCoordinator {
  return createSettingsSaveCoordinator({
    accountId: () => "user-me",
    cloud: () => service.cloudFor("user-me"),
    readProposals: () => Promise.resolve(null),
    now: () => Date.now(),
    schedule: () => () => undefined,
  });
}

interface OtherDevice {
  readonly service: ReviewServiceFixture;
  readonly heldId: string;
  /** Moves the revision the other device's computer reports. */
  readonly reportRevision: (revision: number) => Promise<void>;
}

/**
 * The person saved on device A; the computer proposed it; device B, whose
 * memory never held the save, opens its Review first and runs its own
 * coordinator, which applies nothing. One JS realm holds one save memory, so
 * device B's coordinator runs while it is empty and is not run again once
 * device A's save is remembered in it.
 */
async function otherDeviceFirst(): Promise<OtherDevice> {
  const service = createReviewServiceFixture(PERSONAL.environmentId);
  service.members.add("user-me");
  service.mayChange.add("user-me");
  const initialHold = service.propose({
    operationId: "6f1c1f0e-3a54-4c3e-9b1d-0d3c5a8f2a11",
    kind: "variable",
    key: "API_URL",
    os: "linux",
    hostId: HOST_ID,
    sharingGeneration: 3,
    op: "put",
    value: API_URL_VALUE,
  });
  if (initialHold === null)
    throw new Error("Expected the first proposal to hold");
  let status: EnvironmentStatusResponseV13 = environmentStatusFixture({
    principal: { kind: "personal" },
    receivedRevision: 1,
    appliedRevision: 1,
  });
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.status": () => status,
    "environment.list": () => ({
      environments: [
        {
          environmentId: PERSONAL.environmentId,
          ownerKind: "user" as const,
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
  };
  const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
  const harness = mountTeamPage(personalPoolSource(), handlers);
  setTeamEnvironmentCloudOverride(service.cloudFor("user-me"));
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "user-me",
      userName: "user-me",
      email: "user-me@example.test",
    },
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  useSettingsSaveMemoryStore.persist.setOptions({
    name: settingsSaveMemoryKey("user-me"),
  });
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
  });
  render(
    <harness.Wrapper>
      <OtherDeviceReview client={client} />
    </harness.Wrapper>,
  );
  await waitFor(() => {
    expect(screen.getByTestId("held").textContent).toBe("API_URL");
  });
  await deviceCoordinator(service).reconcile(HOST_ID);
  expect(service.applyAttempts).toEqual([]);

  const savingDevice = deviceCoordinator(service);
  const saved = await savingDevice.begin(
    {
      kind: "proposal",
      edit: {
        kind: "variable",
        key: "API_URL",
        os: "linux",
        operation: "put",
        value: API_URL_VALUE,
        canonicalValue: canonicalSettingValue(API_URL_VALUE),
      },
    },
    {
      accountId: "user-me",
      environmentId: PERSONAL.environmentId,
      hostId: HOST_ID,
      sharingGeneration: 3,
      expectedLiveRevision: null,
    },
    () => undefined,
  );
  if (saved.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${saved.kind}`);
  }
  const hold = service.propose({
    operationId: saved.ticket.id,
    kind: "variable",
    key: "API_URL",
    os: "linux",
    hostId: HOST_ID,
    sharingGeneration: 3,
    op: "put",
    value: API_URL_VALUE,
  });
  if (hold === null)
    throw new Error("Expected the save proposal to remain held");
  await savingDevice.reconcile(HOST_ID);
  expect(service.applies).toEqual([{ userId: "user-me", heldId: hold.heldId }]);
  return {
    service,
    heldId: hold.heldId,
    reportRevision: async (revision) => {
      status = environmentStatusFixture({
        principal: { kind: "personal" },
        receivedRevision: revision,
        appliedRevision: revision,
      });
      await harness.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(HOST_ID, "environment.status"),
      });
    },
  };
}

describe("another device's Review of a save it did not make", () => {
  afterEach(() => {
    useSettingsSaveMemoryStore.persist.clearStorage();
    useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  });

  it("drops the hold the saving device applied once its computer reports the new revision", async () => {
    const { service, reportRevision } = await otherDeviceFirst();

    await reportRevision(service.revision());

    await waitFor(() => {
      expect(screen.getByTestId("held").textContent).toBe("");
    });
  });

  it("drops the hold the saving device applied when its window is focused, with no revision from its computer", async () => {
    await otherDeviceFirst();
    expect(screen.getByTestId("held").textContent).toBe("API_URL");

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(screen.getByTestId("held").textContent).toBe("");
    });
  });
});

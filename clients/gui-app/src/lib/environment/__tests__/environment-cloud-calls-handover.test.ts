import { describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  callEnvironmentCloud,
  type EnvironmentCloudMethod,
} from "../environment-cloud-calls";

vi.mock("@traycer-clients/shared/environment/configuration-settings", () => {
  const fn = () => Promise.resolve({ outcome: "saved" });
  return {
    deleteConfigurationItem: fn,
    deleteConfigurationMcpServer: fn,
    listConfigurationMcpServers: fn,
    listConfigurationPlans: fn,
    putA2aScreeningPolicy: fn,
    putArtifactSharingPolicy: fn,
    putConfigurationItem: fn,
    putConfigurationPolicy: fn,
    readArtifactSharingPolicy: fn,
    readConfigurationRevision: fn,
    setConfigurationMcpServerEnabled: fn,
    unlinkConfigurationPlan: fn,
  };
});
vi.mock("@traycer-clients/shared/environment/configuration-members", () => {
  const fn = () => Promise.resolve({ outcome: "saved" });
  return Object.fromEntries(
    [
      "inviteConfigurationMember",
      "readConfigurationSeats",
      "recordConfigurationNoticeSeen",
      "removeConfigurationMember",
      "setConfigurationMemberRole",
    ].map((name) => [name, fn]),
  );
});
vi.mock("@traycer-clients/shared/environment/configuration-secrets", () => {
  const fn = () => Promise.resolve({ outcome: "saved" });
  return Object.fromEntries(
    [
      "consentToSecret",
      "createSecret",
      "destroySecretVersion",
      "listSecrets",
      "readSecretRotation",
      "readSecretVersions",
      "replaceSecretValue",
      "undoSecretVersion",
      "verifySecret",
    ].map((name) => [name, fn]),
  );
});

const methods: Record<EnvironmentCloudMethod, "read" | "write"> = {
  "environment.configuration.revision": "read",
  "environment.configuration.mcpServers.list": "read",
  "environment.configuration.artifactSharingPolicy.get": "read",
  "environment.members.seats": "read",
  "environment.plans.list": "read",
  "environment.secrets.list": "read",
  "environment.secrets.versions": "read",
  "environment.secrets.rotation": "read",
  "environment.configuration.items.put": "write",
  "environment.configuration.items.delete": "write",
  "environment.configuration.mcpServers.delete": "write",
  "environment.configuration.mcpServers.setEnabled": "write",
  "environment.configuration.policy.put": "write",
  "environment.configuration.a2aScreeningPolicy.put": "write",
  "environment.configuration.artifactSharingPolicy.put": "write",
  "environment.members.invite": "write",
  "environment.members.setRole": "write",
  "environment.members.remove": "write",
  "environment.members.noticeSeen": "write",
  "environment.plans.unlink": "write",
  "environment.secrets.create": "write",
  "environment.secrets.verify": "write",
  "environment.secrets.replaceValue": "write",
  "environment.secrets.undo": "write",
  "environment.secrets.destroy": "write",
  "environment.secrets.consent": "write",
};
const cloud: EnvironmentCloud = {
  authnBaseUrl: "https://authn.example.test",
  bearer: { kind: "cloud", getBearerToken: () => "token" },
  onOriginSignIn: () => true,
  transport: () => Promise.resolve({ status: 204, text: "" }),
};
const request = { environmentId: "env-1" } as RequestOfMethod<
  HostRpcRegistry,
  EnvironmentCloudMethod
>;
describe("environment cloud method hand-over", () => {
  it.each(Object.entries(methods))(
    "classifies %s as %s",
    async (method, kind) => {
      const handOver = vi.fn().mockResolvedValue(undefined);
      await callEnvironmentCloud(
        cloud,
        method as EnvironmentCloudMethod,
        request,
        { handOver, onAnswer: () => undefined },
      );
      if (kind === "write")
        expect(handOver).toHaveBeenCalledExactlyOnceWith("env-1");
      else expect(handOver).not.toHaveBeenCalled();
    },
  );
});

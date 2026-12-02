import { describe, expect, it } from "vitest";
import type { MethodVersionRegistry } from "@traycer/protocol/framework/index";
import { upgradeRequestToVersion } from "@traycer/protocol/framework/versioned-rpc";
import type { SettingsSaveMethod } from "@traycer/protocol/host/environment/settings-save-mapping";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { createDefaultFallbackPolicy } from "@traycer/protocol/host/fallback-policy";

const METHODS: Record<SettingsSaveMethod, true> = {
  "config.shell.set": true,
  "config.shell.reset": true,
  "config.shell.add": true,
  "config.shell.remove": true,
  "config.shell.revertArgs": true,
  "config.env.set": true,
  "config.env.delete": true,
  "config.browser.set": true,
  "config.agentMemories.set": true,
  "providers.setEnvOverride": true,
  "providers.deleteEnvOverride": true,
  "providers.usePackVersion": true,
  "providers.setPackPolicy": true,
  "providers.setEnabled": true,
  "providers.fallbackPolicy.set": true,
  "providers.nativeMutate": true,
  "environment.setup.put": true,
  "environment.agentDefinitions.put": true,
  "environment.agentDefinitions.delete": true,
};

const REQUESTS: Record<SettingsSaveMethod, Record<string, unknown>> = {
  "config.shell.set": {
    path: "/bin/zsh",
    args: ["-l"],
    selection: { kind: "shell", path: "/bin/zsh", args: ["-l"] },
    executableWriteGrant: null,
  },
  "config.shell.reset": { executableWriteGrant: null },
  "config.shell.add": {
    path: "/bin/zsh",
    selection: { kind: "shell", path: "/bin/zsh", args: ["-l"] },
    executableWriteGrant: null,
  },
  "config.shell.remove": {
    path: "/bin/zsh",
    selection: { kind: "shell", path: "/bin/zsh", args: ["-l"] },
    executableWriteGrant: null,
  },
  "config.shell.revertArgs": {
    path: "/bin/zsh",
    selection: { kind: "shell", path: "/bin/zsh", args: ["-l"] },
    executableWriteGrant: null,
  },
  "config.env.set": {
    key: "TOKEN",
    value: "value",
    executableWriteGrant: null,
  },
  "config.env.delete": { key: "TOKEN" },
  "config.browser.set": { agentAccess: true },
  "config.agentMemories.set": { enabled: true },
  "providers.setEnvOverride": {
    providerId: "claude-code",
    key: "TOKEN",
    value: "value",
    executableWriteGrant: null,
  },
  "providers.deleteEnvOverride": { providerId: "claude-code", key: "TOKEN" },
  "providers.usePackVersion": {
    packId: "traycer-cli",
    version: "1.2.3",
    policy: { pinnedVersion: "1.2.3", autoDownload: true },
  },
  "providers.setPackPolicy": {
    packId: "traycer-cli",
    autoDownload: true,
    policy: { pinnedVersion: null, autoDownload: true },
  },
  "providers.setEnabled": {
    providerId: "claude-code",
    enabled: true,
    profileAction: null,
  },
  "providers.fallbackPolicy.set": { policy: createDefaultFallbackPolicy() },
  "providers.nativeMutate": {
    providerId: "claude-code",
    expectedEnvironmentId: null,
    executableWriteGrant: null,
    mutation: {
      kind: "mcp",
      scope: "global",
      workspaceRoot: null,
      mutation: { action: "remove", name: "docs" },
    },
  },
  "environment.setup.put": {
    os: "macos",
    text: "bun install",
    expectedRevision: null,
    executableWriteGrant: null,
  },
  "environment.agentDefinitions.put": {
    name: "reviewer",
    text: "Review the change.",
    expectedRevision: null,
    executableWriteGrant: null,
  },
  "environment.agentDefinitions.delete": {
    name: "reviewer",
    expectedRevision: 1,
  },
};

const METHODS_IN_ORDER = Object.keys(METHODS) as SettingsSaveMethod[];
const PROPOSAL_ID = "6f1c1f0e-3a54-4c3e-9b1d-0d3c5a8f2a11";

describe("settings-save proposal id wire compatibility", () => {
  it.each(METHODS_IN_ORDER)("versions %s", (method) => {
    const registry: MethodVersionRegistry = hostRpcRegistry[method];
    const major = Math.max(
      ...Object.keys(registry).map(Number).filter(Number.isInteger),
    );
    const line = registry[major];
    const latest = line?.versions[line.latestMinor]?.contract;
    const previous = line?.versions[line.latestMinor - 1]?.contract;
    if (latest === undefined || previous === undefined) {
      throw new Error(`${method} has no minor before its latest`);
    }
    const request = REQUESTS[method];

    expect(
      latest.requestSchema.parse({ ...request, proposalId: PROPOSAL_ID }),
    ).toMatchObject({
      proposalId: PROPOSAL_ID,
    });
    expect(
      latest.requestSchema.safeParse({ ...request, proposalId: "not-a-uuid" })
        .success,
    ).toBe(false);
    expect(
      previous.requestSchema.parse({ ...request, proposalId: PROPOSAL_ID }),
    ).not.toHaveProperty("proposalId");

    const upgraded = upgradeRequestToVersion(
      registry,
      previous.schemaVersion,
      latest.schemaVersion,
      previous.requestSchema.parse(request),
    );
    expect(upgraded).not.toHaveProperty("proposalId");
    expect(latest.requestSchema.parse(upgraded)).not.toHaveProperty(
      "proposalId",
    );
  });
});

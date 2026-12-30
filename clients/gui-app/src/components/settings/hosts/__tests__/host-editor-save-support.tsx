import "../../../../../__tests__/test-browser-apis";
import { onTestFinished } from "vitest";
import { render } from "@testing-library/react";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

import { HostVariablesTab } from "../tabs/host-variables-tab";
import { HostProvidersTab } from "../tabs/host-providers-tab";
export function savedRow(input: {
  readonly hostId: string;
  readonly kind: HostOverrideRow["kind"];
  readonly key: string;
  readonly value: string;
  readonly revision: string;
}): HostOverrideRow {
  return {
    hostId: input.hostId,
    kind: input.kind,
    key: input.key,
    value: { value: input.value },
    revision: input.revision,
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}
export async function mountHostEditors(options: {
  readonly items: readonly EnvironmentConfigurationItem[];
  readonly onPut: (args: {
    readonly hostId: string;
    readonly kind: string;
    readonly body: {
      readonly key: string;
      readonly value: { readonly value: string };
      readonly revision: string | null;
    };
    readonly setHostOverrides: (
      targetHostId: string,
      rows: readonly HostOverrideRow[],
    ) => void;
    readonly getHostOverrides: (
      targetHostId: string,
    ) => readonly HostOverrideRow[];
  }) => Promise<EnvironmentTransportAnswer>;
}): Promise<{
  readonly harness: TeamPageHarness;

  readonly showEnv: () => void;
}> {
  const host = { hostId: "host-a", label: "Alpha" };
  const overridesByHost = new Map<string, readonly HostOverrideRow[]>();
  const getHostOverrides = (hostId: string): readonly HostOverrideRow[] =>
    overridesByHost.get(hostId) ?? [];
  const setHostOverrides = (
    hostId: string,
    rows: readonly HostOverrideRow[],
  ): void => {
    overridesByHost.set(hostId, rows);
  };
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [...options.items]),
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: host.hostId,
          hostLabel: host.label,
          hostPlatform: "linux",
        },
      ],
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: getHostOverrides(host.hostId) }),
  );
  for (const kind of [
    "variable",
    "host_variable",
    "env_override",
    "host_env_override",
  ] as const) {
    harness.cloudResponses.set(
      `PUT /api/v3/environments/env-a/host-overrides/${host.hostId}/${kind}`,
      async (request) => {
        const parsed: unknown =
          typeof request.body === "string"
            ? JSON.parse(request.body)
            : request.body;
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          !("key" in parsed) ||
          typeof parsed.key !== "string" ||
          !("value" in parsed) ||
          typeof parsed.value !== "object" ||
          parsed.value === null ||
          !("value" in parsed.value) ||
          typeof parsed.value.value !== "string"
        ) {
          throw new Error("unexpected override put body");
        }
        const body = {
          key: parsed.key,
          value: { value: parsed.value.value },
          revision:
            "revision" in parsed && typeof parsed.revision === "string"
              ? parsed.revision
              : null,
        };
        return options.onPut({
          hostId: host.hostId,
          kind,
          body,
          setHostOverrides,
          getHostOverrides,
        });
      },
    );
  }
  const view = render(
    <HostVariablesTab
      environmentId="env-a"
      hostId={host.hostId}
      canEdit
      focusKey={null}
    />,
    { wrapper: harness.Wrapper },
  );
  return {
    harness,
    showEnv: () =>
      view.rerender(
        <HostProvidersTab
          environmentId="env-a"
          hostId={host.hostId}
          canEdit
          focusKey={null}
          providerId="codex"
          segment="env"
          onSelect={() => undefined}
        />,
      ),
  };
}
export function holdEditorRequest(): PromiseWithResolvers<void> {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  return gate;
}

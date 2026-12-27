import "../../../../../__tests__/test-browser-apis";
import { onTestFinished, vi } from "vitest";
import { render } from "@testing-library/react";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

const queueHostMocks = vi.hoisted((): { hosts: HostScopeOption[] } => ({
  hosts: [],
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: queueHostMocks.hosts,
      listsFailed: false,
    }),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

function restoreProperty(
  target: object,
  key: string,
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function readScrollTop(parts: readonly unknown[]): number | null {
  const first = parts[0];
  if (typeof first === "object" && first !== null && "top" in first) {
    const top = first.top;
    return typeof top === "number" ? top : null;
  }
  const second = parts[1];
  return typeof second === "number" ? second : null;
}

function isScrollPane(element: HTMLElement): boolean {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll";
}

function elementExtent(element: HTMLElement, axis: "width" | "height"): number {
  if (axis === "width") {
    return 280;
  }
  return isScrollPane(element) ? 640 : 36;
}

function contentHeight(element: HTMLElement): number {
  const child = element.firstElementChild;
  if (child instanceof HTMLElement) {
    const parsed = Number.parseFloat(child.style.height);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 640;
}

function installScrollExtent(
  key: "clientHeight" | "scrollHeight",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      if (!isScrollPane(this)) {
        return 36;
      }
      return key === "clientHeight" ? 640 : contentHeight(this);
    },
  });
  return previous;
}

function installAxis(
  key: "offsetWidth" | "offsetHeight",
  axis: "width" | "height",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      return elementExtent(this, axis);
    },
  });
  return previous;
}

export function installVirtualLayout(scrollTops: number[]): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousScrollTo = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTo",
  );
  const previousWidth = installAxis("offsetWidth", "width");
  const previousHeight = installAxis("offsetHeight", "height");
  const previousClientHeight = installScrollExtent("clientHeight");
  const previousScrollHeight = installScrollExtent("scrollHeight");
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: Element): DOMRect {
      const height =
        this.getAttribute("data-testid") === "hosts-virtual-scroll" ? 640 : 36;
      return new DOMRect(0, 0, 280, height);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, ...parts: readonly unknown[]): void {
      const top = readScrollTop(parts);
      if (top === null || this.scrollTop === top) {
        return;
      }
      scrollTops.push(top);
      this.scrollTop = top;
      this.dispatchEvent(new Event("scroll"));
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "scrollTo", previousScrollTo);
    restoreProperty(HTMLElement.prototype, "offsetWidth", previousWidth);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousHeight);
    restoreProperty(
      HTMLElement.prototype,
      "clientHeight",
      previousClientHeight,
    );
    restoreProperty(
      HTMLElement.prototype,
      "scrollHeight",
      previousScrollHeight,
    );
  };
}

interface RealQueueHostSpec {
  readonly hostId: string;
  readonly label: string;
  readonly platform: "linux" | "macos";
}

export function makeQueueOverride(input: {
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

function effectiveEnvOsForKind(kind: HostOverrideRow["kind"]): "any" | null {
  return kind === "variable" || kind === "shell" || kind === "env_override"
    ? "any"
    : null;
}

export async function mountRealEditorsQueue(options: {
  readonly hosts: readonly RealQueueHostSpec[];
  readonly items: readonly EnvironmentConfigurationItem[];
  readonly initialOverrides: Readonly<
    Record<string, readonly HostOverrideRow[]>
  >;
  readonly initialQuery: string;
  readonly initialDiffers: boolean;
  readonly initialTab: "variables" | "providers";
  readonly initialProviderId: string | null;
  readonly initialSegment: "env" | null;
  readonly onPut:
    | ((args: {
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
      }) => Promise<EnvironmentTransportAnswer>)
    | null;
}): Promise<{
  readonly harness: TeamPageHarness;
  readonly getHostOverrides: (hostId: string) => readonly HostOverrideRow[];
  readonly setHostOverrides: (
    hostId: string,
    rows: readonly HostOverrideRow[],
  ) => void;
}> {
  queueHostMocks.hosts = options.hosts.map((host) =>
    hostScopeOptionFixture({
      hostId: host.hostId,
      name: host.label,
      platform: host.platform === "macos" ? "darwin-arm64" : "linux-x64",
      isLocalMachine: false,
      isActive: false,
    }),
  );

  const overridesByHost = new Map<string, readonly HostOverrideRow[]>();
  for (const host of options.hosts) {
    overridesByHost.set(
      host.hostId,
      options.initialOverrides[host.hostId] ?? [],
    );
  }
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
      hosts: options.hosts.map((host) => ({
        ...reachableHost,
        hostId: host.hostId,
        hostLabel: host.label,
        hostPlatform: host.platform === "macos" ? "darwin" : "linux",
      })),
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();

  const firstHost = options.hosts.at(0);
  if (firstHost === undefined) {
    throw new Error("expected at least one host");
  }
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  useSettingsHostScopeStore.setState({
    hostByEnvironment: {
      "team:env-a": { hostId: firstHost.hostId, name: firstHost.label },
    },
  });
  useHostsPageStore.setState({
    tab: options.initialTab,
    providerId: options.initialProviderId,
    segment: options.initialSegment,
    focusKey: null,
    query: options.initialQuery,
    differs: options.initialDiffers,
  });

  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () =>
      jsonEnvironmentAnswer({
        hosts: Array.from(overridesByHost.entries())
          .filter(([, rows]) => rows.length > 0)
          .map(([hostId, rows]) => ({
            hostId,
            overrideRevision: "1",
            entries: rows.map((row) => ({
              kind: row.kind,
              key: row.key,
              effectiveEnvOs: effectiveEnvOsForKind(row.kind),
            })),
          })),
      }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    (request) => {
      const url = new URL(request.url);
      const hostId = url.searchParams.get("hostId") ?? "";
      return jsonEnvironmentAnswer({
        overrides: overridesByHost.get(hostId) ?? [],
      });
    },
  );

  for (const host of options.hosts) {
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
          if (options.onPut !== null) {
            return options.onPut({
              hostId: host.hostId,
              kind,
              body,
              setHostOverrides,
              getHostOverrides,
            });
          }
          const existing = getHostOverrides(host.hostId).filter(
            (row) => !(row.kind === kind && row.key === body.key),
          );
          const nextRow = makeQueueOverride({
            hostId: host.hostId,
            kind,
            key: body.key,
            value: body.value.value,
            revision: String((Number(body.revision ?? "0") || 0) + 1),
          });
          setHostOverrides(host.hostId, [...existing, nextRow]);
          return jsonEnvironmentAnswer({ override: nextRow });
        },
      );
    }
  }

  render(<HostsPage />, { wrapper: harness.Wrapper });
  return { harness, getHostOverrides, setHostOverrides };
}

export function holdEditorRequest(): PromiseWithResolvers<void> {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  return gate;
}

export { queueHostMocks };

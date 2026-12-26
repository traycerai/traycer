/**
 * A computer that keeps one task's dashboard as a real one does: it applies an
 * edit whole or not at all, counts versions and names the rule a refused write
 * broke. Its figures are `dashboard-figures-fixture`'s.
 */
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { buildManifestFromRegistry } from "@traycer/protocol/framework/rpc-manifest";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  FACTORY_DASHBOARD_TABS_MAX,
  isFactoryBuiltInTabId,
  isKnownFactoryWidgetV2,
  type FactoryDashboardPersonEdit,
  type FactoryDashboardRefusal,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type FactoryDashboardVersions,
  type FactoryWidgetV2,
  type HostFactoryDashboardEditRequest,
  type HostFactoryDashboardResetRequestV20,
  type HostFactoryDashboardWriteResponse,
} from "@traycer/protocol/host/factory-dashboard";
import {
  agentsAnswer,
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  metricsAnswer,
  sandboxesAnswer,
  usageAnswer,
  workItemAnswer,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

export const DASHBOARD_HOST_ID = mockLocalHostEntry.hostId;

/** Every method the dashboard uses, as a current computer has them. */
export const DASHBOARD_METHODS = [
  "host.factory.dashboard.get",
  "host.factory.dashboard.edit",
  "host.factory.dashboard.undo",
  "host.factory.dashboard.reset",
  "host.factory.dashboard.request",
  "host.factory.metrics",
  "host.factory.metrics.custom",
  "host.work.agents",
  "host.work.items.list",
  "host.work.items.read",
  "host.usage.summary",
  "host.usage.sandboxSummary",
  "epic.getChatTitle",
] as const satisfies readonly (keyof HostRpcRegistry & string)[];

export function builtInTab(tabId: string): FactoryDashboardTab {
  const tab = DEFAULT_FACTORY_DASHBOARD_TABS.find(
    (entry) => entry.tabId === tabId,
  );
  if (tab === undefined) throw new Error(`no built-in tab ${tabId}`);
  return {
    tabId: tab.tabId,
    title: tab.title,
    builtIn: true,
    version: 0,
    inherited: [...tab.widgets],
    overrides: { widgets: {} },
    effective: [...tab.widgets],
    overriddenWidgetIds: [],
  };
}

/** A tab an agent added. */
export function ownTab(
  tabId: string,
  title: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return {
    tabId,
    title,
    builtIn: false,
    version: 1,
    inherited: [],
    overrides: {
      widgets: Object.fromEntries(
        widgets.map((widget) => [widget.widgetId, widget]),
      ),
    },
    effective: [...widgets],
    overriddenWidgetIds: widgets.map((widget) => widget.widgetId),
  };
}

export const BUILT_IN_TABS: readonly FactoryDashboardTab[] =
  DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) => builtInTab(tab.tabId));

export interface DashboardHostFixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
  readonly dashboard: () => FactoryDashboardV2;
  /** Changes the dashboard as an agent would, behind the person's back. */
  readonly change: (
    edit: (dashboard: FactoryDashboardV2) => FactoryDashboardV2,
  ) => void;
}

class Refused extends Error {
  readonly refusal: FactoryDashboardRefusal;

  constructor(rule: FactoryDashboardRefusal["rule"], tabId: string | null) {
    super(rule);
    this.refusal = { rule, tabId };
  }
}

function without(
  tabs: readonly FactoryDashboardTab[],
  tabId: string,
): FactoryDashboardTab[] {
  return tabs.filter((tab) => tab.tabId !== tabId);
}

function titleTaken(
  tabs: readonly FactoryDashboardTab[],
  title: string,
): boolean {
  return tabs.some((tab) => tab.title.toLowerCase() === title.toLowerCase());
}

export function applyEdit(
  tabs: readonly FactoryDashboardTab[],
  edit: FactoryDashboardPersonEdit,
): readonly FactoryDashboardTab[] {
  if (edit.op === "addTab") {
    if (tabs.length === FACTORY_DASHBOARD_TABS_MAX)
      throw new Refused("too_many_tabs", null);
    if (titleTaken(tabs, edit.title)) throw new Refused("title_taken", null);
    return [...tabs, ownTab(edit.tabId, edit.title, edit.widgets)];
  }
  const tab = tabs.find((entry) => entry.tabId === edit.tabId);
  if (tab === undefined) throw new Refused("tab_missing", edit.tabId);
  const others = without(tabs, edit.tabId);
  const changed = { ...tab, version: tab.version + 1 };
  const replace = (next: FactoryDashboardTab): readonly FactoryDashboardTab[] =>
    tabs.map((entry) => (entry.tabId === tab.tabId ? next : entry));
  switch (edit.op) {
    case "renameTab":
      if (titleTaken(others, edit.title))
        throw new Refused("title_taken", tab.tabId);
      return replace({ ...changed, title: edit.title });
    case "moveTab":
      return others.toSpliced(edit.index, 0, changed);
    case "removeTab":
      if (others.length === 0) throw new Refused("last_tab", tab.tabId);
      return others;
    case "putWidget": {
      const { widget } = edit;
      if (!isKnownFactoryWidgetV2(widget)) throw new Error("unknown source");
      return replace({
        ...changed,
        effective: [
          ...tab.effective.filter(
            (entry) => entry.widgetId !== widget.widgetId,
          ),
          widget,
        ].sort((a, b) => a.layout.order - b.layout.order),
      });
    }
  }
}

export function createDashboardHost(input: {
  readonly tabs: readonly FactoryDashboardTab[];
  /** Answers in place of the fixture's own, by method. */
  readonly overrides: MockHandlerMap<HostRpcRegistry>;
}): DashboardHostFixture {
  let dashboard: FactoryDashboardV2 = {
    epicId: DASHBOARD_EPIC_ID,
    kind: "task",
    layoutVersion: 1,
    tabs: [...input.tabs],
    notices: [],
    previews: [],
    previewCalls: null,
    requests: [],
  };
  const isStale = (versions: FactoryDashboardVersions): boolean =>
    (versions.layout !== null && versions.layout !== dashboard.layoutVersion) ||
    Object.entries(versions.tabs).some(
      ([tabId, version]) =>
        dashboard.tabs.find((tab) => tab.tabId === tabId)?.version !== version,
    );
  const write = (
    versions: FactoryDashboardVersions,
    apply: () => readonly FactoryDashboardTab[],
  ): HostFactoryDashboardWriteResponse => {
    if (isStale(versions))
      return { outcome: "stale", refusal: null, dashboard };
    try {
      dashboard = {
        ...dashboard,
        layoutVersion: dashboard.layoutVersion + 1,
        tabs: [...apply()],
      };
      return { outcome: "applied", refusal: null, dashboard };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { outcome: "refused", refusal: error.refusal, dashboard };
    }
  };
  const edit = (request: HostFactoryDashboardEditRequest) =>
    write(request.versions, () =>
      request.edits.reduce<readonly FactoryDashboardTab[]>(
        applyEdit,
        dashboard.tabs,
      ),
    );
  const reset = (request: HostFactoryDashboardResetRequestV20) =>
    write(request.versions, () => {
      const { tabId } = request;
      if (tabId === null)
        return BUILT_IN_TABS.map((tab) => ({
          ...tab,
          version:
            (dashboard.tabs.find((entry) => entry.tabId === tab.tabId)
              ?.version ?? 0) + 1,
        }));
      if (!isFactoryBuiltInTabId(tabId))
        throw new Refused("not_built_in", tabId);
      return dashboard.tabs.map((tab) =>
        tab.tabId === tabId
          ? { ...builtInTab(tabId), version: tab.version + 1 }
          : tab,
      );
    });
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "host.factory.dashboard.get": () => dashboard,
    "host.factory.dashboard.edit": edit,
    "host.factory.dashboard.reset": reset,
    "host.factory.metrics": metricsAnswer,
    "host.work.agents": agentsAnswer,
    "host.work.items.list": workItemsAnswer,
    "host.work.items.read": (request) => workItemAnswer(request.itemId),
    "host.usage.summary": usageAnswer,
    "host.usage.sandboxSummary": sandboxesAnswer,
    "epic.getChatTitle": ({ chatId }) => {
      const agent = DASHBOARD_AGENTS.find((row) => row.agentId === chatId);
      return {
        chat: agent === undefined ? null : { title: agent.title },
      };
    },
    ...input.overrides,
  };
  let requests = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === DASHBOARD_HOST_ID ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `dashboard-${String(++requests)}`,
      handlers,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    handlers,
    dashboard: () => dashboard,
    change: (next) => {
      dashboard = next(dashboard);
    },
  };
}

/**
 * Says the computer is one from before tabs: it keeps Work's charts and can
 * reset them, and has no figures by agent.
 */
export function negotiateReleasedHost(): void {
  const first = { major: 1, minor: 0 };
  recordNegotiatedHostManifest(DASHBOARD_HOST_ID, {
    "host.factory.dashboard.get": first,
    "host.factory.dashboard.reset": first,
    "host.factory.metrics": first,
    "host.work.items.list": first,
    "host.work.items.read": first,
    "host.usage.summary": first,
    "host.usage.sandboxSummary": first,
    "epic.getChatTitle": first,
  });
}

/** Says the computer has `methods`, each at the newest version. */
export function negotiateDashboardHost(
  methods: readonly (keyof HostRpcRegistry & string)[],
): void {
  recordNegotiatedHostManifest(DASHBOARD_HOST_ID, newestOf(methods));
}

function newestOf(
  methods: readonly (keyof HostRpcRegistry & string)[],
): ConnectionManifest {
  const newest = buildManifestFromRegistry(hostRpcRegistry);
  return Object.fromEntries(methods.map((method) => [method, newest[method]]));
}

/**
 * What a computer from before `host.work.items.list@2` and `read@1.1` answers:
 * no counts, no reports, and no agent behind a change.
 */
export const OLDER_WORK_ANSWERS: MockHandlerMap<HostRpcRegistry> = {
  "host.work.items.list": (request) => ({
    ...workItemsAnswer(request),
    counts: null,
  }),
  "host.work.items.read": ({ itemId }) => {
    const answer = workItemAnswer(itemId);
    return {
      ...answer,
      history: answer.history.map((entry) => ({
        ...entry,
        actorAgentId: null,
      })),
      reports: null,
    };
  },
};

/** Says the computer is the one {@link OLDER_WORK_ANSWERS} answers for. */
export function negotiateOlderDashboardHost(): void {
  recordNegotiatedHostManifest(DASHBOARD_HOST_ID, {
    ...newestOf(
      DASHBOARD_METHODS.filter(
        (method) =>
          method !== "host.work.agents" &&
          method !== "host.factory.dashboard.edit",
      ),
    ),
    "host.work.items.list": { major: 1, minor: 0 },
    "host.work.items.read": { major: 1, minor: 0 },
  });
}

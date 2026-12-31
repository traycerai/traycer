/**
 * `dashboard-host-fixture`'s computer with what agents do to a dashboard: a
 * request waits, is refused or answered with a preview; a preview changes
 * nothing until it is kept and is stale once something under it changed; an
 * unasked set leaves a notice whose Undo puts the whole of it back. No agent
 * runs here, so a test calls what one does.
 */
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  FactoryDashboardNotice,
  FactoryDashboardPersonEdit,
  FactoryDashboardPreview,
  FactoryDashboardRequest,
  FactoryDashboardTab,
  FactoryDashboardV2,
  FactoryDashboardWriteOutcome,
} from "@traycer/protocol/host/factory-dashboard";
import {
  applyEdit,
  createDashboardHost,
  type DashboardHostFixture,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import type { HostRpcRegistry } from "@/lib/host";

/** Tabs as they have to be still; `null` for one that has to be absent. */
type TabsAsLeft = ReadonlyMap<string, FactoryDashboardTab | null>;

interface ChangeSet {
  readonly before: readonly FactoryDashboardTab[];
  readonly after: TabsAsLeft;
}

export interface DashboardChangesHost extends DashboardHostFixture {
  /** Every request and undo received, in order: "create", "undo". */
  readonly writes: () => readonly string[];
  /** A request as it stands, an ended one too. */
  readonly request: (requestId: string) => FactoryDashboardRequest;
  /** The message that carries the request reached its agent. */
  readonly send: (requestId: string) => void;
  readonly preview: (
    requestId: string,
    edits: readonly FactoryDashboardPersonEdit[],
  ) => void;
  /**
   * An agent holds a change a person asked for in its chat, as a preview under
   * a request of its own, whose id it returns.
   */
  readonly previewAskedInChat: (
    call: { readonly agentId: string; readonly operationId: string },
    edits: readonly FactoryDashboardPersonEdit[],
  ) => string;
  readonly refuse: (requestId: string, reason: string) => void;
  /** An agent answers a request by bringing back a tab: saved, no preview. */
  readonly bringBack: (requestId: string) => void;
  /** An agent changes the dashboard and nobody asked it to. */
  readonly agentEdits: (
    agentId: string,
    edits: readonly FactoryDashboardPersonEdit[],
    items: FactoryDashboardNotice["items"],
  ) => void;
  /** A person copied another task's layout to this one, from there. */
  readonly layoutCopied: (
    edits: readonly FactoryDashboardPersonEdit[],
    items: FactoryDashboardNotice["items"],
  ) => void;
  /** Another person changes the dashboard, from their own app. */
  readonly personEdits: (edits: readonly FactoryDashboardPersonEdit[]) => void;
  /** Another person answers a preview, from their own app. */
  readonly answer: (action: "keep" | "discard", requestId: string) => void;
  /** Requests and undos wait from now on, until the answer is called. */
  readonly holdWrites: () => () => void;
}

export function createDashboardChangesHost(input: {
  readonly tabs: readonly FactoryDashboardTab[];
  readonly overrides: MockHandlerMap<HostRpcRegistry>;
}): DashboardChangesHost {
  const requests = new Map<string, FactoryDashboardRequest>();
  const bases = new Map<string, TabsAsLeft>();
  /** The operation of the call that made each preview, by its request. */
  const madeBy = new Map<string, string>();
  const sets = new Map<string, ChangeSet>();
  const writes: string[] = [];
  let held: Promise<void> | null = null;

  const received = async (write: string): Promise<void> => {
    writes.push(write);
    if (held !== null) await held;
  };
  const read = (): FactoryDashboardV2 => {
    const dashboard = host.dashboard();
    return {
      ...dashboard,
      previews: dashboard.previews.map((preview) => ({
        ...preview,
        stale: !isAsLeft(dashboard.tabs, bases.get(preview.requestId)),
      })),
      previewCalls: dashboard.previews.map(({ requestId }) => ({
        requestId,
        operationId: madeBy.get(requestId) ?? `answer-${requestId}`,
      })),
      notices: dashboard.notices.map((notice) => ({
        ...notice,
        undoable: isAsLeft(dashboard.tabs, sets.get(notice.changeSetId)?.after),
      })),
      requests: [...requests.values()].filter(({ state }) =>
        ["draft", "sent", "failed"].includes(state),
      ),
    };
  };
  const wrote = (outcome: FactoryDashboardWriteOutcome) => ({
    outcome,
    refusal: null,
    dashboard: read(),
  });
  const request = (requestId: string): FactoryDashboardRequest => {
    const found = requests.get(requestId);
    if (found === undefined) throw new Error(`no request ${requestId}`);
    return found;
  };
  const move = (
    requestId: string,
    state: FactoryDashboardRequest["state"],
    reason: string | null,
  ): FactoryDashboardRequest => {
    const moved = {
      ...request(requestId),
      state,
      reason,
      updatedAt: Date.now(),
    };
    requests.set(requestId, moved);
    return moved;
  };
  const create = (
    about: FactoryDashboardRequest["about"],
    note: string,
    agentId: string | null,
  ): FactoryDashboardRequest => {
    const at = Date.now();
    const created: FactoryDashboardRequest = {
      requestId: `request-${String(requests.size + 1)}`,
      about,
      agentId,
      note,
      state: "draft",
      reason: null,
      createdAt: at,
      updatedAt: at,
    };
    requests.set(created.requestId, created);
    return created;
  };
  const saveTabs = (tabs: readonly FactoryDashboardTab[]): void =>
    host.change((dashboard) => ({
      ...dashboard,
      layoutVersion: dashboard.layoutVersion + 1,
      tabs: [...tabs],
    }));
  const changeUnasked = (
    actor: FactoryDashboardNotice["actor"],
    edits: readonly FactoryDashboardPersonEdit[],
    items: FactoryDashboardNotice["items"],
  ): void => {
    const before = host.dashboard().tabs;
    const next = edits.reduce(applyEdit, before);
    const changeSetId = `set-${String(sets.size + 1)}`;
    sets.set(changeSetId, {
      before,
      after: asLeft(next, tabsTouched(before, next)),
    });
    saveTabs(next);
    host.change((dashboard) => ({
      ...dashboard,
      notices: [
        { changeSetId, at: Date.now(), actor, items, undoable: true },
        ...dashboard.notices,
      ],
    }));
  };
  const answer = (
    action: "keep" | "discard",
    requestId: string,
  ): FactoryDashboardWriteOutcome => {
    const ends = action === "keep" ? "kept" : "discarded";
    const { previews, tabs } = read();
    const preview = previews.find((entry) => entry.requestId === requestId);
    if (preview === undefined)
      return request(requestId).state === ends ? "replayed" : "stale";
    if (action === "keep") {
      if (preview.stale) return "stale";
      saveTabs(preview.edits.filter(isPersonEdit).reduce(applyEdit, tabs));
    }
    host.change((dashboard) => ({
      ...dashboard,
      previews: dashboard.previews.filter(
        (entry) => entry.requestId !== requestId,
      ),
    }));
    move(requestId, ends, null);
    return "applied";
  };

  const host = createDashboardHost({
    tabs: input.tabs,
    overrides: {
      "host.factory.dashboard.get": () => read(),
      "host.factory.dashboard.undo": async ({ changeSetId }) => {
        await received("undo");
        const set = sets.get(changeSetId);
        const { tabs } = host.dashboard();
        if (set === undefined || !isAsLeft(tabs, set.after))
          return wrote("stale");
        saveTabs(putBack(tabs, set));
        host.change((dashboard) => ({
          ...dashboard,
          notices: dashboard.notices.filter(
            (notice) => notice.changeSetId !== changeSetId,
          ),
        }));
        return wrote("applied");
      },
      "host.factory.dashboard.request": async (sent) => {
        await received(sent.action);
        switch (sent.action) {
          case "create": {
            const request = create(sent.about, sent.note, sent.agentId);
            return { ...wrote("applied"), request };
          }
          case "cancel": {
            const cancelled = move(sent.requestId, "cancelled", null);
            return { ...wrote("applied"), request: cancelled };
          }
          case "keep":
          case "discard": {
            const outcome = answer(sent.action, sent.requestId);
            return { ...wrote(outcome), request: request(sent.requestId) };
          }
        }
      },
      ...input.overrides,
    },
  });

  const preview: DashboardChangesHost["preview"] = (requestId, edits) => {
    const { agentId } = move(requestId, "preview", null);
    if (agentId === null) throw new Error("no agent made this preview");
    const { tabs } = host.dashboard();
    const next = edits.reduce(applyEdit, tabs);
    const touched = tabsTouched(tabs, next);
    bases.set(requestId, asLeft(tabs, touched));
    const made: FactoryDashboardPreview = {
      requestId,
      agentId,
      at: Date.now(),
      edits: [...edits],
      tabs: next.filter((tab) => touched.has(tab.tabId)),
      removedTabIds: [...touched].filter(
        (tabId) => !next.some((tab) => tab.tabId === tabId),
      ),
      stale: false,
    };
    host.change((dashboard) => ({
      ...dashboard,
      previews: [...dashboard.previews, made],
    }));
  };

  return {
    ...host,
    dashboard: read,
    writes: () => [...writes],
    request,
    send: (requestId) => void move(requestId, "sent", null),
    refuse: (requestId, reason) => void move(requestId, "failed", reason),
    bringBack: (requestId) => void move(requestId, "kept", null),
    preview,
    previewAskedInChat: ({ agentId, operationId }, edits) => {
      const { requestId } = create(
        { kind: "newTab", copyOf: null },
        "Asked in chat",
        agentId,
      );
      madeBy.set(requestId, operationId);
      preview(requestId, edits);
      return requestId;
    },
    agentEdits: (agentId, edits, items) =>
      changeUnasked({ kind: "bot", agentId }, edits, items),
    layoutCopied: (edits, items) =>
      changeUnasked({ kind: "person", agentId: null }, edits, items),
    personEdits: (edits) =>
      saveTabs(edits.reduce(applyEdit, host.dashboard().tabs)),
    answer: (action, requestId) => void answer(action, requestId),
    holdWrites: () => {
      let release: () => void = () => undefined;
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = null;
        release();
      };
    },
  };
}

function isPersonEdit(
  edit: FactoryDashboardPreview["edits"][number],
): edit is FactoryDashboardPersonEdit {
  return edit.op !== "bringBackTab";
}

/** The ids of the tabs a set changed, added or took away. */
function tabsTouched(
  before: readonly FactoryDashboardTab[],
  after: readonly FactoryDashboardTab[],
): ReadonlySet<string> {
  return new Set(
    [
      ...before.filter((tab) => !after.includes(tab)),
      ...after.filter((tab) => !before.includes(tab)),
    ].map((tab) => tab.tabId),
  );
}

function asLeft(
  tabs: readonly FactoryDashboardTab[],
  tabIds: ReadonlySet<string>,
): TabsAsLeft {
  return new Map(
    [...tabIds].map((tabId) => [
      tabId,
      tabs.find((tab) => tab.tabId === tabId) ?? null,
    ]),
  );
}

function isAsLeft(
  tabs: readonly FactoryDashboardTab[],
  left: TabsAsLeft | undefined,
): boolean {
  return (
    left !== undefined &&
    [...left].every(
      ([tabId, tab]) =>
        (tabs.find((entry) => entry.tabId === tabId) ?? null) === tab,
    )
  );
}

/** What the set touched as it was, in its old place; the rest as it is now. */
function putBack(
  tabs: readonly FactoryDashboardTab[],
  set: ChangeSet,
): readonly FactoryDashboardTab[] {
  const old = set.before.flatMap((tab) => {
    if (set.after.has(tab.tabId)) return [{ ...tab, version: tab.version + 2 }];
    return tabs.filter((entry) => entry.tabId === tab.tabId);
  });
  const since = tabs.filter(
    (tab) =>
      !set.after.has(tab.tabId) &&
      !old.some((entry) => entry.tabId === tab.tabId),
  );
  return [...old, ...since];
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { render } from "@testing-library/react";
import type {
  OpenViewConfirmation,
  OpenViewCut,
  OpenViewPage,
  OpenViewRead,
  OpenViewRequest,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import { openViewRequestSchema } from "@traycer/protocol/host/open-view";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  abandonTaskOpen,
  commitOpeningPane,
  selectPane,
  selectRoute,
  withTaskInput,
} from "@/lib/perf/task-open";
import { TaskAdmission } from "@/lib/registries/task-presentation";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { ChatOpeningPreview } from "../../renderers/chat-opening-preview";
import type { PanePreparation } from "../selected-pane";
import {
  openPaneAttempt,
  type PaneInputs,
  type PaneSnapshot,
} from "../pane-attempt";

const binding = { attemptId: "attempt-a", viewId: "view-a" };
const subscriberId = "subscriber-a";
const readId = "read-a";

function request(
  preview: OpenViewRequest["preview"] | undefined,
): OpenViewRequest {
  return {
    epicId: "epic-a",
    environmentId: null,
    hostId: "host-a",
    home: { kind: "local", hostId: "host-a", generation: 4 },
    windowId: "window-a",
    paneId: "pane-a",
    generation: 1,
    resource: {
      kind: "file",
      workspaceId: "workspace-a",
      path: "src/main.ts",
      revision: "revision-a",
      target: null,
    },
    preview: preview ?? null,
  };
}

function cut(window: number, anchor: string): OpenViewCut {
  return {
    revision: "revision-a",
    anchor,
    anchorOrdinal: 2,
    window,
    empty: false,
  };
}

function page(window: number, anchor: string): OpenViewPage {
  return {
    cut: cut(window, anchor),
    content: { kind: "file", text: "preview text", truncated: false },
    before: "cursor-before",
    after: "cursor-after",
  };
}

function confirmation(options: {
  readonly window?: number;
  readonly anchor?: string;
  readonly id?: string;
  readonly read?: string | null;
}): OpenViewConfirmation {
  return {
    kind: "openViewConfirmed",
    hasBinaryPayload: false,
    binding,
    subscriberId,
    cut: cut(options.window ?? 0, options.anchor ?? "anchor-a"),
    confirmationId: options.id ?? "confirmation-a",
    readId: options.read ?? null,
  };
}

function harness(options: {
  readonly destination?: Pick<PaneInputs, "node" | "request">;
  readonly preview?: OpenViewRequest["preview"];
  readonly read?: string | null;
  readonly generation?: number;
  readonly client?: FakeStreamClient;
  readonly task?: TaskAdmission;
}) {
  const client = options.client ?? new FakeStreamClient(true);
  const snapshots: PaneSnapshot[] = [];
  let preparation: PanePreparation | null = null;
  const paneRequest = options.destination?.request ?? request(options.preview);
  const leave = openPaneAttempt(
    {
      request: { ...paneRequest, generation: options.generation ?? 1 },
      client,
      node: options.destination?.node ?? {
        type: "blank",
        id: "blank-a",
        instanceId: "tile-a",
        name: "New tab",
        hostId: "host-a",
      },
      epicId: "epic-a",
      tileId: "pane-a",
      viewTabId: "tab-a",
      isActive: true,
      task: options.task,
    },
    (props) => {
      preparation = props;
    },
    (snapshot) => snapshots.push(snapshot),
  );
  const session = client.sessions[client.sessions.length - 1];
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };

  function emit(frame: OpenViewServerFrame): void {
    session.emit(frame, null);
  }

  function reserve(): void {
    emit({
      kind: "reserved",
      hasBinaryPayload: false,
      binding,
      subscriberId,
      readId: options.read ?? null,
      preview: paneRequest.preview,
    });
  }

  function grant(): void {
    emit({
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: { kind: "local", hostId: "host-a", generation: 4 },
      environmentId: null,
    });
  }

  function offer(window: number, anchor: string, offerId: string): void {
    emit({
      kind: "offer",
      hasBinaryPayload: false,
      binding,
      offerId,
      page: page(window, anchor),
    });
  }

  function latest(): PaneSnapshot {
    const snapshot = snapshots.at(-1);
    if (!snapshot) throw new Error("pane attempt did not publish a snapshot");
    return snapshot;
  }

  function surface() {
    const snapshot = latest();
    if (snapshot.status !== "granted" || !snapshot.surface) {
      throw new Error("pane attempt has no granted surface");
    }
    return snapshot.surface;
  }

  function applyAndConfirm(frame: OpenViewConfirmation): void {
    const props = preparation;
    if (!props) throw new Error("ordinary subscriber was not prepared");
    props.apply(subscriberId, frame.cut, { text: "authoritative text" });
    props.opening.confirm(frame);
  }

  return {
    client,
    session,
    snapshots,
    reserve,
    grant,
    offer,
    emit,
    leave,
    latest,
    surface,
    preparation: () => preparation,
    applyAndConfirm,
  };
}

function admitTask(client: FakeStreamClient): {
  readonly task: TaskAdmission;
  readonly session: FakeStreamClient["sessions"][number];
} {
  const task = new TaskAdmission({
    epicId: "epic-a",
    hostId: "host-a",
    userId: null,
    transport: null,
    retained: client,
    changed: () => undefined,
  });
  const session = client.sessions[client.sessions.length - 1];
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  session.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding: { attemptId: "task-attempt", viewId: "task-view" },
      subscriberId: "task-subscriber",
      readId: null,
      preview: null,
    },
    null,
  );
  session.emit(
    {
      kind: "granted",
      hasBinaryPayload: false,
      binding: { attemptId: "task-attempt", viewId: "task-view" },
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: { kind: "local", hostId: "host-a", generation: 4 },
      environmentId: null,
    },
    null,
  );
  return { task, session };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("openPaneAttempt", () => {
  it.each(["ordinary material first", "confirmation first"] as const)(
    "holds the authoritative surface and dispatch until paint and ready (%s)",
    (order) => {
      const rig = harness({ preview: 1 });
      rig.reserve();
      expect(rig.preparation()).not.toBeNull();
      rig.grant();
      expect(rig.latest()).toMatchObject({
        status: "granted",
        surface: { phase: "waiting", authoritative: null },
      });
      rig.offer(0, "anchor-a", "offer-0");
      expect(rig.surface().preview?.content).toMatchObject({
        text: "preview text",
      });

      const beforePreviewPaint = rig.surface();
      if (order === "ordinary material first") {
        beforePreviewPaint.apply(subscriberId, cut(0, "anchor-a"), {
          text: "authoritative text",
        });
      }
      beforePreviewPaint.opening.confirm(confirmation({}));
      expect(rig.surface().authoritative).toBeNull();
      expect(rig.surface().dispatch.begin()).toBeNull();
      expect(rig.session.framesOfKind("receipt")).toHaveLength(0);

      rig.surface().onPaint();
      expect(rig.session.framesOfKind("receipt")).toContainEqual(
        expect.objectContaining({ offerId: "offer-0", installed: true }),
      );

      if (order === "ordinary material first") {
        rig.applyAndConfirm(confirmation({}));
      } else {
        const props = rig.preparation();
        if (!props) throw new Error("ordinary subscriber was not prepared");
        props.opening.confirm(confirmation({}));
        expect(rig.surface().authoritative).toBeNull();
        props.apply(subscriberId, cut(0, "anchor-a"), {
          text: "authoritative text",
        });
      }
      expect(rig.latest()).toMatchObject({
        status: "granted",
        surface: {
          phase: "confirmed",
          authoritative: { text: "authoritative text" },
        },
      });
      const gesture = rig.surface().dispatch.begin();
      expect(gesture).toBeNull();

      rig.surface().onPaint();
      expect(rig.session.framesOfKind("painted")).toHaveLength(1);
      expect(rig.surface().dispatch.begin()).toBeNull();
      rig.emit({
        kind: "ready",
        hasBinaryPayload: false,
        binding,
        confirmationId: "confirmation-a",
        canWrite: true,
      });
      expect(rig.surface().phase).toBe("live");
      const liveGesture = rig.surface().dispatch.begin();
      expect(liveGesture).not.toBeNull();
      expect(rig.surface().dispatch.allows(liveGesture)).toBe(true);
      rig.leave();
    },
  );

  it("accepts an attached ordinary subscriber before preview and refuses to confirm until its receipt", () => {
    const rig = harness({ preview: 1 });
    rig.reserve();
    rig.grant();
    const props = rig.preparation();
    if (!props) throw new Error("ordinary subscriber was not prepared");
    rig.offer(0, "anchor-a", "offer-0");
    props.opening.confirm(confirmation({}));
    props.apply(subscriberId, cut(0, "anchor-a"), {
      text: "authoritative text",
    });
    expect(rig.surface().authoritative).toBeNull();
    expect(rig.session.framesOfKind("painted")).toHaveLength(0);
    rig.surface().onPaint();
    props.opening.confirm(confirmation({}));
    expect(rig.surface().phase).toBe("confirmed");
    rig.leave();
  });

  it("stages only the exact pending read before accepting its confirmation", () => {
    const rig = harness({ read: readId });
    rig.reserve();
    rig.grant();
    const read: OpenViewRead = {
      readId,
      cut: cut(0, "anchor-a"),
      manifestId: null,
    };
    rig.emit({
      kind: "read",
      hasBinaryPayload: false,
      binding,
      read,
      material: { kind: "file", text: "verified file contents" },
    });
    const pending = rig.surface().pendingRead;
    expect(pending?.read.readId).toBe(readId);
    const props = rig.preparation();
    if (!props || !pending) throw new Error("pending read was not installed");

    props.stage(
      { ...pending.read, readId: "another-read" },
      { text: "wrong read ID" },
    );
    expect(rig.session.framesOfKind("installed")).toHaveLength(0);
    props.stage({ ...pending.read }, { text: "wrong read identity" });
    expect(rig.session.framesOfKind("installed")).toHaveLength(0);
    expect(rig.surface().authoritative).toBeNull();
    props.stage(pending.read, { text: "verified file contents" });
    expect(rig.session.framesOfKind("installed")).toHaveLength(1);

    rig.emit({
      kind: "confirmed",
      hasBinaryPayload: false,
      binding,
      confirmation: confirmation({ read: "wrong-read" }),
    });
    expect(rig.surface().authoritative).toBeNull();
    rig.emit({
      kind: "confirmed",
      hasBinaryPayload: false,
      binding,
      confirmation: confirmation({ read: readId }),
    });
    expect(rig.surface().authoritative).toEqual({
      text: "verified file contents",
    });
    rig.leave();
  });

  it("withholds a confirmation whose anchor is stale for the current page", () => {
    const rig = harness({ preview: 1 });
    rig.reserve();
    rig.grant();
    rig.offer(0, "anchor-a", "offer-0");
    rig.surface().onPaint();
    const props = rig.preparation();
    if (!props) throw new Error("ordinary subscriber was not prepared");
    props.apply(subscriberId, cut(0, "anchor-a"), {
      text: "authoritative text",
    });
    props.opening.confirm(confirmation({ anchor: "stale-anchor" }));
    expect(rig.surface().authoritative).toBeNull();
    expect(rig.session.framesOfKind("painted")).toHaveLength(0);
    rig.leave();
  });

  it("acknowledges the confirmed unavailable view once and preserves read-only refresh", () => {
    const rig = harness({});
    rig.reserve();
    rig.grant();
    rig.surface().onUnavailable?.();
    expect(rig.session.framesOfKind("painted")).toHaveLength(0);
    const exact = confirmation({});
    rig.applyAndConfirm(exact);
    rig.surface().onUnavailable?.();
    expect(rig.session.framesOfKind("painted")).toHaveLength(1);
    rig.emit({
      kind: "ready",
      hasBinaryPayload: false,
      binding,
      confirmationId: exact.confirmationId,
      canWrite: false,
    });
    expect(rig.surface().phase).toBe("live");
    expect(rig.surface().dispatch.begin()).toBeNull();
    rig.surface().onPaint();
    expect(rig.session.framesOfKind("painted")).toHaveLength(1);
    expect(rig.session.closed).toBe(false);
    rig.leave();
  });

  it("can enter the confirmed path without a preview and still waits for paint and ready", () => {
    const rig = harness({});
    rig.reserve();
    rig.grant();
    rig.applyAndConfirm(confirmation({}));
    expect(rig.surface().phase).toBe("confirmed");
    expect(rig.surface().dispatch.begin()).toBeNull();
    rig.surface().onPaint();
    expect(rig.session.framesOfKind("painted")).toHaveLength(1);
    expect(rig.surface().dispatch.begin()).toBeNull();
    rig.emit({
      kind: "ready",
      hasBinaryPayload: false,
      binding,
      confirmationId: "confirmation-a",
      canWrite: true,
    });
    expect(rig.surface().phase).toBe("live");
    rig.leave();
  });

  it("rejects a page confirmation from an earlier window", () => {
    const rig = harness({ preview: 1 });
    rig.reserve();
    rig.grant();
    rig.offer(0, "anchor-a", "offer-0");
    rig.surface().onPaint();
    rig.surface().page("cursor-after");
    rig.emit({ kind: "absent", hasBinaryPayload: false, binding, window: 1 });
    const props = rig.preparation();
    if (!props) throw new Error("ordinary subscriber was not prepared");
    props.apply(subscriberId, cut(1, "anchor-a"), { text: "page one" });
    props.opening.confirm(confirmation({ window: 0 }));
    expect(rig.surface().authoritative).toBeNull();
    props.opening.confirm(confirmation({ window: 1 }));
    expect(rig.surface().authoritative).toEqual({ text: "page one" });
    rig.leave();
  });

  it("keeps the current page confirmation while its absent receipt is delayed", () => {
    const rig = harness({ preview: 1 });
    rig.reserve();
    rig.grant();
    rig.offer(0, "anchor-a", "offer-0");
    rig.surface().onPaint();
    rig.surface().page("cursor-after");
    const props = rig.preparation();
    if (!props) throw new Error("ordinary subscriber was not prepared");
    props.apply(subscriberId, cut(1, "anchor-a"), { text: "page one" });
    props.opening.confirm(confirmation({ window: 1 }));
    expect(rig.surface().authoritative).toEqual({ text: "page one" });

    rig.emit({ kind: "absent", hasBinaryPayload: false, binding, window: 1 });
    expect(rig.surface().authoritative).toEqual({ text: "page one" });
    rig.leave();
  });

  it("keeps a live-first result when a late preview offer arrives", () => {
    const rig = harness({});
    rig.reserve();
    rig.grant();
    rig.applyAndConfirm(confirmation({ id: "live-first" }));
    rig.surface().onPaint();
    rig.emit({
      kind: "ready",
      hasBinaryPayload: false,
      binding,
      confirmationId: "live-first",
      canWrite: false,
    });
    expect(rig.surface()).toMatchObject({
      phase: "live",
      authoritative: { text: "authoritative text" },
    });

    rig.offer(0, "anchor-a", "late-offer");
    expect(rig.surface()).toMatchObject({
      phase: "live",
      authoritative: { text: "authoritative text" },
    });
    expect(rig.surface().preview).toBeNull();
    rig.leave();
  });

  it.each(["anchor", "page"] as const)(
    "clears a confirmed but unpainted result on %s while its control stays open",
    (navigation) => {
      const rig = harness({ preview: 1 });
      rig.reserve();
      rig.grant();
      rig.offer(0, "anchor-a", "offer-0");
      rig.surface().onPaint();
      const props = rig.preparation();
      if (!props) throw new Error("ordinary subscriber was not prepared");
      props.apply(subscriberId, cut(0, "anchor-a"), {
        text: "unpainted confirmed text",
      });
      props.opening.confirm(confirmation({}));
      expect(rig.surface().authoritative).toEqual({
        text: "unpainted confirmed text",
      });
      expect(rig.surface().phase).toBe("confirmed");

      if (navigation === "anchor") rig.surface().anchor("anchor-b");
      else rig.surface().page("cursor-after");
      rig.emit({ kind: "absent", hasBinaryPayload: false, binding, window: 1 });
      expect(rig.surface().authoritative).toBeNull();
      expect(rig.session.closed).toBe(false);
      rig.leave();
    },
  );

  it("moves the anchor and page window forward, ignoring stale offers and confirmations", () => {
    const rig = harness({ preview: 1 });
    rig.reserve();
    rig.grant();
    rig.offer(0, "anchor-a", "offer-0");
    rig.surface().anchor("anchor-b");
    rig.surface().onPaint();
    expect(rig.session.framesOfKind("anchor")).toContainEqual(
      expect.objectContaining({ anchor: "anchor-b", window: 1 }),
    );
    rig.offer(0, "anchor-a", "stale-offer");
    expect(rig.surface().preview?.cut).toMatchObject({
      window: 0,
      anchor: "anchor-a",
    });
    rig.emit({ kind: "absent", hasBinaryPayload: false, binding, window: 1 });
    rig.offer(1, "anchor-b", "offer-1");
    rig.surface().onPaint();
    rig.surface().page("cursor-after");
    expect(rig.session.framesOfKind("page")).toContainEqual(
      expect.objectContaining({ cursor: "cursor-after", window: 2 }),
    );
    const props = rig.preparation();
    if (!props) throw new Error("ordinary subscriber was not prepared");
    props.apply(subscriberId, cut(2, "anchor-b"), { text: "stale page" });
    props.opening.confirm(confirmation({ window: 1, anchor: "anchor-b" }));
    expect(rig.surface().authoritative).toBeNull();
    rig.leave();
  });

  it("keeps A→B→A retries independent and a revoked pane from closing its sibling", () => {
    const firstA = harness({ generation: 1 });
    firstA.reserve();
    firstA.grant();
    const oldPreparation = firstA.preparation();
    firstA.session.emitFatalWithCode("OPEN_VIEW_unavailable", "unavailable");
    expect(firstA.latest()).toMatchObject({
      status: "unavailable",
      surface: null,
    });

    const b = harness({ generation: 2 });
    b.reserve();
    b.grant();
    const aAgain = harness({ generation: 3 });
    aAgain.reserve();
    aAgain.grant();
    const sibling = harness({ generation: 4 });
    sibling.reserve();
    sibling.grant();
    const siblingSignal = sibling.surface().signal;

    expect(firstA.client.subscribesAtVersion[0]?.params).toMatchObject({
      generation: 1,
    });
    expect(b.client.subscribesAtVersion[0]?.params).toMatchObject({
      generation: 2,
    });
    expect(aAgain.client.subscribesAtVersion[0]?.params).toMatchObject({
      generation: 3,
    });
    oldPreparation?.apply(subscriberId, cut(0, "anchor-a"), {
      text: "stale A response",
    });
    expect(firstA.latest().status).toBe("unavailable");
    expect(b.latest().status).toBe("granted");
    expect(aAgain.latest().status).toBe("granted");

    sibling.session.emitFatalWithCode("OPEN_VIEW_withdrawn", "withdrawn");
    expect(sibling.latest()).toMatchObject({
      status: "withdrawn",
      surface: null,
    });
    expect(siblingSignal.aborted).toBe(true);
    expect(siblingSignal.reason).toBe("withdrawn");
    expect(b.latest().status).toBe("granted");
    expect(aAgain.latest().status).toBe("granted");
    b.leave();
    aAgain.leave();
  });

  it("closes each control before the next of 21 rapid selections and leaves no renewal timers", () => {
    const client = new FakeStreamClient(true);
    const { task, session: taskSession } = admitTask(client);
    const taskTimers = vi.getTimerCount();
    const sessions: FakeStreamClient["sessions"] = [];
    for (let generation = 1; generation <= 21; generation += 1) {
      const rig = harness({ client, generation, task });
      rig.reserve();
      rig.grant();
      const session = rig.session;
      sessions.push(session);
      expect(task.signal.aborted).toBe(false);
      expect(task.opening.permits()).toBe(true);
      expect(
        client.sessions.filter((candidate) => !candidate.closed),
      ).toHaveLength(2);

      rig.leave();
      expect(session.closed).toBe(true);
      expect(client.sessions.filter((candidate) => !candidate.closed)).toEqual([
        taskSession,
      ]);
      expect(vi.getTimerCount()).toBe(taskTimers);
      expect(session.framesOfKind("renew")).toHaveLength(0);
    }

    expect(sessions).toHaveLength(21);
    expect(sessions.every((session) => session.closed)).toBe(true);
    const taskSubscription = client.subscribesAtVersion[0];
    expect(client.subscribesAtVersion).toHaveLength(22);
    expect(taskSubscription.method).toBe("epic.openView");
    expect(
      openViewRequestSchema.parse(taskSubscription.params).resource.kind,
    ).toBe("task");
    const paneSubscriptions = client.subscribesAtVersion.slice(1);
    expect(paneSubscriptions).toHaveLength(21);
    const paneRequests = paneSubscriptions.map(({ params }) =>
      openViewRequestSchema.parse(params),
    );
    expect(paneRequests.map(({ generation }) => generation)).toEqual(
      Array.from({ length: 21 }, (_, index): number => index + 1),
    );
    expect(
      paneRequests.every(
        ({ epicId, resource }) =>
          epicId === "epic-a" && resource.kind === "file",
      ),
    ).toBe(true);
    task.close("left");
    expect(taskSession.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

function recordOpening() {
  const key = "traycer:perf:telemetry";
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, "1");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const element = document.createElement("div");
  document.body.append(element);
  const prefix = "[traycer-perf] ";
  const stages = () =>
    warn.mock.calls.flatMap(([line]) => {
      if (typeof line !== "string" || !line.startsWith(prefix)) return [];
      const event = JSON.parse(line.slice(prefix.length)) as {
        name: string;
        fields: { stage: string };
      };
      return event.name === "task.open" ? [event.fields.stage] : [];
    });

  function close() {
    abandonTaskOpen();
    element.remove();
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
    warn.mockRestore();
  }
  return { element, stages, close };
}

it.each([
  {
    selection: "matching",
    expected: ["content-ready", "dom-ready", "useful-paint"],
  },
  {
    selection: "superseded",
    expected: ["superseded", "intent", "shell", "content-ready"],
  },
])(
  "acknowledges a $selection chat preview and measures only the current jump",
  ({ selection, expected }) => {
    const node = {
      type: "chat" as const,
      id: "chat-a",
      instanceId: "pane-a",
      hostId: "host-a",
      name: "Chat",
    };
    const { hostId, id: chatId, instanceId: instance } = node;
    const tab = { epicId: "epic-a", tabId: "tab-a" };
    const jump = (messageId: string) =>
      withTaskInput(
        "notification",
        { hostId, id: chatId },
        { kind: "message", id: messageId },
        () => {
          selectPane({ ...tab, instance }, performance.now(), "selection");
          useChatTranscriptJumpStore
            .getState()
            .requestJump(hostId, chatId, { kind: "message", messageId });
        },
      );
    const { element, stages, close } = recordOpening();
    element.dataset.openBound = "";
    element.dataset.active = "true";
    const dispose = commitOpeningPane({ ...tab, hostId, node, element });
    jump("first");
    const rig = harness({
      destination: {
        node,
        request: {
          ...request(1),
          resource: {
            kind: "chat",
            chatId,
            ownerUserId: "owner",
            publicId: null,
            target: { kind: "message", messageId: "first" },
          },
        },
      },
    });
    let unmount: (() => void) | undefined;
    try {
      rig.reserve();
      rig.grant();
      const row = { orderKey: "1", rowId: "first" };
      const first: OpenViewPage = {
        cut: {
          ...cut(
            0,
            JSON.stringify({ kind: "occurrence", generation: "g", ...row }),
          ),
          anchorOrdinal: 1,
        },
        content: {
          kind: "chat",
          generation: "g",
          atStart: true,
          atEnd: true,
          rows: [
            {
              ...row,
              orderKey: "0",
              text: "Same ID, earlier occurrence",
              truncated: false,
            },
            { ...row, text: "First target", truncated: false },
          ],
        },
        before: null,
        after: null,
      };
      const beforeJump = stages().length;
      if (selection === "superseded") jump("held");
      rig.emit({
        kind: "offer",
        hasBinaryPayload: false,
        binding,
        offerId: "old",
        page: first,
      });
      const view = render(
        createElement(ChatOpeningPreview, {
          pane: { ...rig.surface(), retry: vi.fn() },
          page: first,
          positionRef: { current: null },
        }),
        { container: element },
      );
      unmount = view.unmount;
      const text = view.getByText("First target");
      Object.defineProperty(text, "checkVisibility", { value: () => true });
      vi.spyOn(document, "elementFromPoint").mockReturnValue(text);
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 600, 600),
      );
      vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(20, 20, 120, 16),
      );
      vi.advanceTimersByTime(50);
      expect(rig.session.framesOfKind("receipt")).toMatchObject([
        { offerId: "old", installed: true },
      ]);
      expect(stages().slice(beforeJump)).toEqual(expected);
    } finally {
      unmount?.();
      rig.leave();
      dispose?.();
      useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
      close();
      vi.restoreAllMocks();
    }
  },
);

it("measures covered preview through read-only live-ready", () => {
  const { element, stages, close } = recordOpening();
  let dispose: (() => void) | undefined;
  let task: TaskAdmission | undefined;
  let leave: (() => void) | undefined;
  try {
    selectRoute({ epicId: "epic-a", tabId: "tab-a" }, "link");
    dispose = commitOpeningPane({
      epicId: "epic-a",
      tabId: "tab-a",
      hostId: "host-a",
      element,
      node: { type: "blank", id: "blank-a", instanceId: "tile-a" },
    });
    if (!dispose) throw new Error("Expected opening pane measurement");
    const client = new FakeStreamClient(true);
    ({ task } = admitTask(client));
    const rig = harness({ client, task, preview: 1 });
    leave = rig.leave;
    rig.reserve();
    expect(stages()).not.toContain("fresh-covered-decision");
    rig.grant();
    rig.offer(0, "anchor-a", "offer-0");
    expect(stages()).not.toContain("useful-paint");
    rig.surface().onPaint();
    rig.applyAndConfirm(confirmation({ id: "exact-confirmation" }));
    expect(stages()).not.toContain("live-paint");
    rig.surface().onPaint();
    rig.emit({
      kind: "ready",
      hasBinaryPayload: false,
      binding,
      confirmationId: "exact-confirmation",
      canWrite: false,
    });
    expect(rig.surface().dispatch.begin()).toBeNull();
    expect(stages()).toEqual([
      "intent",
      "shell",
      "task-request",
      "task-role",
      "resource-role",
      "watch-coverage",
      "fresh-covered-decision",
      "content-ready",
      "useful-paint",
      "confirmed",
      "live-paint",
      "live-ready",
    ]);
  } finally {
    dispose?.();
    leave?.();
    task?.close("left");
    close();
  }
});

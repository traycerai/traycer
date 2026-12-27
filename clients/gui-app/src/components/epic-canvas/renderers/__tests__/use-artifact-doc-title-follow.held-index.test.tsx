/**
 * The H1 title follow across a hold of the task's index: the real hook under
 * the real session provider, a real Tiptap editor, and the renames that reach
 * the host client.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";

vi.mock("sonner", () => {
  const record = (): string => "toast";
  return {
    toast: Object.assign(record, {
      error: record,
      message: record,
      warning: record,
      info: record,
      success: record,
      dismiss: () => undefined,
    }),
  };
});
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

const EPIC_ID = "epic-held-title-follow";
const TAB_ID = "tab-held-title-follow";
const DEFAULT_TITLE = "New spec";

let rig: IndexLaneRig;
const editors: Editor[] = [];
const releases: (() => void)[] = [];

function specEntry(title: string): FakeIndexEntry {
  const entry = entryOf("t", { kind: "spec", title });
  return {
    ...entry,
    artifact: { ...entry.artifact, createdManually: true },
  };
}

function Follow(props: { readonly editor: Editor }): ReactNode {
  useArtifactDocTitleFollow({
    editor: props.editor,
    epicId: EPIC_ID,
    node: {
      id: "t",
      instanceId: "inst-t",
      type: "spec",
      name: DEFAULT_TITLE,
      hostId: mockLocalHostEntry.hostId,
    },
    viewTabId: TAB_ID,
    editable: true,
    serverReady: true,
    isServerReady: () => true,
    subscribeReadiness,
  });
  return <span data-testid="following" />;
}

function subscribeReadiness(): () => void {
  return () => undefined;
}

/** Mounts the follow once the task is open, and keeps it mounted from then on. */
function Tile(props: { readonly editor: Editor }): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const session = useArtifactIndexSession();
  const [open, setOpen] = useState(false);
  if (!open && handle !== null && session !== null) setOpen(true);
  return open ? <Follow editor={props.editor} /> : null;
}

/** The open tile of the hand-created spec `t`, with its row pin held. */
async function openTile(): Promise<Editor> {
  const editor = new Editor({ extensions: [StarterKit], content: "" });
  editors.push(editor);
  const view = render(<Tile editor={editor} />, { wrapper: rig.Wrapper });
  await view.findByTestId("following");
  await waitFor(() =>
    expect(
      getOpenEpicRegistry().peek(EPIC_ID)?.store.getState().snapshotLoaded,
    ).toBe(true),
  );
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("no index session");
  releases.push(session.acquirePin("t", "row"));
  await waitFor(() => expect(session.pinAnswerConfirmed("t")).toBe(true));
  return editor;
}

function renamesSent(calls: readonly (readonly unknown[])[]): unknown[] {
  return calls
    .filter(([method]) => method === "epic.renameArtifact")
    .map(([, params]) => params);
}

function renameTo(title: string) {
  return { epicId: EPIC_ID, artifactId: "t", title };
}

function type(editor: Editor, title: string): void {
  act(() => {
    editor.commands.setContent(`<h1>${title}</h1>`, { emitUpdate: true });
  });
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function hold(): void {
  act(() => rig.lane.setIndexConfirmed(false));
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

function standAgain(): void {
  act(() => rig.lane.setIndexConfirmed(true));
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).not.toBeNull();
}

/** Each way a heading can meet the hold: what is typed, and when. */
const TIMINGS = [
  {
    when: "typed just before the hold, inside the 800 ms wait",
    typeAcrossHold: async (editor: Editor): Promise<void> => {
      type(editor, "Hello");
      await wait(400);
      hold();
      await wait(2000);
    },
  },
  {
    when: "typed during the hold",
    typeAcrossHold: async (editor: Editor): Promise<void> => {
      hold();
      type(editor, "Hel");
      await wait(400);
      type(editor, "Hello");
      await wait(2000);
    },
  },
];

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      userName: AUTHENTICATED_USER_FIXTURE_ID,
      email: AUTHENTICATED_USER_FIXTURE_ID,
    },
    contextMetadata: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      username: AUTHENTICATED_USER_FIXTURE_ID,
    },
  });
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "epic.renameArtifact",
  ]);
  rig.lane.upsert([specEntry(DEFAULT_TITLE)]);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const release of releases.splice(0)) release();
  for (const editor of editors.splice(0)) editor.destroy();
  resetNegotiatedManifests();
  disposeIndexLaneRig();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("the title follow across a hold of the task's index", () => {
  it("keeps the heading edit deferred when a transient title is the only pin after the hold", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    const editor = await openTile();
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("no index session");
    vi.useFakeTimers();

    hold();
    act(() => rig.lane.upsert([specEntry("Transient peer title")]));
    expect(readArtifactPin(session, "t", "row")).toMatchObject({
      state: "live",
      row: { artifact: { title: "Transient peer title" } },
    });
    const subscription = rig.lane.session;
    const deliver = subscription.deliver.bind(subscription);
    const delayed: Parameters<typeof deliver>[0][] = [];
    vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
      if (frame.kind === "pins") delayed.push(frame);
      else deliver(frame);
    });
    act(() => rig.lane.upsert([specEntry(DEFAULT_TITLE)]));
    standAgain();
    expect(session.pinAnswerConfirmed("t")).toBe(false);
    expect(readArtifactPin(session, "t", "row")).toMatchObject({
      state: "live",
      row: { artifact: { title: "Transient peer title" } },
    });
    type(editor, "Hello");
    expect(renamesSent(wire.mock.calls)).toEqual([]);

    expect(delayed.length).toBeGreaterThan(0);
    act(() => {
      for (const frame of delayed.splice(0)) deliver(frame);
    });
    expect(session.pinAnswerConfirmed("t")).toBe(true);
    expect(readArtifactPin(session, "t", "row")).toMatchObject({
      state: "live",
      row: { artifact: { title: DEFAULT_TITLE } },
    });
    await wait(2000);
    vi.useRealTimers();

    await waitFor(() =>
      expect(renamesSent(wire.mock.calls)).toEqual([renameTo("Hello")]),
    );
  });

  it("sends one rename for a heading typed while the index stands", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    const editor = await openTile();
    vi.useFakeTimers();

    type(editor, "Hello");
    await wait(2000);
    vi.useRealTimers();

    await waitFor(() =>
      expect(renamesSent(wire.mock.calls)).toEqual([renameTo("Hello")]),
    );
  });

  it.each(TIMINGS)(
    "sends one rename, after the index stands again, for a heading $when",
    async ({ typeAcrossHold }) => {
      const wire = vi.spyOn(MockHostMessenger.prototype, "request");
      const editor = await openTile();
      vi.useFakeTimers();

      await typeAcrossHold(editor);
      expect(renamesSent(wire.mock.calls)).toEqual([]);
      standAgain();
      await wait(2000);
      vi.useRealTimers();

      await waitFor(() =>
        expect(renamesSent(wire.mock.calls)).toEqual([renameTo("Hello")]),
      );
    },
  );

  it.each(TIMINGS)(
    "sends nothing when somebody else renamed it during the hold, for a heading $when",
    async ({ typeAcrossHold }) => {
      const wire = vi.spyOn(MockHostMessenger.prototype, "request");
      const editor = await openTile();
      vi.useFakeTimers();

      await typeAcrossHold(editor);
      act(() => rig.lane.upsert([specEntry("Somebody else's title")]));
      standAgain();
      await wait(2000);
      vi.useRealTimers();
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

      expect(renamesSent(wire.mock.calls)).toEqual([]);
    },
  );
});

/**
 * A pinned artifact's content, read through the index lane: one reader serves
 * the answers of one authority, and the pair shown under an earlier one is
 * never carried to the next.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { useArtifactTabAnswer } from "@/components/epic-canvas/canvas/use-artifact-tab-answer";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useConfirmedArtifactRow } from "../use-confirmed-artifact-row";
import { TASK_ROOT } from "@/stores/epics/artifact-index/artifact-index-tree";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import {
  entryOf,
  SORT_BY_NAME,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  useDisplayedIndexArtifactContent,
  useIndexPagePlacement,
  type IndexContentReader,
} from "@/hooks/epic/use-index-artifact-content";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { objectAccess } from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import {
  holdReadsOf,
  payloads,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

const EPIC_ID = "epic-content-hook";
const SHA = "a".repeat(64);

const mocks = vi.hoisted(() => ({
  client: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

let rig: IndexLaneRig;

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function headEntryOf(
  id: string,
  content: FakeIndexEntry["content"],
): FakeIndexEntry {
  const base = entryOf(id, { kind: "html" });
  return { artifact: { ...base.artifact, layout: "folder" }, content };
}

function headEntry(content: FakeIndexEntry["content"]): FakeIndexEntry {
  return headEntryOf("page", content);
}

const HEAD = {
  refs: "head" as const,
  head: {
    files: {
      "index.html": {
        sha256: SHA,
        byteLength: 10,
        mediaType: "text/html",
        status: "published" as const,
      },
    },
    capturedAt: 1,
  },
};

function pinnedCoverage(): string | null {
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("No index session.");
  const view = readArtifactPin(session, "page", "content");
  return view.state === "live" ? (view.content?.coverage ?? null) : null;
}

/** The page's head, with its artifact mounted in the folder `folderName`. */
function headEntryIn(folderName: string): FakeIndexEntry {
  const entry = headEntry(HEAD);
  return { ...entry, artifact: { ...entry.artifact, folderName } };
}

async function mountPlacement() {
  // The tile's own content hook holds the pin the placement reads.
  const view = renderHook(
    () => {
      useDisplayedIndexArtifactContent("page");
      return useIndexPagePlacement("page", { treePath: "page" });
    },
    {
      wrapper: (props) => (
        <rig.Wrapper>
          <WhenSessionOpen>{props.children}</WhenSessionOpen>
        </rig.Wrapper>
      ),
    },
  );
  await waitFor(() => expect(view.result.current?.holds()).toBe(true));
  const placement = view.result.current;
  if (placement === null) throw new Error("no placement");
  return placement;
}

function mountHook() {
  return renderHook(() => useDisplayedIndexArtifactContent("page"), {
    wrapper: (props) => (
      <rig.Wrapper>
        <WhenSessionOpen>{props.children}</WhenSessionOpen>
      </rig.Wrapper>
    ),
  });
}

type PageKind = "canvas" | "html" | "spec";

function seedPage(kind: PageKind, title: string): void {
  const entry = entryOf("page", { kind, title });
  rig.lane.upsert([
    kind === "spec"
      ? entry
      : {
          artifact: { ...entry.artifact, layout: "folder" },
          content: HEAD,
        },
  ]);
}

function ObjectBody(): ReactNode {
  const content = useDisplayedIndexArtifactContent("page");
  return content?.state === "shown" && content.shown.answered
    ? content.shown.row.artifact.title
    : "waiting";
}

function MarkdownBody(): ReactNode {
  const { pin, confirmed } = useConfirmedArtifactRow(
    useArtifactIndexSession(),
    "page",
  );
  return confirmed && pin?.state === "live"
    ? pin.row.artifact.title
    : "waiting";
}

function SelectedTab({
  kind,
}: {
  readonly kind: PageKind | "chat";
}): ReactNode {
  const answer = useArtifactTabAnswer(
    { instanceId: kind, type: kind, id: kind === "chat" ? "chat" : "page" },
    { isPendingCreate: false, bodyHeld: false },
  );
  if (kind === "chat") return "chat";
  if (answer !== "present") return answer;
  return kind === "spec" ? <MarkdownBody /> : <ObjectBody />;
}

const rootView = {
  sort: SORT_BY_NAME,
  expanded: new Set<string>(),
  writes: NO_INDEX_WRITES,
};

function OpenTask(): ReactNode {
  const [selected, select] = useState<PageKind | null>(null);
  const tree = useArtifactIndexTree(
    useArtifactIndexSession(),
    rootView,
    TASK_ROOT,
  );
  const { setWindow } = tree;
  useEffect(() => {
    setWindow({ start: 0, end: 1 });
  }, [setWindow]);
  const row = tree.rowAt(0);
  if (selected !== null) return <SelectedTab kind={selected} />;
  if (row?.kind !== "artifact") return null;
  const { kind, title } = row.row.artifact;
  if (kind !== "canvas" && kind !== "html" && kind !== "spec")
    throw new Error("Unexpected page kind");
  return (
    <button type="button" onClick={() => select(kind)}>
      {title}
    </button>
  );
}

describe("useDisplayedIndexArtifactContent on the index lane", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-hook",
      lane: true,
    });
    mocks.client = rig.questions.hostClient;
    setTestEpicSessionHostClientResolver(() => mocks.client);
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    resetSessionReads();
    mocks.client = null;
  });

  it.each(["canvas", "spec"] as const)(
    "mounts a restored %s body when its first row arrives after render",
    async (kind) => {
      seedPage(kind, "Restored");
      rig.lane.mode = "queued";
      const tab = (type: typeof kind | "chat") => (
        <rig.Wrapper>
          <WhenSessionOpen>
            <SelectedTab kind={type} />
          </WhenSessionOpen>
        </rig.Wrapper>
      );
      const view = render(tab(kind));
      await waitFor(() =>
        expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1),
      );
      expect(view.container.textContent).toBe("pending");
      act(() => {
        rig.lane.mode = "sync";
        rig.lane.flush();
      });
      await waitFor(() => expect(view.container.textContent).toBe("Restored"));
      act(() => rig.lane.setIndexConfirmed(false));
      expect(view.container.textContent).toBe("waiting");
      act(() => rig.lane.setIndexConfirmed(true));
      await waitFor(() => expect(view.container.textContent).toBe("Restored"));
      view.rerender(tab("chat"));
      expect(view.container.textContent).toBe("chat");
      view.rerender(tab(kind));
      await waitFor(() => expect(view.container.textContent).toBe("Restored"));
    },
  );

  it.each(["canvas", "html", "spec"] as const)(
    "opens %s on the first click in a confirmed task when the tab answer arrives after render",
    async (kind) => {
      seedPage(kind, "First page");
      const view = render(
        <rig.Wrapper>
          <WhenSessionOpen>
            <OpenTask />
          </WhenSessionOpen>
        </rig.Wrapper>,
      );
      const button = await view.findByRole("button", { name: "First page" });
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      expect(session?.store.getState().indexConfirmed).toBe(true);
      expect(rig.lane.session.sentOfKind("pin")).toHaveLength(0);
      rig.lane.mode = "queued";
      fireEvent.click(button);
      await waitFor(() =>
        expect(rig.lane.session.sentOfKind("pin").at(-1)?.pins).toEqual([
          { artifactId: "page", grade: "row" },
        ]),
      );
      expect(view.container.textContent).toBe("pending");
      act(() => {
        rig.lane.mode = "sync";
        rig.lane.flush();
      });
      await waitFor(() =>
        expect(view.container.textContent).toBe("First page"),
      );
    },
  );

  it("hands out one reader through confirmed, local and unavailable answers of one authority", async () => {
    rig.lane.upsert([headEntry(HEAD)]);
    const view = mountHook();
    await waitFor(() => expect(view.result.current?.state).toBe("shown"));
    const shown = view.result.current;
    if (shown?.state !== "shown") throw new Error("not shown");

    act(() => {
      rig.lane.setLocalContent("page", {
        refs: "head",
        head: {
          files: {
            "index.html": {
              ...HEAD.head.files["index.html"],
              status: "unknown",
            },
          },
          capturedAt: null,
        },
      });
    });
    const local = view.result.current;
    if (local?.state !== "shown") throw new Error(`state ${local?.state}`);
    expect(local.shown.content.coverage).toBe("local");
    // The local answer still wins over confirmed content that has no
    // references; dropping it leaves the answer without any.
    act(() => {
      rig.lane.upsert([headEntry(null)]);
    });
    act(() => {
      rig.lane.setLocalContent("page", null);
    });
    expect(pinnedCoverage()).toBe("unavailable");

    const now = view.result.current;
    if (now?.state !== "shown") throw new Error(`state ${now?.state}`);
    expect(now.shown.reader).toBe(shown.shown.reader);
    expect(now.shown.content).toBe(local.shown.content);
  });

  it("shows nothing when the pin retains newer content than the one last drawn and its answer has no references", async () => {
    const NEWER = {
      refs: "head" as const,
      head: {
        files: {
          "index.html": {
            ...HEAD.head.files["index.html"],
            sha256: "b".repeat(64),
          },
        },
        capturedAt: 2,
      },
    };
    rig.lane.upsert([headEntry(HEAD)]);
    const view = mountHook();
    await waitFor(() => expect(view.result.current?.state).toBe("shown"));

    // One render sees both answers: the newer content is retained, never drawn.
    act(() => {
      rig.lane.upsert([headEntry(NEWER)]);
      rig.lane.upsert([headEntry(null)]);
    });

    expect(pinnedCoverage()).toBe("unavailable");
    expect(view.result.current?.state).toBe("unavailable");
  });

  it("names two artifacts' readers apart even when they hold the same content", async () => {
    rig.lane.upsert([headEntryOf("x", HEAD), headEntryOf("y", HEAD)]);
    const view = renderHook(
      () => [
        useDisplayedIndexArtifactContent("x"),
        useDisplayedIndexArtifactContent("y"),
      ],
      {
        wrapper: (props) => (
          <rig.Wrapper>
            <WhenSessionOpen>{props.children}</WhenSessionOpen>
          </rig.Wrapper>
        ),
      },
    );
    await waitFor(() =>
      expect(view.result.current.map((held) => held?.state)).toEqual([
        "shown",
        "shown",
      ]),
    );

    const [x, y] = view.result.current;
    if (x?.state !== "shown" || y?.state !== "shown")
      throw new Error("not shown");
    expect(x.shown.content.refs).toEqual(y.shown.content.refs);
    expect(x.shown.reader.scope).not.toBe(y.shown.reader.scope);
  });

  it("keeps the content on show, as awaiting an answer, until a new authority answers with references", async () => {
    rig.lane.upsert([headEntry(HEAD)]);
    const view = mountHook();
    await waitFor(() => expect(view.result.current?.state).toBe("shown"));
    const before = view.result.current;
    if (before?.state !== "shown") throw new Error("not shown");
    act(() => {
      rig.lane.upsert([headEntry(null)]);
    });
    expect(view.result.current?.state).toBe("shown");

    // The reopened records lane is served a microtask later.
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await Promise.resolve();
    });

    const kept = view.result.current;
    if (kept?.state !== "shown") throw new Error(`state ${kept?.state}`);
    expect(kept.shown.content).toBe(before.shown.content);
    expect(kept.shown.reader).toBe(before.shown.reader);
    expect([kept.shown.answered, kept.shown.awaiting]).toEqual([false, true]);
    act(() => {
      rig.lane.upsert([headEntry(HEAD)]);
    });
    const after = view.result.current;
    if (after?.state !== "shown") throw new Error(`state ${after?.state}`);
    expect(after.shown.reader.scope).not.toBe(before.shown.reader.scope);
  });

  describe("readers of one artifact handed out together", () => {
    /** Viewers of the artifact, each keeping the reader it was handed. */
    const handed = new Map<string, IndexContentReader>();

    function Viewer(props: { readonly name: string }): ReactNode {
      const held = useDisplayedIndexArtifactContent("page");
      if (held?.state === "shown") handed.set(props.name, held.shown.reader);
      return null;
    }

    function viewers(names: readonly string[]): ReactNode {
      return (
        <rig.Wrapper>
          <WhenSessionOpen>
            {names.map((name) => (
              <Viewer key={name} name={name} />
            ))}
          </WhenSessionOpen>
        </rig.Wrapper>
      );
    }

    function readerOf(name: string): IndexContentReader {
      const reader = handed.get(name);
      if (reader === undefined) throw new Error(`no reader for ${name}`);
      return reader;
    }

    async function mountViewers(names: readonly string[]) {
      handed.clear();
      rig.lane.upsert([headEntry(HEAD)]);
      const view = render(viewers(names));
      await waitFor(() => {
        for (const name of names) readerOf(name);
      });
      return {
        show: (next: readonly string[]) => view.rerender(viewers(next)),
      };
    }

    it("keeps a closed viewer's reader fenced when the artifact is opened again", async () => {
      const view = await mountViewers(["first"]);
      const first = readerOf("first");
      expect([first.maySend(SHA), first.holds(SHA)]).toEqual([true, true]);

      view.show([]);
      expect([first.maySend(SHA), first.holds(SHA)]).toEqual([false, false]);
      view.show(["reopened"]);
      await waitFor(() => {
        readerOf("reopened");
      });

      expect([first.maySend(SHA), first.holds(SHA)]).toEqual([false, false]);
      expect(readerOf("reopened").maySend(SHA)).toBe(true);
    });

    it("lets a reader read while another viewer of the artifact is open, and fences it once all have closed", async () => {
      const view = await mountViewers(["a", "b"]);
      const a = readerOf("a");

      view.show(["b"]);
      expect(a.holds(SHA)).toBe(true);
      view.show([]);
      expect(a.holds(SHA)).toBe(false);
      view.show(["c"]);
      await waitFor(() => {
        readerOf("c");
      });

      expect(a.holds(SHA)).toBe(false);
    });
  });

  describe("access to an object, as a viewer of it asks", () => {
    const OTHER_SHA = "b".repeat(64);
    const OTHER_HEAD = {
      refs: "head" as const,
      head: {
        files: {
          "index.html": {
            ...HEAD.head.files["index.html"],
            sha256: OTHER_SHA,
          },
        },
        capturedAt: 2,
      },
    };

    it("waits through an answer without references that retains the object, sends once an answer names it, and refuses once an answer names another", async () => {
      rig.lane.upsert([headEntry(HEAD)]);
      const view = mountHook();
      await waitFor(() => expect(view.result.current?.state).toBe("shown"));
      const shown = view.result.current;
      if (shown?.state !== "shown") throw new Error("not shown");
      const reader = shown.shown.reader;
      expect(objectAccess(reader, SHA)).toBe("send");

      act(() => {
        rig.lane.upsert([headEntry(null)]);
      });
      expect(pinnedCoverage()).toBe("unavailable");
      expect(objectAccess(reader, SHA)).toBe("wait");

      act(() => {
        rig.lane.upsert([headEntry(HEAD)]);
      });
      expect(objectAccess(reader, SHA)).toBe("send");

      act(() => {
        rig.lane.upsert([headEntry(null)]);
      });
      expect(objectAccess(reader, SHA)).toBe("wait");
      act(() => {
        rig.lane.upsert([headEntry(OTHER_HEAD)]);
      });
      expect(objectAccess(reader, SHA)).toBe("refused");
    });
  });

  describe("waiting for the answer a request waits for", () => {
    async function retainedUnavailable() {
      rig.lane.upsert([headEntry(HEAD)]);
      const view = mountHook();
      await waitFor(() => expect(view.result.current?.state).toBe("shown"));
      const shown = view.result.current;
      if (shown?.state !== "shown") throw new Error("not shown");
      act(() => {
        rig.lane.upsert([headEntry(null)]);
      });
      expect(pinnedCoverage()).toBe("unavailable");
      return shown.shown.reader;
    }

    it("settles only once an answer comes, and lets the answer say whether the object may be sent", async () => {
      const reader = await retainedUnavailable();
      let settled = false;
      const waiting = reader
        .awaitAnswer(SHA, new AbortController().signal)
        .then((answered) => {
          settled = true;
          return answered;
        });

      await act(async () => {
        await Promise.resolve();
      });
      expect(settled).toBe(false);
      act(() => {
        rig.lane.upsert([headEntry(HEAD)]);
      });
      expect(await waiting).toBe(true);

      expect(settled).toBe(true);
      expect(reader.maySend(SHA)).toBe(true);
    });

    it("settles false when its signal aborts, and true at once when nothing is waited for", async () => {
      const reader = await retainedUnavailable();
      const controller = new AbortController();
      const waiting = reader.awaitAnswer(SHA, controller.signal);

      controller.abort();
      expect(await waiting).toBe(false);

      act(() => {
        rig.lane.upsert([headEntry(HEAD)]);
      });
      expect(await reader.awaitAnswer(SHA, new AbortController().signal)).toBe(
        true,
      );
    });

    it("settles false when the index session closes while it waits for the pin's answer", async () => {
      rig.lane.upsert([headEntry(HEAD)]);
      const view = mountHook();
      await waitFor(() => expect(view.result.current?.state).toBe("shown"));
      const shown = view.result.current;
      if (shown?.state !== "shown") throw new Error("not shown");
      rig.lane.mode = "queued";
      act(() => {
        rig.lane.session.drop();
        rig.lane.session.connect();
      });
      expect(shown.shown.reader.waits(SHA)).toBe(true);
      const waiting = shown.shown.reader.awaitAnswer(
        SHA,
        new AbortController().signal,
      );

      act(() => {
        __getOpenEpicRegistryForTests().disposeAll();
      });

      expect(await waiting).toBe(false);
    });
  });

  describe("a read held across a replacement of the artifact", () => {
    it("is dropped, whatever bytes it carries, when the id is answered again as another incarnation without content", async () => {
      payloads.set(SHA, new TextEncoder().encode("<p>held</p>"));
      mocks.client = sessionRequester(rig.questions.hostClient, sessionReads);
      rig.lane.upsert([headEntry(HEAD)]);
      const view = mountHook();
      await waitFor(() => expect(view.result.current?.state).toBe("shown"));
      const shown = view.result.current;
      if (shown?.state !== "shown") throw new Error("not shown");
      const held = holdReadsOf(SHA);
      const late = shown.shown.reader.readSpan(
        SHA,
        0,
        8,
        new AbortController().signal,
      );
      await held.received;

      const replacement = entryOf("page", { kind: "html", createdAt: 2 });
      act(() => {
        rig.lane.upsert([
          {
            artifact: { ...replacement.artifact, layout: "folder" },
            content: null,
          },
        ]);
      });
      held.open();

      expect(await late).toEqual({ unavailable: "failed" });
    });
  });

  describe("a page's placement", () => {
    it("holds only while the artifact is in the page's folder", async () => {
      rig.lane.upsert([headEntry(HEAD)]);
      const placement = await mountPlacement();
      expect(placement.holds()).toBe(true);

      act(() => {
        rig.lane.upsert([headEntryIn("elsewhere")]);
      });
      expect(placement.holds()).toBe(false);
      act(() => {
        rig.lane.upsert([headEntry(HEAD)]);
      });
      expect(placement.holds()).toBe(true);
    });

    it("does not hold on a place answered before the index was last confirmed", async () => {
      rig.lane.upsert([headEntry(HEAD)]);
      const placement = await mountPlacement();

      rig.lane.mode = "queued";
      act(() => {
        rig.lane.setIndexConfirmed(false);
        rig.lane.setIndexConfirmed(true);
      });
      expect(placement.holds()).toBe(false);

      await waitFor(() => {
        act(() => {
          rig.lane.flush();
        });
        expect(placement.holds()).toBe(true);
      });
    });
  });
});

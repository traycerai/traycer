/**
 * A new comment sent in the background waits while its artifact does not stand
 * in the task's index, and goes out once, under the same ids, when a fresh
 * answer for it arrives.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createCommentHost,
  type CommentHost,
} from "@/components/comments/__tests__/comment-write-fence-support";
import { useCommentTargetStands } from "@/hooks/comments/use-comment-target-stands";
import { savePendingComment } from "@/lib/comments/pending-comment-sender";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readPendingComment,
  usePendingCommentStore,
} from "@/stores/comments/pending-comment-store";
import { CONTENT, pendingDraft } from "./pending-comment-test-support";

const EPIC_ID = "epic-sender-fence";
const TAB_ID = "tab-sender-fence";
const TARGET = {
  epicId: EPIC_ID,
  artifactType: "canvas",
  artifactId: "doc",
} as const;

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
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

let rig: IndexLaneRig;
let host: CommentHost;
/** The computer's client, which tells when a request is handed to it. */
let client: CommentHost["client"];
/** Run once, as the next request is handed over and before it can leave. */
let atHandOver: (() => void) | null = null;

function watchedClient(inner: CommentHost["client"]): CommentHost["client"] {
  return new Proxy(inner, {
    get: (target, property) => {
      if (property === "requestWithOptions") {
        const handOver: CommentHost["client"]["requestWithOptions"] = (
          method,
          params,
          options,
        ) => {
          atHandOver?.();
          atHandOver = null;
          return target.requestWithOptions(method, params, options);
        };
        return handOver;
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.createCommentThread": { major: 1, minor: 4 },
  });
  host = createCommentHost();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  // The session sends the comment through the recording computer.
  client = watchedClient(host.client);
  atHandOver = null;
  setTestEpicSessionHostClientResolver(() => client);
  rig.lane.upsert([entryOf("doc", { kind: "canvas", title: "Design doc" })]);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  act(() => usePendingCommentStore.getState().clear());
  disposeIndexLaneRig();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

/** A surface showing the artifact, which keeps it answered while mounted. */
function Surface(): ReactNode {
  return createElement(
    "output",
    { "data-testid": "stands" },
    String(useCommentTargetStands(TARGET)),
  );
}

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function tree(surface: boolean): ReactNode {
  return createElement(
    WhenTaskOpen,
    null,
    createElement("span", { "data-testid": "task-open" }),
    surface ? createElement(Surface) : null,
  );
}

/** What a press on Comment answers with. */
type Saved = { readonly threadId: string } | "page-changed" | null;

async function openTask() {
  const view = render(tree(true), { wrapper: rig.Wrapper });
  await screen.findByTestId("task-open");
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  await waitFor(() =>
    expect(getEpicSessionHandleHostClient(handle)).toBe(client),
  );
  act(() => handle.store.setState({ hostTransportStatus: "open" }));
  await waitFor(() =>
    expect(screen.getByTestId("stands").textContent).toBe("true"),
  );
  return view;
}

describe("a background comment across a hold of the task's index", () => {
  it.each(["stays mounted", "is gone before the index returns"])(
    "sends nothing when held in the turn of the press, then goes out once; the surface %s",
    async (surface) => {
      const view = await openTask();
      // No resend timer can be what sends it: the clock moves 100 ms at most.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      const pressed: Promise<Saved>[] = [];
      act(() => {
        pressed.push(
          savePendingComment(
            EPIC_ID,
            pendingDraft({
              artifactId: "doc",
              artifactType: "canvas",
              anchor: { kind: "artifact" },
            }),
            CONTENT,
            null,
          ),
        );
        rig.lane.setIndexConfirmed(false);
      });
      const saved = await pressed[0];
      if (saved === null || saved === "page-changed")
        throw new Error("the comment was not taken");
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).toBeNull();
      expect(host.sent).toEqual([]);
      const ids = readPendingComment(EPIC_ID, saved.threadId)?.request.ids;
      if (ids === undefined) throw new Error("no pending comment");

      if (surface === "is gone before the index returns")
        view.rerender(tree(false));
      act(() => rig.lane.setIndexConfirmed(true));
      await act(() => vi.advanceTimersByTimeAsync(100));

      expect(host.sent.map((write) => write.method)).toEqual(["create"]);
      expect(host.sent[0].params).toMatchObject({ ids, artifactId: "doc" });
    },
  );

  it("sends nothing when held between being handed over and leaving, then goes out once", async () => {
    await openTask();
    // The index is withdrawn after the sender's own look, before the request
    // leaves the client's queue.
    atHandOver = () => act(() => rig.lane.setIndexConfirmed(false));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await act(() =>
      savePendingComment(
        EPIC_ID,
        pendingDraft({
          artifactId: "doc",
          artifactType: "canvas",
          anchor: { kind: "artifact" },
        }),
        CONTENT,
        null,
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
    expect(host.sent).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(host.sent.map((write) => write.method)).toEqual(["create"]);
  });
});

import {
  answer,
  disabledRestoreIn,
  entry,
  expectActionable,
  find,
  host,
  hostClient,
  idle,
  listFailure,
  listedTitles,
  loadMore,
  loadMoreButton,
  loadMoreError,
  mountTile,
  openBeforeSnapshot,
  openIndexSession,
  previewName,
  queryClient,
  renderTile,
  resetForEachCase,
  restoreIn,
  reviveDispatches,
  row,
  settled,
  state,
  task,
  tileElement,
  toast,
} from "./deleted-artifacts-tile-records-test-support";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";

resetForEachCase();

describe("the Deleted tile on records", () => {
  it("shows progress while retrying a failed refresh of a preview", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.previews.set(`${plan.artifactId}:${plan.deleteId}`, {
      source: "records",
      kind: "markdown",
      markdown: "Saved plan",
    });
    await renderTile([]);
    await screen.findByText("Saved plan");
    state.failPreview = true;
    await act(() =>
      queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("epic.deletedArtifacts.read"),
      }),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    state.failPreview = false;
    const release = Promise.withResolvers<void>();
    state.holdPreview = release.promise;
    fireEvent.click(retry);
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(true));
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    release.resolve();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
  });
  it("shows progress while loading a later page", async () => {
    state.pages.set(null, {
      entries: [entry("Newest", 1, "spec")],
      nextCursor: "next",
    });
    state.pages.set("next", {
      entries: [entry("Older", 2, "spec")],
      nextCursor: "more",
    });
    const release = Promise.withResolvers<void>();
    state.holdPage = release.promise;
    await renderTile([]);
    await find("Newest");
    const button = screen.getByRole("button", { name: "Load more" });
    expect(button.querySelector('[aria-hidden="true"]')).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    expect(button.querySelector('[aria-hidden="true"]')).not.toBeNull();
    release.resolve();
    await find("Older");
    expect(
      screen
        .getByRole("button", { name: "Load more" })
        .querySelector('[aria-hidden="true"]'),
    ).toBeNull();
  });
  it("keeps the host's newest-first order and fetches the next page only when asked", async () => {
    state.pages.set(null, {
      entries: [entry("Newest", 1, "spec"), entry("Second", 2, "file")],
      nextCursor: "after-second",
    });
    state.pages.set("after-second", {
      entries: [entry("Oldest", 3, "spec")],
      nextCursor: null,
    });
    await renderTile([]);
    await find("Second");
    expect(listedTitles()).toEqual(["Newest", "Second"]);
    expect(state.listCursors).toEqual([null]);

    const more = loadMore();
    if (more === null) throw new Error("no Load more button");
    fireEvent.click(more);

    await find("Oldest");
    expect(listedTitles()).toEqual(["Newest", "Second", "Oldest"]);
    expect(state.listCursors).toEqual([null, "after-second"]);
    expect(loadMore()).toBeNull();
  });

  it("offers a retry when a later page fails, and fetches that page again", async () => {
    state.pages.set(null, {
      entries: [entry("Newest", 1, "spec")],
      nextCursor: "after-newest",
    });
    state.pages.set("after-newest", {
      entries: [entry("Older", 2, "spec")],
      nextCursor: null,
    });
    state.failingCursors.add("after-newest");
    await renderTile([]);
    await find("Newest");
    const more = loadMore();
    if (more === null) throw new Error("no Load more button");
    fireEvent.click(more);

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(listedTitles()).toEqual(["Newest"]);
    state.failingCursors.clear();
    state.listCursors = [];
    fireEvent.click(retry);

    await find("Older");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(state.listCursors).toEqual(["after-newest"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("selects one delete when two entries share an artifact", async () => {
    const earlier = entry("Earlier delete", 2, "spec");
    const later = {
      ...entry("Later delete", 1, "spec"),
      artifactId: earlier.artifactId,
    };
    state.pages.set(null, { entries: [later, earlier], nextCursor: null });
    await renderTile([]);
    const pressed = async (): Promise<Array<string | null>> =>
      Promise.all(
        ["Later delete", "Earlier delete"].map(async (title) =>
          (await find(title)).getAttribute("aria-pressed"),
        ),
      );
    expect(await pressed()).toEqual(["true", "false"]);

    fireEvent.click(await find("Earlier delete"));

    expect(await pressed()).toEqual(["false", "true"]);
  });

  it("disables Restore only while the request is on its way", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const sent = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<unknown>();
    state.answerRevive = () => {
      sent.resolve();
      return reply.promise;
    };
    await renderTile([plan]);
    const button = restoreIn(await row("Plan"));
    expect(button.hasAttribute("disabled")).toBe(false);

    fireEvent.click(button);
    await act(() => sent.promise);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));

    await act(async () => {
      reply.resolve(answer(plan, "queued"));
      await reply.promise;
    });
    await within(await row("Plan")).findByRole("status");
    expect(restoreIn(await row("Plan")).hasAttribute("disabled")).toBe(false);
    expect(state.revives).toHaveLength(1);
  });

  it("reads the selected delete's markdown and shows it, never through the version log", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.previews.set(`${plan.artifactId}:${plan.deleteId}`, {
      source: "records",
      kind: "markdown",
      markdown: "A paragraph the plan held.",
    });
    await renderTile([]);

    expect(await screen.findByText("A paragraph the plan held.")).toBeTruthy();
    expect(state.previewReads).toEqual([
      {
        epicId: "epic-a",
        artifactId: plan.artifactId,
        deleteId: plan.deleteId,
      },
    ]);
    expect(state.methods).not.toContain("epic.artifactVersions.getBlob");
  });

  it("previews the delete that is selected when two share an artifact", async () => {
    const earlier = entry("Earlier delete", 2, "spec");
    const later = {
      ...entry("Later delete", 1, "spec"),
      artifactId: earlier.artifactId,
    };
    state.pages.set(null, { entries: [later, earlier], nextCursor: null });
    for (const [gone, text] of [
      [later, "the later body"],
      [earlier, "the earlier body"],
    ] as const)
      state.previews.set(`${gone.artifactId}:${gone.deleteId}`, {
        source: "records",
        kind: "markdown",
        markdown: text,
      });
    await renderTile([]);
    await screen.findByText("the later body");

    fireEvent.click(await find("Earlier delete"));

    await screen.findByText("the earlier body");
    expect(
      state.previewReads.map((read) => (read as { deleteId: string }).deleteId),
    ).toEqual([later.deleteId, earlier.deleteId]);
  });

  it.each([
    {
      answer: { source: "records", kind: "unavailable", reason: "notStored" },
      shown: "No saved body is available to preview.",
    },
    {
      answer: { source: "records", kind: "markdown", markdown: "Held text." },
      shown: "Held text.",
    },
  ])(
    "shows it is loading while the preview read is held, and the answer only once it comes ($answer.kind)",
    async ({ answer: held, shown }) => {
      const plan = entry("Plan", 1, "spec");
      state.pages.set(null, { entries: [plan], nextCursor: null });
      state.previews.set(`${plan.artifactId}:${plan.deleteId}`, held);
      const release = Promise.withResolvers<void>();
      const asked = Promise.withResolvers<void>();
      state.holdPreview = release.promise;
      state.onPreviewRead = () => asked.resolve();
      await renderTile([]);
      await act(() => asked.promise);

      expect(screen.getByText("Loading preview…")).toBeTruthy();
      expect(
        screen.queryByText("No saved body is available to preview."),
      ).toBeNull();
      expect(screen.queryByText("Held text.")).toBeNull();

      release.resolve();
      await screen.findByText(shown);
      expect(screen.queryByText("Loading preview…")).toBeNull();
    },
  );

  it.each(["stale", "not-deleted", "invalid", "notStored"])(
    "shows no body, and no failure, when the host says a preview is unavailable (%s)",
    async (reason) => {
      const plan = entry("Plan", 1, "spec");
      state.pages.set(null, { entries: [plan], nextCursor: null });
      state.previews.set(`${plan.artifactId}:${plan.deleteId}`, {
        source: "records",
        kind: "unavailable",
        reason,
      });
      const asked = Promise.withResolvers<void>();
      state.onPreviewRead = () => asked.resolve();
      await renderTile([]);

      await act(() => asked.promise);
      await screen.findByText("No saved body is available to preview.");
      expect(state.previewReads).toHaveLength(1);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it.each(["file", "html", "canvas"])(
    "says plainly there is no preview of a deleted %s, and reads nothing for it",
    async (kind) => {
      state.pages.set(null, {
        entries: [entry("Gone", 1, kind)],
        nextCursor: null,
      });
      await renderTile([]);
      await find("Gone");

      await screen.findByText("Preview isn't available.");
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(new Set(state.methods)).toEqual(
        new Set(["epic.deletedArtifacts.list"]),
      );
    },
  );

  it("restores a canvas, naming the delete it is restoring", async () => {
    state.pages.set(null, {
      entries: [entry("Board", 1, "canvas")],
      nextCursor: null,
    });
    const sent = Promise.withResolvers<void>();
    state.answerRevive = () => {
      sent.resolve();
      return new Promise(() => {});
    };
    await renderTile([]);
    const board = await row("Board");
    expect(within(board).queryByText("Canvases can't be restored.")).toBeNull();

    fireEvent.click(restoreIn(board));
    await act(() => sent.promise);

    expect(state.revives).toEqual([
      {
        epicId: "epic-a",
        artifactId: "artifact-Board",
        deleteId: "delete-Board",
      },
    ]);
  });

  it.each(["queued", "failed"] as const)(
    "keeps the first 2.0 write pending across hiding until it answers %s",
    async (outcome) => {
      const plan = entry("Plan", 1, "spec");
      state.pages.set(null, { entries: [plan], nextCursor: null });
      const held = Promise.withResolvers<unknown>();
      const sent = Promise.withResolvers<void>();
      state.answerRevive = () => {
        sent.resolve();
        return held.promise;
      };
      const view = await renderTile([plan]);
      fireEvent.click(restoreIn(await row("Plan")));
      await act(() => sent.promise);
      state.selected = false;
      view.rerender(tileElement());
      state.selected = true;
      view.rerender(tileElement());
      const button = await disabledRestoreIn(await row("Plan"));
      if (outcome === "queued") {
        held.resolve(answer(plan, "queued"));
        expect(
          (await within(await row("Plan")).findByRole("status")).textContent,
        ).toMatch(/restoring…/i);
      } else {
        held.reject(new Error("restore failed"));
        await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
      }
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      expect(state.revives).toHaveLength(1);
    },
  );

  it("stops a waiting continuation still in the FIFO when the tile closes", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const queued = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    state.answerRevive = () =>
      Promise.resolve(answer(plan, "waiting-for-text"));
    state.nextReviveDispatch = async (method, params, options) => {
      queued.resolve();
      await release.promise;
      if (!hostDispatchIsCurrent(options.dispatchSignal ?? null))
        throw new HostRequestAbortedError({
          message: "Host write lifetime ended",
          requestId: "",
          method,
          mayHaveDispatched: false,
        });
      return hostClient.request(method, params);
    };
    const view = await renderTile([plan]);
    fireEvent.click(restoreIn(await row("Plan")));
    await act(() => queued.promise);
    view.unmount();
    await act(() => {
      release.resolve();
      return release.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(state.revives).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps one press pending through text waits and never repeats a lost submission", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const final = Promise.withResolvers<unknown>();
    const sent = Promise.withResolvers<void>();
    state.answerRevive = async () => {
      if (state.revives.length < 3) return answer(plan, "waiting-for-text");
      sent.resolve();
      return final.promise;
    };
    await renderTile([plan]);
    const button = restoreIn(await row("Plan"));
    const before = state.listCursors.length;
    fireEvent.click(button);
    fireEvent.click(button);
    await act(() => sent.promise);
    // The host can receive all three calls before React paints the pending mutation.
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    expect(state.listCursors).toHaveLength(before);
    const request = {
      epicId: "epic-a",
      artifactId: plan.artifactId,
      deleteId: plan.deleteId,
    };
    const continuation = { ...request, continueWaiting: true };
    expect(state.revives).toEqual([request, continuation, continuation]);
    expect(reviveDispatches()).toHaveLength(2);
    for (const [
      method,
      params,
      { dispatchSignal, ...options },
    ] of reviveDispatches()) {
      expect(method).toBe("epic.deletedArtifacts.revive");
      expect(params).toEqual(continuation);
      if (!(dispatchSignal instanceof AbortSignal))
        throw new Error("the continuation needs a dispatch signal");
      expect(hostDispatchIsCurrent(dispatchSignal)).toBe(true);
      expect(options).toEqual({
        signal: undefined,
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: {
          method: "epic.deletedArtifacts.revive",
          version: { major: 2, minor: 1 },
        },
      });
    }
    await act(() => {
      final.reject(new Error("lost reply"));
      return final.promise.catch(() => undefined);
    });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(state.revives).toHaveLength(3);
  });

  it.each([
    "close",
    "host change",
    "access loss",
    "different deletion",
  ] as const)("stops a waiting restore on %s", async (stop) => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const held = Promise.withResolvers<unknown>();
    const sent = Promise.withResolvers<void>();
    state.answerRevive = async () => {
      if (state.revives.length === 1) return answer(plan, "waiting-for-text");
      sent.resolve();
      return held.promise;
    };
    const view = await renderTile([plan]);
    fireEvent.click(restoreIn(await row("Plan")));
    await act(() => sent.promise);
    const signal = reviveDispatches()[0][2].dispatchSignal;
    if (signal === undefined)
      throw new Error("the restore needs a dispatch signal");
    expect(hostDispatchIsCurrent(signal)).toBe(true);
    if (stop === "close") view.unmount();
    else if (stop !== "different deletion") {
      if (stop === "host change") host.current = "host-b";
      else state.canEdit = false;
      view.rerender(tileElement());
    } else {
      const replacement = {
        ...plan,
        deleteId: "new-delete",
        deletedAt: plan.deletedAt + 1,
      };
      state.pages.set(null, { entries: [replacement], nextCursor: null });
      await task.deleted(replacement);
    }
    await waitFor(() => expect(hostDispatchIsCurrent(signal)).toBe(false));
    expect(signal.aborted).toBe(false);
    await act(() => {
      held.resolve(answer(plan, "waiting-for-text"));
      return held.promise;
    });
    expect(state.revives).toHaveLength(2);
  });

  it("shows a queued restore as restoring, not done, and lets it be asked again", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.answerRevive = () => Promise.resolve(answer(plan, "queued"));
    await renderTile([plan]);

    fireEvent.click(restoreIn(await row("Plan")));

    const planRow = await row("Plan");
    expect((await within(planRow).findByRole("status")).textContent).toMatch(
      /restoring…/i,
    );
    // Nothing reports a later server refusal, so the restore stays retryable.
    expect(restoreIn(planRow).hasAttribute("disabled")).toBe(false);
    expect(toast).not.toHaveBeenCalled();

    state.pages.set(null, { entries: [], nextCursor: null });
    const removed = waitForElementToBeRemoved(() =>
      screen.queryByRole("button", { name: "Preview deleted artifact Plan" }),
    );
    await task.restored(plan);
    await removed;
  });

  /** A tile showing two pages, with the host's next first page already changed. */
  async function twoPagesLoaded() {
    const [newest, older] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
    ];
    state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
    state.pages.set("after-newest", { entries: [older], nextCursor: null });
    await renderTile([newest, older]);
    await find("Newest");
    const more = loadMore();
    if (more === null) throw new Error("no Load more button");
    fireEvent.click(more);
    await find("Older");
    state.listCursors = [];
    return { newest, older };
  }

  it.each([
    {
      change: "an artifact is deleted",
      after: [entry("Latest", 0, "spec")],
      deliver: () => task.deleted(entry("Latest", 0, "spec")),
    },
    {
      change: "a restore rotates the journal",
      after: [entry("Newest", 1, "spec")],
      deliver: () => task.restored(entry("Older", 2, "spec")),
    },
    {
      change: "an artifact is deleted again at a later time",
      after: [entry("Older", 0, "spec")],
      deliver: () => task.deleted(entry("Older", 0, "spec")),
    },
  ])(
    "reads the first page, then the page behind its new cursor, when $change",
    async ({ after, deliver }) => {
      await twoPagesLoaded();
      state.pages.set(null, { entries: after, nextCursor: "after-latest" });
      state.pages.set("after-latest", {
        entries: [entry("Behind", 5, "spec")],
        nextCursor: null,
      });

      await deliver();

      await find("Behind");
      expect(listedTitles()).toEqual([
        ...after.map(({ title }) => title),
        "Behind",
      ]);
      // The cursor the old first page named is never sent again.
      expect(state.listCursors).toEqual([null, "after-latest"]);
      expect(loadMore()).toBeNull();
    },
  );

  it("reads the next cursor again after the first page once a restore changes the list, never reusing the cached page", async () => {
    const [newest, older, oldest] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
      entry("Oldest", 3, "spec"),
    ];
    state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
    state.pages.set("after-newest", {
      entries: [older, oldest],
      nextCursor: null,
    });
    await renderTile([newest, older, oldest]);
    await find("Newest");
    fireEvent.click(loadMoreButton());
    await find("Older");
    expect(state.listCursors).toEqual([null, "after-newest"]);

    // Another computer restores Older: the first page is unchanged and keeps its next cursor,
    // but the page behind that cursor no longer holds Older.
    state.pages.set("after-newest", { entries: [oldest], nextCursor: null });
    const first = Promise.withResolvers<void>();
    state.holdFirstPage = first.promise;
    state.listCursors = [];
    await task.restored(older);
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    await idle();
    expect(state.listCursors).toEqual([null]);
    expect(listedTitles()).toEqual(["Newest", "Older", "Oldest"]);

    state.holdFirstPage = null;
    await act(async () => {
      first.resolve();
      await first.promise;
    });

    await waitFor(() => expect(listedTitles()).toEqual(["Newest", "Oldest"]));
    expect(state.listCursors).toEqual([null, "after-newest"]);
  });

  it("leaves another host's cached page of the same task alone when a deletion changes", async () => {
    const [newest, older] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
    ];
    state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
    await renderTile([newest, older]);
    await find("Newest");
    const otherHostPage = hostQueryKeys.method<
      HostRpcRegistry,
      "epic.deletedArtifacts.list"
    >("host-b", "epic.deletedArtifacts.list", {
      epicId: "epic-a",
      cursor: "after-newest",
      limit: 50,
    });
    const held = {
      source: "records" as const,
      entries: [older],
      nextCursor: null,
    };
    queryClient.setQueryData(otherHostPage, held);
    expect(queryClient.getQueryState(otherHostPage)?.isInvalidated).toBe(false);

    state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
    state.listCursors = [];
    await task.restored(older);
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    // This host's list reloaded; the other host's page was neither dropped nor marked stale.
    expect(queryClient.getQueryData(otherHostPage)).toEqual(held);
    expect(queryClient.getQueryState(otherHostPage)?.isInvalidated).toBe(false);
  });

  it("keeps the rows and offers Retry when the first page's refresh fails after it loaded", async () => {
    const [newest, older] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
    ];
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    await renderTile([newest, older]);
    await find("Older");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    state.failingCursors.add(null);
    await task.restored(older);

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(listedTitles()).toEqual(["Newest", "Older"]);

    state.failingCursors.clear();
    state.pages.set(null, { entries: [newest], nextCursor: null });
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    fireEvent.click(retry);
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(true));
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();
    release.resolve();
    await waitFor(() => expect(listedTitles()).toEqual(["Newest"]));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps each restore disabled while its own request is on its way, however many are pending", async () => {
    const [first, second] = [
      entry("First", 1, "spec"),
      entry("Second", 2, "spec"),
    ];
    state.pages.set(null, { entries: [first, second], nextCursor: null });
    const replies = new Map<string, PromiseWithResolvers<unknown>>();
    const sent = new Map<string, PromiseWithResolvers<void>>();
    for (const gone of [first, second]) {
      replies.set(gone.artifactId, Promise.withResolvers<unknown>());
      sent.set(gone.artifactId, Promise.withResolvers<void>());
    }
    state.answerRevive = (params) => {
      const { artifactId } = params as { artifactId: string };
      sent.get(artifactId)?.resolve();
      return replies.get(artifactId)?.promise ?? Promise.reject(new Error("?"));
    };
    await renderTile([first, second]);
    const disabled = async (title: string): Promise<boolean> =>
      restoreIn(await row(title)).hasAttribute("disabled");
    // The button keeps its label; the working indicator is the aria-hidden spinner inside it.
    const working = async (title: string): Promise<boolean> => {
      const button = restoreIn(await row(title));
      expect(button.textContent).toContain("Restore artifact");
      return button.querySelector('[aria-hidden="true"]') !== null;
    };
    expect(await working("First")).toBe(false);
    expect(await working("Second")).toBe(false);

    const firstButton = restoreIn(await row("First"));
    fireEvent.click(firstButton);
    await act(() => sent.get(first.artifactId)?.promise ?? Promise.resolve());
    const secondButton = restoreIn(await row("Second"));
    fireEvent.click(secondButton);
    await act(() => sent.get(second.artifactId)?.promise ?? Promise.resolve());

    // Starting the second did not release the first.
    await waitFor(() => {
      expect(firstButton.hasAttribute("disabled")).toBe(true);
      expect(secondButton.hasAttribute("disabled")).toBe(true);
    });
    expect(await working("First")).toBe(true);
    expect(await working("Second")).toBe(true);

    await act(async () => {
      replies.get(first.artifactId)?.resolve(answer(first, "queued"));
      await replies.get(first.artifactId)?.promise;
    });
    await within(await row("First")).findByRole("status");
    expect(await disabled("First")).toBe(false);
    expect(await disabled("Second")).toBe(true);
    expect(await working("First")).toBe(false);
    expect(await working("Second")).toBe(true);

    await act(async () => {
      replies.get(second.artifactId)?.resolve(answer(second, "queued"));
      await replies.get(second.artifactId)?.promise;
    });
    await within(await row("Second")).findByRole("status");
    expect(await disabled("Second")).toBe(false);
    expect(await working("Second")).toBe(false);
    expect(state.revives).toHaveLength(2);
  });

  it.each([
    {
      change: "only the task's title changes",
      deliver: () => task.retitled("Renamed task"),
    },
    {
      change: "the journal rotates with the same deletions",
      deliver: () => task.replaced(),
    },
  ])("keeps the loaded pages when $change", async ({ deliver }) => {
    const { older } = await twoPagesLoaded();

    await deliver();

    expect(state.listCursors).toEqual([]);
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    // The same tile does reload for a real change, so its watch is live.
    state.pages.set(null, { entries: [], nextCursor: null });
    await task.restored(older);
    await screen.findByText("No deleted artifacts");
    expect(state.listCursors).toEqual([null]);
  });

  it.each([
    { status: "already-live" as const, after: [] },
    { status: "stale" as const, after: [entry("Deleted again", 0, "spec")] },
  ])(
    "reloads the list, without restoring, when the host answers $status",
    async ({ status, after }) => {
      const plan = entry("Plan", 1, "spec");
      state.pages.set(null, { entries: [plan], nextCursor: null });
      state.answerRevive = () => {
        state.pages.set(null, { entries: after, nextCursor: null });
        return Promise.resolve(answer(plan, status));
      };
      await renderTile([]);

      fireEvent.click(restoreIn(await row("Plan")));

      await waitForElementToBeRemoved(() =>
        screen.queryByRole("button", {
          name: "Preview deleted artifact Plan",
        }),
      );
      expect(
        screen
          .queryAllByRole("button", { name: previewName })
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(after.map(({ title }) => `Preview deleted artifact ${title}`));
      expect(screen.queryByText(/restoring…/i)).toBeNull();
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it("offers the restore again when the host could not queue it", async () => {
    state.pages.set(null, {
      entries: [entry("Plan", 1, "spec")],
      nextCursor: null,
    });
    const refused = Promise.withResolvers<void>();
    toast.error.mockImplementation(() => refused.resolve());
    state.answerRevive = () =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Artifact revive could not complete now: unreadable",
          requestId: "request-1",
          method: "epic.deletedArtifacts.revive",
          fatalDetails: null,
        }),
      );
    await renderTile([]);

    fireEvent.click(restoreIn(await row("Plan")));
    await act(() => refused.promise);

    const planRow = await row("Plan");
    expect(restoreIn(planRow).hasAttribute("disabled")).toBe(false);
    expect(within(planRow).queryByText(/restoring…/i)).toBeNull();
  });
});

/*
 * A records page can hold nothing to show and still name a next cursor. The
 * tile follows it, one read at a time, until it has a row or the list ends.
 */
describe("the Deleted tile on records, past empty pages", () => {
  const emptyPage = (nextCursor: string | null) => ({
    entries: [],
    nextCursor,
  });
  const loading = (): HTMLElement | null =>
    screen.queryByText("Loading deleted artifacts…");

  it("reads empty pages one at a time until one has an entry, for the first page and for Load more", async () => {
    state.pages.set(null, emptyPage("c1"));
    state.pages.set("c1", emptyPage("c2"));
    state.pages.set("c2", {
      entries: [entry("Found", 1, "spec")],
      nextCursor: "c3",
    });
    state.pages.set("c3", emptyPage("c4"));
    state.pages.set("c4", {
      entries: [entry("Older", 2, "spec")],
      nextCursor: null,
    });
    const release = Promise.withResolvers<void>();
    state.holdPage = release.promise;
    await renderTile([]);
    await waitFor(() => expect(state.listCursors).toEqual([null, "c1"]));
    await idle();
    // The second empty page's cursor waits for that page.
    expect(state.listCursors).toEqual([null, "c1"]);
    expect(loading()).not.toBeNull();
    expect(screen.queryByText("No deleted artifacts")).toBeNull();

    release.resolve();

    await find("Found");
    await idle();
    expect(loading()).toBeNull();
    // A page with a row ends the run, though it names a next cursor.
    expect(state.listCursors).toEqual([null, "c1", "c2"]);

    fireEvent.click(loadMoreButton());

    await find("Older");
    expect(listedTitles()).toEqual(["Found", "Older"]);
    expect(state.listCursors).toEqual([null, "c1", "c2", "c3", "c4"]);
    expect(loadMore()).toBeNull();
  });

  it("says there are no deleted artifacts only once the empty pages run out", async () => {
    state.pages.set(null, emptyPage("c1"));
    state.pages.set("c1", emptyPage("c2"));
    state.pages.set("c2", emptyPage(null));
    const release = Promise.withResolvers<void>();
    state.holdPage = release.promise;
    await renderTile([]);
    await waitFor(() => expect(state.listCursors).toEqual([null, "c1"]));
    expect(loading()).not.toBeNull();
    expect(screen.queryByText("No deleted artifacts")).toBeNull();

    release.resolve();

    await screen.findByText("No deleted artifacts");
    expect(loading()).toBeNull();
    expect(loadMore()).toBeNull();
    expect(state.listCursors).toEqual([null, "c1", "c2"]);
  });

  it("stops at an empty page that fails, and goes on from it on Retry", async () => {
    state.pages.set(null, emptyPage("c1"));
    state.pages.set("c1", emptyPage("c2"));
    state.pages.set("c2", {
      entries: [entry("Found", 1, "spec")],
      nextCursor: null,
    });
    state.failingCursors.add("c1");
    await renderTile([]);

    const retry = await screen.findByRole("button", { name: "Retry" });
    await idle();
    expect(loading()).toBeNull();
    expect(screen.queryByText("No deleted artifacts")).toBeNull();
    // The app's own retry asks the same cursor again, and nothing past it.
    expect(new Set(state.listCursors)).toEqual(new Set([null, "c1"]));

    state.failingCursors.clear();
    fireEvent.click(retry);

    await find("Found");
    expect(state.listCursors.at(-1)).toBe("c2");
  });

  it.each(["closed", "hidden", "without access"] as const)(
    "asks for no further page once the tile is %s",
    async (stop) => {
      state.pages.set(null, emptyPage("c1"));
      state.pages.set("c1", emptyPage("c2"));
      state.pages.set("c2", emptyPage(null));
      const release = Promise.withResolvers<void>();
      state.holdPage = release.promise;
      const view = await renderTile([]);
      await waitFor(() => expect(state.listCursors).toEqual([null, "c1"]));

      if (stop === "closed") view.unmount();
      else if (stop === "hidden") {
        state.selected = false;
        view.rerender(tileElement());
      } else act(() => task.handle.store.setState({ accessLost: true }));
      await act(async () => {
        release.resolve();
        await release.promise;
      });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await idle();

      expect(state.listCursors).toEqual([null, "c1"]);
    },
  );
});

describe("the Deleted tile on records, off the index lane", () => {
  it("reads the loaded pages again in order after a projection change, once the read of a later page it started before the change has answered", async () => {
    const [newest, gone, stale, staleTail, fresh, freshTail] = [
      entry("Newest", 1, "spec"),
      entry("Gone", 2, "spec"),
      entry("Stale", 3, "spec"),
      entry("Stale tail", 4, "spec"),
      entry("Fresh", 5, "spec"),
      entry("Fresh tail", 6, "spec"),
    ];
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
    state.pages.set("after-newest", {
      entries: [stale],
      nextCursor: "after-second",
    });
    state.pages.set("after-second", {
      entries: [staleTail],
      nextCursor: null,
    });
    await renderTile([gone]);
    await find("Newest");
    fireEvent.click(loadMoreButton());
    await find("Stale");
    const release = Promise.withResolvers<void>();
    state.holdPage = release.promise;
    fireEvent.click(loadMoreButton());
    await waitFor(() =>
      expect(state.listCursors).toEqual([null, "after-newest", "after-second"]),
    );

    state.pages.set("after-newest", {
      entries: [fresh],
      nextCursor: "after-second",
    });
    state.pages.set("after-second", {
      entries: [freshTail],
      nextCursor: null,
    });
    state.listCursors = [];
    await task.restored(gone);
    await idle();
    // The read on its way is left to finish: nothing is asked beside it.
    expect(state.listCursors).toEqual([]);

    const first = Promise.withResolvers<void>();
    state.holdFirstPage = first.promise;
    state.holdPage = null;
    await act(async () => {
      release.resolve();
      await release.promise;
    });
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    await find("Fresh tail");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await idle();
    expect(listedTitles()).toEqual(["Newest", "Fresh", "Fresh tail"]);
    expect(state.listCursors).toEqual([null, "after-newest", "after-second"]);
    for (const title of listedTitles()) {
      expect((await find(title)).hasAttribute("disabled")).toBe(false);
      expect(restoreIn(await row(title)).hasAttribute("disabled")).toBe(false);
    }
    expect(loadMore()).toBeNull();
  });

  it("refuses Load more while a projection change reads the first page again, then sends the cursor the new page names", async () => {
    const [newest, older, oldest] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
      entry("Oldest", 3, "spec"),
    ];
    state.pages.set(null, { entries: [newest, older], nextCursor: "after-1" });
    await renderTile([newest, older]);
    await find("Older");

    state.pages.set(null, { entries: [newest], nextCursor: "after-2" });
    state.pages.set("after-2", { entries: [oldest], nextCursor: null });
    state.listCursors = [];
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    await task.restored(older);
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    expect(loadMoreButton().hasAttribute("disabled")).toBe(true);
    fireEvent.click(loadMoreButton());
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    release.resolve();
    await waitFor(() =>
      expect(loadMoreButton().hasAttribute("disabled")).toBe(false),
    );
    expect(listedTitles()).toEqual(["Newest"]);
    fireEvent.click(loadMoreButton());
    await find("Oldest");
    expect(state.listCursors).toEqual([null, "after-2"]);
  });
});

describe("the Deleted tile on records, across authority epochs", () => {
  const enterEpoch = (authorityEpoch: string): void => {
    const mode = { ...WHOLE_LIST_MODE, authorityEpoch };
    act(() => {
      task.handle.store.setState({
        artifactRecordMode: mode,
        artifactRecordDisplayMode: mode,
      });
    });
  };

  it.each(["at first open", "after Load more"] as const)(
    "drops a held run of empty pages when the epoch changes %s",
    async (when) => {
      const newest = entry("Newest", 1, "spec");
      state.pages.set(null, {
        entries: when === "at first open" ? [] : [newest],
        nextCursor: "c1",
      });
      state.pages.set("c1", { entries: [], nextCursor: "c2" });
      state.pages.set("c2", { entries: [], nextCursor: null });
      const later = Promise.withResolvers<void>();
      state.holdPage = later.promise;
      await renderTile([newest]);
      if (when === "after Load more") {
        await find("Newest");
        fireEvent.click(loadMoreButton());
      }
      await waitFor(() => expect(state.listCursors).toEqual([null, "c1"]));

      state.pages.set(null, {
        entries: [entry("Fresh", 1, "spec")],
        nextCursor: null,
      });
      const first = Promise.withResolvers<void>();
      state.holdFirstPage = first.promise;
      state.listCursors = [];
      enterEpoch("epoch-2");
      await waitFor(() => expect(state.listCursors).toEqual([null]));

      // The old epoch's c1 answers, naming c2, before the new first page does.
      await act(async () => {
        later.resolve();
        await later.promise;
      });
      await idle();
      expect(state.listCursors).toEqual([null]);

      await act(async () => {
        first.resolve();
        await first.promise;
      });
      await find("Fresh");
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await idle();
      expect(listedTitles()).toEqual(["Fresh"]);
      expect(state.listCursors).toEqual([null]);
    },
  );

  it("drops listed later pages for a new epoch and follows its cursor", async () => {
    const [newest, older, oldest] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
      entry("Oldest", 3, "spec"),
    ];
    state.pages.set(null, { entries: [newest], nextCursor: "e1-next" });
    state.pages.set("e1-next", { entries: [older], nextCursor: null });
    await renderTile([newest]);
    await find("Newest");
    fireEvent.click(loadMoreButton());
    await find("Older");

    state.pages.set(null, { entries: [newest], nextCursor: "e2-next" });
    state.pages.set("e2-next", { entries: [oldest], nextCursor: null });
    const first = Promise.withResolvers<void>();
    state.holdFirstPage = first.promise;
    state.listCursors = [];
    enterEpoch("epoch-2");
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    const early = loadMore();
    if (early !== null) fireEvent.click(early);
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    await waitFor(() =>
      expect(loadMoreButton().hasAttribute("disabled")).toBe(false),
    );
    expect(listedTitles()).toEqual(["Newest"]);
    fireEvent.click(loadMoreButton());
    await find("Oldest");
    expect(listedTitles()).toEqual(["Newest", "Oldest"]);
    expect(state.listCursors).toEqual([null, "e2-next"]);
  });
});

describe("the Deleted tile on records, shown again after its pages went stale", () => {
  const titles = ["Newest", "Older", "Oldest"];

  /** Three pages listed, the tile then hidden past the 60 s stale period. */
  async function hiddenUntilStale(): Promise<{ readonly show: () => void }> {
    const [newest, older, oldest] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
      entry("Oldest", 3, "spec"),
    ];
    state.pages.set(null, { entries: [newest], nextCursor: "c1" });
    state.pages.set("c1", { entries: [older], nextCursor: "c2" });
    state.pages.set("c2", { entries: [oldest], nextCursor: null });
    const view = await renderTile([newest]);
    await find("Newest");
    fireEvent.click(loadMoreButton());
    await find("Older");
    fireEvent.click(loadMoreButton());
    await find("Oldest");
    state.selected = false;
    view.rerender(tileElement());
    await idle();
    state.listCursors = [];
    return {
      show: () => {
        state.selected = true;
        view.rerender(tileElement());
      },
    };
  }

  let clock: { mockRestore: () => void } | null = null;
  const passStalePeriod = (): void => {
    const later = Date.now() + 61_000;
    clock = vi.spyOn(Date, "now").mockReturnValue(later);
  };
  afterEach(() => {
    clock?.mockRestore();
    clock = null;
  });

  it("reads each page again only after the one before it answered, keeping the rows", async () => {
    const tile = await hiddenUntilStale();
    passStalePeriod();
    const first = Promise.withResolvers<void>();
    const later = Promise.withResolvers<void>();
    state.holdFirstPage = first.promise;
    state.holdPage = later.promise;

    tile.show();

    await waitFor(() => expect(state.listCursors).toEqual([null]));
    await idle();
    expect(state.listCursors).toEqual([null]);
    expect(listedTitles()).toEqual(titles);

    state.holdFirstPage = null;
    first.resolve();
    await waitFor(() => expect(state.listCursors).toEqual([null, "c1"]));
    await idle();
    expect(state.listCursors).toEqual([null, "c1"]);
    expect(listedTitles()).toEqual(titles);

    state.holdPage = null;
    later.resolve();
    await waitFor(() => expect(state.listCursors).toEqual([null, "c1", "c2"]));
    expect(listedTitles()).toEqual(titles);
  });

  it("follows a cursor that changed, never the old tail", async () => {
    const tile = await hiddenUntilStale();
    state.pages.set(null, {
      entries: [entry("Newest", 1, "spec")],
      nextCursor: "d1",
    });
    state.pages.set("d1", {
      entries: [entry("Moved", 2, "spec")],
      nextCursor: null,
    });
    passStalePeriod();

    tile.show();

    await find("Moved");
    await idle();
    expect(listedTitles()).toEqual(["Newest", "Moved"]);
    expect(state.listCursors).toEqual([null, "d1"]);
  });

  it("does not go on past a page that fails to refresh", async () => {
    const tile = await hiddenUntilStale();
    state.failingCursors.add("c1");
    passStalePeriod();

    tile.show();

    await waitFor(() => expect(state.listCursors).toContain("c1"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await idle();
    expect(state.listCursors).not.toContain("c2");
  });
});

describe("the Deleted tile on a task whose deletions the index lane reports", () => {
  async function openOnLane() {
    const open = await openIndexSession();
    return open;
  }

  it.each([
    { when: "standing is lost", end: "hold" },
    { when: "the tile closes", end: "close" },
  ] as const)(
    "ends a first paged Restore dispatch when $when",
    async ({ end }) => {
      const { lane } = await openOnLane();
      const plan = entry("Plan", 1, "spec");
      state.pages.set(null, { entries: [plan], nextCursor: null });
      const queued = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const view = await renderTile([]);
      const button = restoreIn(await row("Plan"));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      state.nextReviveDispatch = async (method, params, options) => {
        queued.resolve();
        await release.promise;
        if (!hostDispatchIsCurrent(options.dispatchSignal ?? null)) {
          throw new HostRequestAbortedError({
            message: "Host write lifetime ended",
            requestId: "",
            method,
            mayHaveDispatched: false,
          });
        }
        return hostClient.request(method, params);
      };
      fireEvent.click(button);
      await act(() => queued.promise);
      expect(queryClient.isMutating()).toBe(1);

      if (end === "hold") act(() => lane.setIndexConfirmed(false));
      else view.unmount();
      act(() => release.resolve());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(state.revives).toEqual([]);

      if (end === "hold") {
        act(() => lane.setIndexConfirmed(true));
        await waitFor(() =>
          expect(button.hasAttribute("disabled")).toBe(false),
        );
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          "Couldn't restore this artifact",
        );
        expect(state.revives).toEqual([]);
      } else {
        expect(toast.error).not.toHaveBeenCalled();
      }
    },
  );

  it("reports a paged Restore stopped before its waiting-for-text continuation", async () => {
    const { lane } = await openOnLane();
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const first = Promise.withResolvers<unknown>();
    const sent = Promise.withResolvers<void>();
    state.answerRevive = () => {
      sent.resolve();
      return first.promise;
    };
    await renderTile([]);
    fireEvent.click(restoreIn(await row("Plan")));
    await act(() => sent.promise);
    expect(queryClient.isMutating()).toBe(1);

    act(() => lane.setIndexConfirmed(false));
    act(() => first.resolve(answer(plan, "waiting-for-text")));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    act(() => lane.setIndexConfirmed(true));
    await waitFor(async () =>
      expect(restoreIn(await row("Plan")).hasAttribute("disabled")).toBe(false),
    );
    expect(state.revives).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't restore this artifact",
    );
  });

  it("lists the first page again once for each deletions cue after mount, and the projection's deleted set does not change", async () => {
    const { lane } = await openOnLane();
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    await renderTile([]);
    await find("Plan");
    expect(state.listCursors).toEqual([null]);
    const deletedBefore = task.handle.store.getState().deletedArtifacts;
    state.listCursors = [];

    act(() => lane.touchDeletions());
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    await idle();
    expect(state.listCursors).toEqual([null]);

    act(() => lane.touchDeletions());
    await waitFor(() => expect(state.listCursors).toEqual([null, null]));
    await idle();
    expect(state.listCursors).toEqual([null, null]);
    expect(task.handle.store.getState().deletedArtifacts).toBe(deletedBefore);
  });

  it("lists nothing again for a cue already above 0 at mount, nor for an index update that leaves the cue where it is", async () => {
    const { lane, session } = await openOnLane();
    lane.upsert([entryOf("other", {}), entryOf("other-two", {})]);
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    await renderTile([]);
    await find("Plan");
    await idle();
    expect(state.listCursors).toEqual([null]);

    const cueBefore = session.store.getState().deletionsCue;
    act(() => {
      session.acquirePin("other", "row");
    });
    await waitFor(() =>
      expect(session.store.getState().pins["other"]).toBeDefined(),
    );
    await idle();
    expect(session.store.getState().deletionsCue).toBe(cueBefore);
    expect(state.listCursors).toEqual([null]);

    act(() => lane.touchDeletions());
    await waitFor(() => expect(state.listCursors).toEqual([null, null]));
    act(() => {
      session.acquirePin("other-two", "row");
    });
    await waitFor(() =>
      expect(session.store.getState().pins["other-two"]).toBeDefined(),
    );
    await idle();
    expect(state.listCursors).toEqual([null, null]);
  });

  it("shows only the read made after a cue that came before the first page answered: the first read's answer is never shown", async () => {
    const { lane } = await openOnLane();
    const stale = entry("Stale", 1, "spec");
    const fresh = entry("Fresh", 2, "spec");
    state.answerAtCall = true;
    state.pages.set(null, { entries: [stale], nextCursor: null });
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    await renderTile([]);
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    state.holdFirstPage = null;
    state.pages.set(null, { entries: [fresh], nextCursor: null });
    act(() => lane.touchDeletions());
    await waitFor(() => expect(state.listCursors).toEqual([null, null]));
    await find("Fresh");

    release.resolve();
    await idle();
    expect(listedTitles()).toEqual(["Fresh"]);
    expect(state.listCursors).toEqual([null, null]);
  });

  it("lists nothing again when the projection's snapshot first loads", async () => {
    await openOnLane();
    openBeforeSnapshot();
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    await renderTile([]);
    await find("Plan");
    expect(state.listCursors).toEqual([null]);

    await task.loadSnapshot();
    await idle();

    expect(state.listCursors).toEqual([null]);
    expect(listedTitles()).toEqual(["Plan"]);
  });

  it("lists nothing when the projection's deleted set changes while the task is read through the lane", async () => {
    await openOnLane();
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    await renderTile([]);
    await find("Plan");
    expect(state.listCursors).toEqual([null]);

    await task.deleted(entry("Gone", 2, "spec"));
    await idle();

    expect(state.listCursors).toEqual([null]);
    expect(listedTitles()).toEqual(["Plan"]);
  });

  describe("reopened after a cue the lane stated while it was closed", () => {
    it("reads a new first page and shows its entries", async () => {
      const { lane } = await openOnLane();
      state.pages.set(null, {
        entries: [entry("Plan", 1, "spec")],
        nextCursor: null,
      });
      const view = await renderTile([]);
      await find("Plan");
      view.unmount();

      state.pages.set(null, {
        entries: [entry("Fresh", 2, "spec")],
        nextCursor: null,
      });
      state.listCursors = [];
      act(() => lane.touchDeletions());
      mountTile();

      await find("Fresh");
      expect(listedTitles()).toEqual(["Fresh"]);
      expect(state.listCursors).toEqual([null]);
    });

    it("reads nothing and shows the cached entries when the cue has not moved", async () => {
      await openOnLane();
      state.pages.set(null, {
        entries: [entry("Plan", 1, "spec")],
        nextCursor: null,
      });
      const view = await renderTile([]);
      await find("Plan");
      view.unmount();
      state.listCursors = [];

      mountTile();

      await find("Plan");
      await idle();
      expect(state.listCursors).toEqual([]);
    });
  });

  describe("Load more over a first page being read again", () => {
    const [newest, older, fresh] = [
      entry("Newest", 1, "spec"),
      entry("Older", 2, "spec"),
      entry("Fresh", 3, "spec"),
    ];

    async function openWithNextPage() {
      const { lane } = await openOnLane();
      state.pages.set(null, { entries: [newest], nextCursor: "after-newest" });
      state.pages.set("after-newest", { entries: [older], nextCursor: null });
      await renderTile([]);
      await find("Newest");
      state.listCursors = [];
      return lane;
    }

    it("keeps the old entries, refuses Load more until the new first page answers, and then sends that page's cursor", async () => {
      const lane = await openWithNextPage();
      state.pages.set(null, { entries: [fresh], nextCursor: "after-fresh" });
      state.pages.set("after-fresh", { entries: [older], nextCursor: null });
      const release = Promise.withResolvers<void>();
      state.holdFirstPage = release.promise;
      act(() => lane.touchDeletions());
      await waitFor(() => expect(state.listCursors).toEqual([null]));

      expect(listedTitles()).toEqual(["Newest"]);
      expect(loadMoreButton().hasAttribute("disabled")).toBe(true);
      fireEvent.click(loadMoreButton());
      await idle();
      expect(state.listCursors).toEqual([null]);

      state.holdFirstPage = null;
      release.resolve();
      await find("Fresh");
      await waitFor(() =>
        expect(loadMoreButton().hasAttribute("disabled")).toBe(false),
      );
      fireEvent.click(loadMoreButton());
      await find("Older");
      expect(state.listCursors).toEqual([null, "after-fresh"]);
    });

    it("keeps the old page, says it couldn't refresh and offers Retry, with Load more disabled and no read of the old cursor, when the new first page fails", async () => {
      const lane = await openWithNextPage();
      state.failingCursors.add(null);
      act(() => lane.touchDeletions());

      await screen.findByText("Couldn't refresh deleted artifacts.");
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(listedTitles()).toEqual(["Newest"]);
      expect(loadMoreButton().hasAttribute("disabled")).toBe(true);
      fireEvent.click(loadMoreButton());
      await idle();
      expect(state.listCursors).not.toContain("after-newest");

      state.failingCursors.clear();
      state.pages.set(null, { entries: [fresh], nextCursor: "after-fresh" });
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await find("Fresh");
      expect(listedTitles()).toEqual(["Fresh"]);
      await waitFor(() =>
        expect(loadMoreButton().hasAttribute("disabled")).toBe(false),
      );
    });

    it("drops a later page of an earlier generation, and lists only the new first page until Load more", async () => {
      const lane = await openWithNextPage();
      fireEvent.click(loadMoreButton());
      await find("Older");
      expect(listedTitles()).toEqual(["Newest", "Older"]);
      expect(state.listCursors).toEqual(["after-newest"]);

      state.pages.set(null, { entries: [fresh], nextCursor: "after-newest" });
      state.listCursors = [];
      act(() => lane.touchDeletions());
      await find("Fresh");
      await idle();

      expect(listedTitles()).toEqual(["Fresh"]);
      expect(state.listCursors).toEqual([null]);
      fireEvent.click(loadMoreButton());
      await find("Older");
      expect(listedTitles()).toEqual(["Fresh", "Older"]);
      expect(state.listCursors).toEqual([null, "after-newest"]);
    });
  });
});

/* A closed tile leaves its pages cached, on the one query client the app has. */
describe("the Deleted tile opened again on the same query client", () => {
  const [newest, older, latest] = [
    entry("Newest", 2, "spec"),
    entry("Older", 3, "spec"),
    entry("Latest", 1, "spec"),
  ];
  const CHANGES = [
    {
      change: "a deletion",
      whileClosed: false,
      after: [latest, newest, older],
      titles: ["Latest", "Newest", "Older"],
    },
    {
      change: "a restore",
      whileClosed: false,
      after: [newest],
      titles: ["Newest"],
    },
    {
      change: "a deletion made while it was closed",
      whileClosed: true,
      after: [latest, newest, older],
      titles: ["Latest", "Newest", "Older"],
    },
  ];

  it.each(
    (["whole list", "paged"] as const).flatMap((read) =>
      CHANGES.map((change) => ({ read, ...change })),
    ),
  )(
    "lists the deletions as they are after $change, read as the $read",
    async ({ read, whileClosed, after, titles }) => {
      let touch: (() => void) | null = null;
      if (read === "paged") {
        const open = await openIndexSession();
        touch = () => act(() => open.lane.touchDeletions());
      }
      state.pages.set(null, { entries: [newest, older], nextCursor: null });
      const view = await renderTile([newest, older]);
      await find("Older");
      expect(listedTitles()).toEqual(["Newest", "Older"]);
      const apply = async (): Promise<void> => {
        state.pages.set(null, { entries: after, nextCursor: null });
        if (touch !== null) touch();
        else if (after.includes(latest)) await task.deleted(latest);
        else await task.restored(older);
      };

      if (whileClosed) {
        view.unmount();
        await apply();
      } else {
        await apply();
        await waitFor(() => expect(listedTitles()).toEqual(titles));
        view.unmount();
      }
      mountTile();

      await find("Newest");
      await waitFor(() => expect(listedTitles()).toEqual(titles));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await idle();
      expect(listedTitles()).toEqual(titles);
    },
  );
});

describe("the Deleted tile across a whole-list refresh", () => {
  const newest = entry("Newest", 1, "spec");
  const older = entry("Older", 2, "spec");

  async function listBoth(): Promise<RenderResult> {
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    const view = await renderTile([newest, older]);
    await find("Older");
    return view;
  }

  /** The row of a deletion restored elsewhere, while its list is not current. */
  async function expectRowNotActionable(title: string): Promise<void> {
    const preview = await find(title);
    const restore = restoreIn(await row(title));
    expect(preview.hasAttribute("disabled")).toBe(true);
    expect(restore.hasAttribute("disabled")).toBe(true);
    fireEvent.click(restore);
    await idle();
    expect(state.revives).toEqual([]);
  }

  it("leaves Preview, Restore and Load more usable once the refresh has answered", async () => {
    state.pages.set(null, { entries: [newest, older], nextCursor: "c1" });
    await renderTile([newest, older]);
    await find("Older");

    state.pages.set(null, { entries: [newest], nextCursor: "c2" });
    await task.restored(older);
    await waitFor(() => expect(listedTitles()).toEqual(["Newest"]));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await idle();

    expect((await find("Newest")).hasAttribute("disabled")).toBe(false);
    expect(restoreIn(await row("Newest")).hasAttribute("disabled")).toBe(false);
    expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
  });

  it("says there are no deleted artifacts once the last one is restored", async () => {
    state.pages.set(null, { entries: [older], nextCursor: null });
    await renderTile([older]);
    await find("Older");

    state.pages.set(null, { entries: [], nextCursor: null });
    await task.restored(older);

    await screen.findByText("No deleted artifacts");
    expect(screen.queryByText("Loading deleted artifacts…")).toBeNull();
  });

  it.each(["left open", "closed and opened again"] as const)(
    "keeps the old rows from being acted on while the refresh is on its way, the tile %s",
    async (tile) => {
      const view = await listBoth();
      if (tile === "closed and opened again") view.unmount();
      const release = Promise.withResolvers<void>();
      state.holdFirstPage = release.promise;
      state.pages.set(null, { entries: [newest], nextCursor: null });
      state.listCursors = [];
      await task.restored(older);
      if (tile === "closed and opened again") mountTile();
      await waitFor(() => expect(state.listCursors).toEqual([null]));
      await idle();

      await expectRowNotActionable("Older");

      state.holdFirstPage = null;
      await act(async () => {
        release.resolve();
        await release.promise;
      });
      await waitFor(() => expect(listedTitles()).toEqual(["Newest"]));
      expect(state.revives).toEqual([]);
    },
  );

  it("keeps the old rows from being acted on when the refresh fails", async () => {
    await listBoth();

    state.failingCursors.add(null);
    await task.restored(older);
    await screen.findByRole("button", { name: "Retry" });

    await expectRowNotActionable("Older");
  });

  it("lists a later deletion when the tile opened before the task's first snapshot", async () => {
    const latest = entry("Latest", 0, "spec");
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    openBeforeSnapshot();
    await renderTile([newest, older]);
    await find("Older");
    expect(task.handle.store.getState().snapshotLoaded).toBe(false);
    await task.loadSnapshot();
    expect(task.handle.store.getState().snapshotLoaded).toBe(true);

    state.pages.set(null, {
      entries: [latest, newest, older],
      nextCursor: null,
    });
    state.listCursors = [];
    await task.deleted(latest);

    await find("Latest");
    await idle();
    expect(state.listCursors).toEqual([null]);
  });

  /** Lets the held list read answer, leaving the next one unheld. */
  async function answerHeldRead(held: {
    readonly promise: Promise<void>;
    readonly resolve: () => void;
  }): Promise<void> {
    await act(async () => {
      held.resolve();
      await held.promise;
    });
  }

  it("reads again after the read a Restore started, when the restore reaches the task while it is on its way", async () => {
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest, older], nextCursor: "c1" });
    state.answerRevive = () => Promise.resolve(answer(older, "queued"));
    await renderTile([newest, older]);
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    state.listCursors = [];
    fireEvent.click(restoreIn(await row("Older")));
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    state.pages.set(null, { entries: [newest], nextCursor: "c2" });
    await task.restored(older);
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await answerHeldRead(release);
    await settled();

    expect(state.listCursors).toEqual([null, null]);
    await expectActionable(["Newest"]);
    expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
  });

  it("says there are no deleted artifacts when the last Restore reaches the task while the read it started is on its way", async () => {
    state.answerAtCall = true;
    state.pages.set(null, { entries: [older], nextCursor: null });
    state.answerRevive = () => Promise.resolve(answer(older, "queued"));
    await renderTile([older]);
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    state.listCursors = [];
    fireEvent.click(restoreIn(await row("Older")));
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    state.pages.set(null, { entries: [], nextCursor: null });
    await task.restored(older);
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await answerHeldRead(release);

    await screen.findByText("No deleted artifacts");
    await settled();
    expect(screen.queryByText("Loading deleted artifacts…")).toBeNull();
    expect(state.listCursors).toEqual([null, null]);
  });

  it("reads again when the first snapshot arrives while an earlier read is on its way", async () => {
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    openBeforeSnapshot();
    await renderTile([newest, older]);
    await find("Older");
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    state.listCursors = [];
    act(() => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          "host-a",
          "epic.deletedArtifacts.list",
        ),
      });
    });
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    await task.loadSnapshot();
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await answerHeldRead(release);
    await settled();

    expect(state.listCursors).toEqual([null, null]);
    await expectActionable(["Newest", "Older"]);
  });

  it("keeps one read on its way through ten changes that each overtake it, then shows the last", async () => {
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    await renderTile([newest, older]);
    await find("Older");
    let held = Promise.withResolvers<void>();
    state.holdFirstPage = held.promise;
    state.listCursors = [];
    let listed = [newest, older];
    const deleteOneMore = async (number: number): Promise<void> => {
      const gone = entry(`Gone ${String(number)}`, 0, "spec");
      listed = [gone, ...listed];
      state.pages.set(null, { entries: listed, nextCursor: null });
      await task.deleted(gone);
      await idle();
    };
    await deleteOneMore(0);
    await waitFor(() => expect(state.listCursors).toEqual([null]));

    for (let change = 1; change <= 10; change += 1) {
      await deleteOneMore(change);
      expect(state.listCursors).toHaveLength(change);

      const answering = held;
      held = Promise.withResolvers<void>();
      state.holdFirstPage = held.promise;
      await answerHeldRead(answering);
      await waitFor(() => expect(state.listCursors).toHaveLength(change + 1));
      await idle();
      expect(restoreIn(await row("Older")).hasAttribute("disabled")).toBe(true);
    }

    state.holdFirstPage = null;
    await answerHeldRead(held);
    await settled();

    expect(state.listCursors).toHaveLength(11);
    await expectActionable(listed.map((gone) => gone.title));
  });

  it("shares one read at a time between two tiles of the task, and brings both up to date", async () => {
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    const views = [await renderTile([newest, older]), mountTile()];
    const previews = (view: RenderResult): HTMLElement[] =>
      within(view.container).getAllByRole("button", { name: previewName });
    for (const view of views)
      await waitFor(() => expect(previews(view)).toHaveLength(2));
    await settled();
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    state.listCursors = [];

    const latest = entry("Latest", 0, "spec");
    state.pages.set(null, {
      entries: [latest, newest, older],
      nextCursor: null,
    });
    await task.deleted(latest);
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    state.pages.set(null, { entries: [latest, newest], nextCursor: null });
    await task.restored(older);
    await idle();
    expect(state.listCursors).toEqual([null]);

    state.holdFirstPage = null;
    await answerHeldRead(release);
    await settled();

    expect(state.listCursors).toEqual([null, null]);
    for (const view of views) {
      expect(
        previews(view).map((button) => button.getAttribute("aria-label")),
      ).toEqual([
        "Preview deleted artifact Latest",
        "Preview deleted artifact Newest",
      ]);
      for (const button of within(view.container).getAllByRole("button", {
        name: /^(Preview deleted artifact |Restore artifact$)/,
      }))
        expect(button.hasAttribute("disabled")).toBe(false);
    }
  });

  it("stops asking when a middle page fails to refresh, and reads every page in order on Retry", async () => {
    const oldest = entry("Oldest", 3, "spec");
    const gone = entry("Gone", 4, "spec");
    state.pages.set(null, { entries: [newest], nextCursor: "c1" });
    state.pages.set("c1", { entries: [older], nextCursor: "c2" });
    state.pages.set("c2", { entries: [oldest], nextCursor: null });
    await renderTile([gone]);
    await find("Newest");
    fireEvent.click(loadMoreButton());
    await find("Older");
    fireEvent.click(loadMoreButton());
    await find("Oldest");
    await settled();

    state.failingCursors.add("c1");
    state.listCursors = [];
    await task.restored(gone);
    const retry = await screen.findByRole("button", { name: "Retry" });
    await settled();
    expect(state.listCursors).toContain("c1");
    expect(state.listCursors).not.toContain("c2");
    const asked = state.listCursors.length;
    await idle();
    expect(state.listCursors).toHaveLength(asked);
    await expectRowNotActionable("Older");

    state.failingCursors.clear();
    state.listCursors = [];
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    await settled();

    expect(state.listCursors).toEqual([null, "c1", "c2"]);
    await expectActionable(["Newest", "Older", "Oldest"]);
  });

  it("ends current after a snapshot, a deletion, a restore and a new authority all overtake the same read", async () => {
    const latest = entry("Latest", 0, "spec");
    state.answerAtCall = true;
    state.pages.set(null, { entries: [newest, older], nextCursor: null });
    openBeforeSnapshot();
    await renderTile([newest, older]);
    await find("Older");
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    state.listCursors = [];

    await task.loadSnapshot();
    await waitFor(() => expect(state.listCursors).toEqual([null]));
    state.pages.set(null, {
      entries: [latest, newest, older],
      nextCursor: null,
    });
    await task.deleted(latest);
    state.pages.set(null, { entries: [latest, newest], nextCursor: null });
    await task.restored(older);
    await idle();
    expect(state.listCursors).toEqual([null]);
    const mode = { ...WHOLE_LIST_MODE, authorityEpoch: "epoch-2" };
    act(() => {
      task.handle.store.setState({
        artifactRecordMode: mode,
        artifactRecordDisplayMode: mode,
      });
    });
    await waitFor(() => expect(state.listCursors).toEqual([null, null]));

    state.holdFirstPage = null;
    await answerHeldRead(release);
    await settled();

    await expectActionable(["Latest", "Newest"]);
    expect(screen.queryByText("Loading deleted artifacts…")).toBeNull();
  });

  it.each(["has failed", "is still on its way, then fails"] as const)(
    "reads the first page again and drops the old cursor's error when the projection changes after Load more %s",
    async (when) => {
      const moved = entry("Moved", 3, "spec");
      state.pages.set(null, { entries: [newest, older], nextCursor: "c1" });
      await renderTile([newest, older]);
      await find("Older");
      const held = Promise.withResolvers<void>();
      if (when === "has failed") state.failingCursors.add("c1");
      else state.holdPage = held.promise;
      state.listCursors = [];
      fireEvent.click(loadMoreButton());
      if (when === "has failed") {
        await screen.findByText(loadMoreError);
        await settled();
        state.listCursors = [];
      } else {
        await waitFor(() => expect(state.listCursors).toEqual(["c1"]));
      }

      state.pages.set(null, { entries: [newest], nextCursor: "d1" });
      state.pages.set("d1", { entries: [moved], nextCursor: null });
      await task.restored(older);
      if (when !== "has failed") {
        await idle();
        expect(state.listCursors).toEqual(["c1"]);
        state.failingCursors.add("c1");
        state.holdPage = null;
        await act(async () => {
          held.reject(listFailure());
          await held.promise.catch(() => undefined);
        });
      }

      await waitFor(() => expect(listedTitles()).toEqual(["Newest"]));
      await settled();
      // The held read and the app's one retry of it come before the refresh.
      expect(state.listCursors).toEqual(
        when === "has failed" ? [null] : ["c1", "c1", null],
      );
      expect(screen.queryByText(loadMoreError)).toBeNull();
      await expectActionable(["Newest"]);
      expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
      fireEvent.click(loadMoreButton());
      await find("Moved");
      expect(state.listCursors.at(-1)).toBe("d1");
    },
  );
});

describe("the Deleted tile when a read of the first page fails with nothing to keep", () => {
  it("shows the error view, not a records layout, when the first read of the tile fails", async () => {
    state.failingCursors.add(null);
    await renderTile([]);

    await screen.findByText("Couldn't load deleted artifacts.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.queryByText("Couldn't refresh deleted artifacts."),
    ).toBeNull();
  });

  it("does not show another host's page when the read on this host fails", async () => {
    const plan = entry("Plan", 1, "spec");
    state.pages.set(null, { entries: [plan], nextCursor: null });
    const view = await renderTile([]);
    await find("Plan");

    host.current = "host-b";
    state.failingCursors.add(null);
    view.rerender(tileElement());

    await screen.findByText("Couldn't load deleted artifacts.");
    expect(
      screen.queryByRole("button", { name: "Preview deleted artifact Plan" }),
    ).toBeNull();
  });
});

describe("the Deleted tile when the person can do something about a failed request", () => {
  const CONNECT_TO_LIST = "Connect to view or restore deleted artifacts.";
  const CONNECT_TO_PREVIEW = "Connect to preview this artifact.";
  const APP_TOO_OLD = "Your app is too old. Update the app.";
  const plan = entry("Plan", 1, "spec");
  const planKey = `${plan.artifactId}:${plan.deleteId}`;

  const failure = (code: HostRpcError["code"], clientShouldUpgrade: boolean) =>
    new HostRpcError({
      code,
      message: "failed",
      requestId: "request-1",
      method: "epic.deletedArtifacts.list",
      fatalDetails: {
        code: "INCOMPATIBLE",
        reason: "failed",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade,
          hostShouldUpgrade: !clientShouldUpgrade,
        },
      },
    });
  /** The computer's answer when the cloud couldn't be reached. */
  const unreachable = failure("E_CLOUD_UNREACHABLE", false);
  /** Its answer when the cloud could, and reported an error. */
  const cloudFailed = failure("RPC_ERROR", false);

  /** What the computer says of its own connection to the cloud. */
  const CLOUD = {
    connected: { cloudSyncStatus: "connected", liveUpdatesDelayed: false },
    /** A change is sent again, also when the cloud answered it with an error. */
    reconnecting: {
      cloudSyncStatus: "reconnecting",
      liveUpdatesDelayed: false,
    },
    disconnected: {
      cloudSyncStatus: "disconnected",
      liveUpdatesDelayed: false,
    },
    "without live updates": {
      cloudSyncStatus: "connected",
      liveUpdatesDelayed: true,
    },
  } as const;
  const CLOUDS = [
    "connected",
    "reconnecting",
    "disconnected",
    "without live updates",
  ] as const;
  const cloudIs = (cloud: keyof typeof CLOUD) =>
    act(() =>
      task.handle.store.setState({
        hasFreshCloudSyncStatus: true,
        ...CLOUD[cloud],
      }),
    );

  it.each([
    {
      code: "E_HOST_UNSUPPORTED",
      old: "host",
      shown: HOST_UNSUPPORTED_MESSAGE,
    },
    { code: "INCOMPATIBLE", old: "host", shown: HOST_UNSUPPORTED_MESSAGE },
    {
      code: "INCOMPATIBLE",
      old: "app",
      shown: APP_TOO_OLD,
    },
  ] as const)(
    "says that the $old has to be updated ($code)",
    async ({ code, old, shown }) => {
      state.failingCursors.add(null);
      state.readError = failure(code, old === "app");
      await renderTile([]);

      await screen.findByText(shown);
      expect(screen.queryByText("No deleted artifacts")).toBeNull();
    },
  );

  it("asks for a connection to list when the computer couldn't reach the cloud, and lists on Retry", async () => {
    state.failingCursors.add(null);
    state.readError = unreachable;
    await renderTile([]);
    for (const cloud of CLOUDS) {
      cloudIs(cloud);
      await screen.findByText(CONNECT_TO_LIST);
    }
    expect(screen.queryByText("No deleted artifacts")).toBeNull();

    state.failingCursors.clear();
    state.pages.set(null, { entries: [plan], nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await find("Plan");
    expect(screen.queryByText(CONNECT_TO_LIST)).toBeNull();
  });

  it("does not ask for a connection to list when the cloud reported an error", async () => {
    state.failingCursors.add(null);
    state.readError = cloudFailed;
    await renderTile([]);
    for (const cloud of CLOUDS) {
      cloudIs(cloud);
      await screen.findByText("Couldn't load deleted artifacts.");
      expect(screen.queryByText(CONNECT_TO_LIST)).toBeNull();
    }
  });

  it("keeps the rows of a refresh that lost the connection, and the text through a retry", async () => {
    const gone = entry("Older", 2, "spec");
    state.pages.set(null, { entries: [plan, gone], nextCursor: null });
    await renderTile([plan, gone]);
    await find("Older");

    state.failingCursors.add(null);
    state.readError = unreachable;
    await task.restored(gone);
    await screen.findByText(CONNECT_TO_LIST);
    expect(listedTitles()).toEqual(["Plan", "Older"]);

    state.failingCursors.clear();
    const release = Promise.withResolvers<void>();
    state.holdFirstPage = release.promise;
    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(true));
    expect(screen.getByText(CONNECT_TO_LIST)).toBeTruthy();
    release.resolve();
    await waitForElementToBeRemoved(() => screen.queryByText(CONNECT_TO_LIST));
  });

  it("asks for a connection for a later page that couldn't reach the cloud", async () => {
    state.pages.set(null, { entries: [plan], nextCursor: "after-plan" });
    state.failingCursors.add("after-plan");
    state.readError = unreachable;
    await renderTile([]);
    await find("Plan");
    fireEvent.click(loadMoreButton());

    await screen.findByText(CONNECT_TO_LIST);
    expect(listedTitles()).toEqual(["Plan"]);
  });

  it("asks for a connection to preview what the computer doesn't hold only while it has none", async () => {
    const today = "No saved body is available to preview.";
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.previews.set(planKey, {
      source: "records",
      kind: "unavailable",
      reason: "notHeldOffline",
    });
    await renderTile([]);
    for (const cloud of [
      "connected",
      "reconnecting",
      "without live updates",
    ] as const) {
      cloudIs(cloud);
      await screen.findByText(today);
      expect(screen.queryByText(CONNECT_TO_PREVIEW)).toBeNull();
    }

    cloudIs("disconnected");
    // The preview is read again for the changed connection.
    await screen.findByText(CONNECT_TO_PREVIEW);
    expect(screen.queryByText(today)).toBeNull();

    state.previews.set(planKey, {
      source: "records",
      kind: "markdown",
      markdown: "Held text.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Held text.");
    expect(screen.queryByText(CONNECT_TO_PREVIEW)).toBeNull();
  });

  it("asks for a connection to preview when the computer couldn't reach the cloud, whatever its status", async () => {
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.failPreview = true;
    state.readError = unreachable;
    await renderTile([]);
    for (const cloud of CLOUDS) {
      cloudIs(cloud);
      await screen.findByText(CONNECT_TO_PREVIEW);
    }
  });

  it("does not ask for a connection to preview when the cloud reported an error", async () => {
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.failPreview = true;
    state.readError = cloudFailed;
    await renderTile([]);
    for (const cloud of CLOUDS) {
      cloudIs(cloud);
      await screen.findByText("Couldn't load this preview.");
      expect(screen.queryByText(CONNECT_TO_PREVIEW)).toBeNull();
    }
  });

  it("says what a retry of the preview failed with, in place of the answer before it", async () => {
    state.pages.set(null, { entries: [plan], nextCursor: null });
    state.previews.set(planKey, {
      source: "records",
      kind: "unavailable",
      reason: "notHeldOffline",
    });
    await renderTile([]);
    cloudIs("disconnected");
    await screen.findByText(CONNECT_TO_PREVIEW);

    state.failPreview = true;
    state.readError = failure("INCOMPATIBLE", true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(APP_TOO_OLD);
    expect(screen.queryByText(CONNECT_TO_PREVIEW)).toBeNull();
  });

  it.each([
    { code: "INCOMPATIBLE", old: "app", shown: APP_TOO_OLD },
    { code: "INCOMPATIBLE", old: "host", shown: HOST_UNSUPPORTED_MESSAGE },
    {
      code: "DOWNGRADE_UNSUPPORTED",
      old: "host",
      shown: HOST_UNSUPPORTED_MESSAGE,
    },
  ] as const)(
    "says that the $old has to be updated when a restore is refused while it waits ($code), for the computer it was pressed on",
    async ({ code, old, shown }) => {
      state.pages.set(null, { entries: [plan], nextCursor: null });
      const waits = Promise.withResolvers<void>();
      const reply = Promise.withResolvers<unknown>();
      state.answerRevive = async () => {
        if (state.revives.length === 1) return answer(plan, "waiting-for-text");
        waits.resolve();
        return reply.promise;
      };
      const told = Promise.withResolvers<void>();
      toast.error.mockImplementation(() => told.resolve());
      const view = await renderTile([]);
      fireEvent.click(restoreIn(await row("Plan")));
      await act(() => waits.promise);

      // No person can update the computer that the tab is on now.
      host.current = POOL_HOST_ID;
      view.rerender(tileElement());
      reply.reject(failure(code, old === "app"));
      await act(() => told.promise);

      expect(toast.error.mock.calls).toEqual([[shown]]);
    },
  );

  it.each([
    { failed: unreachable, shown: "Connect to restore this artifact." },
    { failed: cloudFailed, shown: cloudFailed.message },
  ])(
    "says '$shown' when a restore fails with $failed.code, and offers it again",
    async ({ failed, shown }) => {
      state.pages.set(null, { entries: [plan], nextCursor: null });
      const refused = Promise.withResolvers<void>();
      toast.error.mockImplementation(() => refused.resolve());
      state.answerRevive = () => Promise.reject(failed);
      await renderTile([]);
      const planRow = await row("Plan");
      cloudIs("without live updates");
      fireEvent.click(restoreIn(planRow));
      await act(() => refused.promise);

      expect(toast.error.mock.calls).toEqual([expect.arrayContaining([shown])]);
      expect(restoreIn(await row("Plan")).hasAttribute("disabled")).toBe(false);
    },
  );
});

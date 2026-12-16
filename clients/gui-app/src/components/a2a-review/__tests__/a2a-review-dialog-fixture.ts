/**
 * The review queue dialog's test harness: a real `HostClient` over an
 * in-memory host that answers `a2aReview.list` / `read` / `decide` from a
 * queue the test edits, with the viewer signed in and the dialog opened.
 * The mocks that route the dialog to this host stay in each test file
 * (`vi.mock` is per file); they read `hostClient` and `environments` here.
 */
import { createElement, type ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import { expect, vi } from "vitest";
import type {
  A2aReviewDecideRequest,
  A2aReviewDecideResponse,
  A2aReviewListRequest,
  A2aReviewListResponse,
  A2aReviewReadRequest,
  A2aReviewReadResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { a2aReviewReadResponseSchema } from "@traycer/protocol/host/a2a-review/schemas";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  environmentListFailed,
  environments,
  hostClient,
  narrow,
} from "./a2a-review-dialog-state";
import { A2aReviewQueueDialogHost } from "@/components/a2a-review/a2a-review-queue-dialog";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { openA2aReviewQueue } from "@/lib/a2a-review/open-a2a-review-queue";
import { a2aReviewQueryKeys } from "@/lib/query-keys/a2a-review-keys";
import { useA2aReviewQueueStore } from "@/stores/a2a-review/a2a-review-queue-store";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { accountsOn } from "@/lib/auth/__tests__/sign-in-accounts-test-support";

export const HOST_ID = "11111111-1111-4111-8111-111111111111";
const QUEUE_METHODS = ["a2aReview.list", "a2aReview.read", "a2aReview.decide"];

export { environmentListFailed, environments, hostClient, narrow };

export const VIEWER = "viewer-A";

/**
 * The window's real `AuthService`, on 05's harness: the queue takes its
 * sign-in's lifetime from it, and a sign-in on it is what changes the viewer.
 */
let harness: TeamPageHarness | null = null;
let accounts: SignInAccounts | null = null;

interface SignInAccounts {
  readonly signInAs: (
    userId: string,
    family: string,
    serial: string,
  ) => Promise<void>;
  readonly signOut: () => Promise<void>;
}

function requireHarness(): TeamPageHarness {
  if (harness === null) throw new Error("the queue harness is not set up");
  return harness;
}

/** Signs `viewerId` in on the window's `AuthService`, as a new session family `family`. */
export async function signInAs(
  viewerId: string,
  family: string,
  serial: string,
): Promise<void> {
  if (accounts === null) throw new Error("the queue harness is not set up");
  await accounts.signInAs(viewerId, family, serial);
}

/** Signs the window out. */
export async function signOutWindow(): Promise<void> {
  if (accounts === null) throw new Error("the queue harness is not set up");
  await accounts.signOut();
}

type ListAnswer = (
  request: A2aReviewListRequest,
) => A2aReviewListResponse | Promise<A2aReviewListResponse>;

/** The queue the in-memory host serves, and what it was asked. */
export interface Queue {
  rows: A2aReviewSummary[];
  bodies: Record<string, string>;
  list: ListAnswer | null;
  /** Holds every body read until it settles; `null` answers at once. */
  readGate: Promise<void> | null;
  /** Every body read fails (the host errors) while set. */
  readFails: boolean;
  decide: (
    request: A2aReviewDecideRequest,
  ) => A2aReviewDecideResponse | Promise<A2aReviewDecideResponse>;
  listed: A2aReviewListRequest[];
  read: A2aReviewReadRequest[];
  decided: A2aReviewDecideRequest[];
}

/** The one queue the host serves; `resetQueue` gives it new contents. */
export const queue: Queue = freshQueue([]);

/** Replaces the queue with `rows`, and forgets what it was asked. */
export function resetQueue(rows: A2aReviewSummary[]): void {
  Object.assign(queue, freshQueue(rows));
}

export function freshQueue(rows: A2aReviewSummary[]): Queue {
  return {
    rows,
    bodies: {},
    list: null,
    readGate: null,
    readFails: false,
    decide: (request) => ({
      status: "ok",
      environmentId: request.environmentId,
      results: request.reviewIds.map((reviewId) => ({
        reviewId,
        outcome: request.decision === "approve" ? "approved" : "rejected",
      })),
    }),
    listed: [],
    read: [],
    decided: [],
  };
}

export function installHost(handlers: Queue): void {
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "a2aReview.list": (request) => {
        handlers.listed.push(request);
        if (handlers.list !== null) return handlers.list(request);
        const start =
          request.afterReviewId === null
            ? 0
            : handlers.rows.findIndex(
                (row) => row.reviewId === request.afterReviewId,
              ) + 1;
        return {
          status: "ok",
          environmentId: request.environmentId,
          pendingCount: handlers.rows.length,
          reviews: handlers.rows.slice(start, start + request.limit),
        };
      },
      "a2aReview.read": async (request): Promise<A2aReviewReadResponse> => {
        handlers.read.push(request);
        await handlers.readGate;
        if (handlers.readFails) throw new Error("host failed");
        // Parsed with the schema the GUI reads, so a fixture row that drifts
        // from the protocol fails here and not in a render.
        return a2aReviewReadResponseSchema.parse({
          status: "ok",
          environmentId: request.environmentId,
          reviews: handlers.rows
            .filter((row) => request.reviewIds.includes(row.reviewId))
            .map((row) => ({
              ...row,
              body: handlers.bodies[row.reviewId] ?? "",
            })),
        });
      },
      "a2aReview.decide": async (request) => {
        handlers.decided.push(request);
        return handlers.decide(request);
      },
    },
  });
  hostClient.current = client;
}

/** The harness's provider: its query cache, and the window's `AuthService` as the host binding. */
export function harnessWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  return requireHarness().Wrapper;
}

/** The app's query cache, which the dialog's reads are kept in. */
export function appQueryClient(): QueryClient {
  return requireHarness().queryClient;
}

function keyOfQuery(query: unknown): readonly unknown[] | null {
  if (typeof query !== "object" || query === null || !("queryKey" in query))
    return null;
  return Array.isArray(query.queryKey) ? query.queryKey : null;
}

/**
 * Settles when the cache next records a successful answer of `method`, for the
 * page after `afterReviewId` when it is a list read (`undefined`: any).
 */
export function nextAnswer(
  method: "a2aReview.list" | "a2aReview.read",
  afterReviewId: string | null | undefined,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const stop = appQueryClient()
      .getQueryCache()
      .subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        const key = keyOfQuery(event.query);
        if (key === null || key[2] !== method) return;
        const params: unknown = key[3];
        const named =
          typeof params === "object" &&
          params !== null &&
          "afterReviewId" in params
            ? params.afterReviewId
            : undefined;
        if (afterReviewId !== undefined && named !== afterReviewId) return;
        stop();
        resolve();
      });
  });
}

/** Settles when `count` decision calls have settled from now, whatever each ends in. */
export function nextDecisionsSettled(count: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = 0;
    const stop = appQueryClient()
      .getMutationCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          (event.action.type === "success" || event.action.type === "error")
        ) {
          settled += 1;
          if (settled === count) {
            stop();
            resolve();
          }
        }
      });
  });
}

/**
 * Lets React commit what an awaited signal announced. The query library tells
 * its observers in a timer turn it queued when the cache changed, which is
 * before the signal reached the test; one turn queued now runs after it.
 */
export async function flush(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

/** Opens the queue again: a new opening, as a notification's press makes. */
export function reopenQueue(): void {
  act(() => {
    openA2aReviewQueue({ hostId: null, environmentId: REVIEW_ENVIRONMENT_ID });
  });
}

export function closeQueue(): void {
  act(() => {
    useA2aReviewQueueStore.getState().close();
  });
}

export function openQueue(): void {
  render(createElement(A2aReviewQueueDialogHost), {
    wrapper: harnessWrapper(),
  });
  reopenQueue();
}

/** A promise settled by the test, to hold a host answer until it chooses. */
export function held<T>(): {
  readonly promise: Promise<T>;
  readonly release: (value: T) => void;
} {
  const deferred = Promise.withResolvers<T>();
  return { promise: deferred.promise, release: deferred.resolve };
}

/** `count` pending rows, ids `r-001`... in queue order. */
export function manyRows(count: number): A2aReviewSummary[] {
  return Array.from({ length: count }, (_, index) =>
    reviewSummary(`r-${String(index + 1).padStart(3, "0")}`, {}),
  );
}

const ROW_SELECTOR = '[data-testid="a2a-review-queue-row"]';

/**
 * Plain DOM reads, not role queries: a role query walks and names every
 * element, which costs seconds with hundreds of rows on the page.
 */
export const rowIds = (): string[] =>
  [...document.querySelectorAll(ROW_SELECTOR)].map(
    (row) => row.getAttribute("data-review-id") ?? "",
  );

export const rowCount = (): number =>
  document.querySelectorAll(ROW_SELECTOR).length;

/** The shown row of `reviewId`, the one sentinel a wait needs. */
export function rowElement(reviewId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `${ROW_SELECTOR}[data-review-id="${reviewId}"]`,
  );
}

function requiredRow(reviewId: string): HTMLElement {
  const row = rowElement(reviewId);
  if (row === null) throw new Error(`no shown row ${reviewId}`);
  return row;
}

/** The row's own checkbox, found within the row. */
export const checkboxOf = (reviewId: string): HTMLElement =>
  within(requiredRow(reviewId)).getByRole("checkbox");

/** The button that reads the row, found within the row. */
export const openRowButton = (reviewId: string): HTMLElement =>
  within(requiredRow(reviewId)).getByTestId("a2a-review-queue-row-open");

/** Reads the row's message, as a click on it does. */
export function openRow(reviewId: string): void {
  fireEvent.click(openRowButton(reviewId));
}

/** The review id the reader shows, or `null` while it shows none. */
export const readerId = (): string | null =>
  screen
    .queryByTestId("a2a-review-queue-reader")
    ?.getAttribute("data-review-id") ?? null;

/** The message text the reader shows, or `null` while it shows none. */
export const readerBody = (): string | null =>
  screen.queryByTestId("a2a-review-queue-message")?.textContent ?? null;

/** The latest decision's one-line result. */
export const receiptText = (): string =>
  screen.getByTestId("a2a-review-queue-receipt").textContent;

/** The tab's whole text, label and count. */
export const tabText = (tab: "waiting" | "decided"): string =>
  screen.getByTestId(`a2a-review-queue-tab-${tab}`).textContent;

/** Approve or Reject, by its test id; `count` is the selection's size, or `null` for one message. */
export function decideButton(
  decision: "approve" | "reject",
  count: number | null,
): HTMLElement {
  const found = screen.getByTestId(`a2a-review-queue-${decision}`);
  const word = decision === "approve" ? "Approve" : "Reject";
  expect(found.textContent).toBe(count === null ? word : `${word} ${count}`);
  return found;
}

export const isDisabled = (element: HTMLElement): boolean =>
  element instanceof HTMLButtonElement && element.disabled;

export const button = (name: string): HTMLElement =>
  screen.getByRole("button", { name });

/** Opens the desk over `rows`, and waits for the list to be on screen. */
export async function openDesk(rows: A2aReviewSummary[]): Promise<void> {
  resetQueue(rows);
  installHost(queue);
  const listed = nextAnswer("a2aReview.list", null);
  openQueue();
  await listed;
  await flush();
}

/** {@link openDesk}, and the reader's first message read as well (desktop). */
export async function openDeskAndRead(rows: A2aReviewSummary[]): Promise<void> {
  resetQueue(rows);
  installHost(queue);
  const read = nextAnswer("a2aReview.read", undefined);
  openQueue();
  await read;
  await flush();
}

/** Opens a row and waits for its message to be read. */
export async function openRowAndRead(reviewId: string): Promise<void> {
  const read = nextAnswer("a2aReview.read", undefined);
  openRow(reviewId);
  await read;
  await flush();
}

/** Pending rows with these ids, in order. */
export const rowsOf = (...ids: string[]): A2aReviewSummary[] =>
  ids.map((id) => reviewSummary(id, {}));

/** Lets a fake clock run 100 ms: what the host and the desk answer in a render. */
export async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
}

/** The reader's loader, shown while it waits for a message or the list. */
export const loading = (): HTMLElement | null =>
  screen.queryByTestId("a2a-review-queue-reader-loading");

/**
 * 100 rows over two pages, the reader on `r-050` (the end of page 1). Then
 * `r-050` leaves and two arrivals sort before it, so the rows after it fall
 * onto a page 2 whose cursor was never answered; `page2` parks that request.
 */
export async function openAtBoundaryAndPushPast(
  after: readonly A2aReviewSummary[],
) {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  const PAGE = 50;
  const base = manyRows(PAGE * 2);
  resetQueue(base);
  const page2 = held<A2aReviewListResponse>();
  let parkedCursor: string | null = null;
  queue.list = (request) => {
    if (
      request.afterReviewId !== null &&
      request.afterReviewId === parkedCursor
    ) {
      return page2.promise;
    }
    return servedPage(request);
  };
  installHost(queue);
  openQueue();
  await settle();
  fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
  await settle();
  fireEvent.click(openRowButton("r-050"));
  await settle();
  expect(readerId()).toBe("r-050");
  expect(readerBody()).not.toBeNull();

  parkedCursor = "arrival-1";
  queue.rows = [
    ...base.slice(0, 49),
    reviewSummary("arrival-1", {}),
    reviewSummary("arrival-2", {}),
    ...after,
  ];
  const readsBefore = queue.read.length;
  await pollOnce();
  await settle();
  return { base, page2, readsBefore };
}

/** Moves the fake clock just past the queue's 15 s poll interval. */
export async function pollOnce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(16_000);
  });
}

/** Reads every loaded queue page again, as a poll does, and waits for it. */
export async function refreshListPages(): Promise<void> {
  await act(async () => {
    await appQueryClient().refetchQueries({
      predicate: (entry) => entry.queryKey[2] === "a2aReview.list",
    });
  });
}

/** The page of `queue.rows` a list request names, as the host serves it. */
export function servedPage(
  request: A2aReviewListRequest,
): A2aReviewListResponse {
  const start =
    request.afterReviewId === null
      ? 0
      : queue.rows.findIndex((row) => row.reviewId === request.afterReviewId) +
        1;
  return {
    status: "ok",
    environmentId: request.environmentId,
    pendingCount: queue.rows.length,
    reviews: queue.rows.slice(start, start + request.limit),
  };
}

/** What the host answers a decision, approving every id it names. */
export function approvedFor(
  request: A2aReviewDecideRequest,
): A2aReviewDecideResponse {
  return {
    status: "ok",
    environmentId: request.environmentId,
    results: request.reviewIds.map((reviewId) => ({
      reviewId,
      outcome: "approved",
    })),
  };
}

/**
 * What the cache still holds of this viewer's queue reads for the environment:
 * answers, not the empty entry a still-mounted observer keeps for its own key.
 */
export function cachedQueueAnswers(): unknown[] {
  return appQueryClient()
    .getQueryCache()
    .getAll()
    .filter(
      (entry) =>
        a2aReviewQueryKeys.isViewerQueueRead(
          entry.queryKey,
          REVIEW_ENVIRONMENT_ID,
          VIEWER,
        ) && entry.state.data !== undefined,
    )
    .map((entry) => entry.state.data);
}

/** The dialog's visible text, which nothing of a closed queue may remain in. */
export const dialogText = (): string =>
  screen.getByTestId("a2a-review-queue-dialog").textContent;

export const selectAllShown = (): void => {
  fireEvent.click(screen.getByTestId("a2a-review-queue-select-all"));
};

/** Presses "Load more" until `total` rows are shown. */
export function pressLoadMore(): void {
  fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
}

export async function loadRows(total: number): Promise<void> {
  while (rowCount() < total) {
    const last = rowIds().at(-1);
    if (last === undefined) throw new Error("no page is shown yet");
    const answered = nextAnswer("a2aReview.list", last);
    pressLoadMore();
    await answered;
    await flush();
  }
}

/** Signs the viewer in, points the host at the queue, and clears the last test's. */
export async function setUpQueueTest(): Promise<void> {
  harness = mountSignedInTeamPage(poolSource("admin"), {});
  await teamPageSignedIn();
  // The harness's cache drops an unobserved entry at once; the queue's
  // reads are kept between openings the way the app keeps them.
  const defaults = harness.queryClient.getDefaultOptions();
  harness.queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, gcTime: 5 * 60_000 },
  });
  accounts = accountsOn(harness);
  await accounts.signInAs(VIEWER, "family-a", "1");
  environments.current = [];
  environmentListFailed.current = false;
  narrow.current = false;
  resetQueue([]);
  recordNegotiatedHostMethods(HOST_ID, QUEUE_METHODS);
}

export function tearDownQueueTest(): void {
  useA2aReviewQueueStore.getState().close();
  resetNegotiatedManifests();
  hostClient.current = null;
  accounts = null;
  harness = null;
  resetTeamPageHarness();
}

/** The window's `AuthService`, for a test that stands in for its host binding. */
export function windowAuth(): TeamPageHarness["auth"] {
  return requireHarness().auth;
}

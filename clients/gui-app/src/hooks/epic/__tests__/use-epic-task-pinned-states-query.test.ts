import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
  type ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  combineLocalPinReadings,
  combineTaskPinnedStateResults,
  overlayLocalHomedPinnedStates,
  useRetryUnansweredTaskPinReading,
  type TaskPinnedState,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import {
  chunkOpenTaskReads,
  keepAnsweredOverTransientUnknown,
} from "@/hooks/epic/use-open-task-context-reads";
import { hostQueryKeys, queryKeys } from "@/lib/query-keys";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import {
  countedRead,
  recordPublications,
} from "@/lib/test-support/held-query-reads";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The host the window is on, as the retry hook reads it: moved by the test. */
const readiness = vi.hoisted(() => ({ hostId: "host-retry" as string | null }));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ hostId: readiness.hostId }),
}));

function listTaskLight(epicId: string | null, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light:
        epicId === null
          ? null
          : {
              id: epicId,
              title: epicId,
              initialUserPrompt: "",
              ticketCount: 0,
              specCount: 0,
              storyCount: 0,
              reviewCount: 0,
              status: "draft",
              createdAt: 0,
              updatedAt: 0,
              createdBy: "user-1",
              version: "1.0.0",
            },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned,
  };
}

function taskContexts(
  tasks: GetTaskContextsResponse["tasks"],
  localHomedTaskIds: GetTaskContextsResponse["localHomedTaskIds"],
): GetTaskContextsResponse {
  return { tasks, localHomedTaskIds };
}

describe("chunkOpenTaskReads", () => {
  it("splits requests that exceed the task-context request limit", () => {
    const taskIds = Array.from(
      { length: GET_TASK_CONTEXTS_MAX_IDS + 1 },
      (_value, index) => `epic-${index}`,
    );

    expect(chunkOpenTaskReads(taskIds)).toEqual([
      taskIds.slice(0, GET_TASK_CONTEXTS_MAX_IDS),
      taskIds.slice(GET_TASK_CONTEXTS_MAX_IDS),
    ]);
  });
});

/**
 * One read per open task: `results[index]` is the answer for exactly
 * `requestedTaskIds[index]`, and carries only what the combine reads
 * (`data`, `status`, `isFetching`). A row enters the map for the task its read
 * was asked about and no other, whatever else the answer happens to name.
 */
const KNOWN = { home: undefined, hostId: null, pinnedKnown: true } as const;
const UNANSWERED = {
  pinned: false,
  home: undefined,
  hostId: null,
  pinnedKnown: false,
} as const;

function settled(data: GetTaskContextsResponse | undefined) {
  return { data, status: "success", isFetching: false } as const;
}

describe("combineTaskPinnedStateResults", () => {
  it("returns the shared empty state when no requests are present", () => {
    const pinnedStates = combineTaskPinnedStateResults([], []);

    expect(pinnedStates).toBe(combineTaskPinnedStateResults([], []));
    expect([...pinnedStates.entries()]).toEqual([]);
  });

  it("merges each task's found row under the task it was asked about", () => {
    const pinnedStates = combineTaskPinnedStateResults(
      [
        settled(
          taskContexts(
            {
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-a", true),
              },
            },
            undefined,
          ),
        ),
        settled(
          taskContexts(
            {
              "epic-b": {
                status: "found",
                task: listTaskLight("epic-b", false),
              },
            },
            undefined,
          ),
        ),
      ],
      ["epic-a", "epic-b"],
    );

    // The map holds `TaskPinnedState`, not a bare boolean: `home` rides along
    // so a row can disable its cloud-only pin action without a second lookup.
    // No local-home set is supplied here, so `home` is absent for both.
    // `pinnedKnown` is `true` for every resolved task - the host answered.
    expect([...pinnedStates.entries()]).toEqual([
      ["epic-a", { pinned: true, ...KNOWN }],
      ["epic-b", { pinned: false, ...KNOWN }],
    ]);
  });

  it("never attributes a different task's row to the requested one, or lets it out of the requested membership", () => {
    const pinnedStates = combineTaskPinnedStateResults(
      [
        // Asked about epic-a. The answer carries a found row for epic-x under
        // epic-a's own key, and another one beside it: neither is epic-a's.
        settled(
          taskContexts(
            {
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-x", true),
              },
              "epic-y": {
                status: "found",
                task: listTaskLight("epic-y", true),
              },
            },
            ["epic-x", "epic-y"],
          ),
        ),
        // Asked about epic-b, and answered for it among others.
        settled(
          taskContexts(
            {
              "epic-b": {
                status: "found",
                task: listTaskLight("epic-b", true),
              },
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-a", false),
              },
            },
            undefined,
          ),
        ),
      ],
      ["epic-a", "epic-b"],
    );

    // epic-a's own read settled without answering for it: unanswered, never
    // epic-x's pin, and neither epic-x nor epic-y entered the map. epic-b's
    // read named epic-a as well, which is not what it was asked.
    expect([...pinnedStates.entries()]).toEqual([
      ["epic-a", UNANSWERED],
      ["epic-b", { pinned: true, ...KNOWN }],
    ]);
  });

  it("skips an incomplete found row and answers nothing for the task it was asked about", () => {
    const pinnedStates = combineTaskPinnedStateResults(
      [
        settled(
          taskContexts(
            { "epic-a": { status: "found", task: listTaskLight(null, true) } },
            undefined,
          ),
        ),
      ],
      ["epic-a"],
    );

    expect([...pinnedStates.entries()]).toEqual([["epic-a", UNANSWERED]]);
  });

  it("marks a row local when the host's localHomedTaskIds names it", () => {
    // The populated arm: `localHomedTaskIds` is a real answer that must flip
    // `home` to `"local"` for exactly the task it names.
    const pinnedStates = combineTaskPinnedStateResults(
      [
        settled(
          taskContexts(
            {
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-a", true),
              },
            },
            ["epic-a"],
          ),
        ),
        settled(
          taskContexts(
            {
              "epic-b": {
                status: "found",
                task: listTaskLight("epic-b", true),
              },
            },
            ["epic-a"],
          ),
        ),
      ],
      ["epic-a", "epic-b"],
    );

    expect(pinnedStates.get("epic-a")).toEqual({
      pinned: true,
      home: "local",
      hostId: null,
      pinnedKnown: true,
    });
    // epic-b's own answer names epic-a, not epic-b, as local-homed.
    expect(pinnedStates.get("epic-b")).toEqual({ pinned: true, ...KNOWN });
  });

  it("treats an EMPTY localHomedTaskIds as a real answer of none, not absence", () => {
    // An absent key means the host did not answer; an empty array means it
    // did, and the answer is "no task here is local-homed". Both must leave
    // `home` at `undefined`, but for different reasons - this pins the
    // second one so it cannot silently start behaving like the first.
    const pinnedStates = combineTaskPinnedStateResults(
      [
        settled(
          taskContexts(
            {
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-a", true),
              },
            },
            [],
          ),
        ),
      ],
      ["epic-a"],
    );

    expect([...pinnedStates.entries()]).toEqual([
      ["epic-a", { pinned: true, ...KNOWN }],
    ]);
  });
});

/**
 * The forever-spinner fix (see the module doc on `combineTaskPinnedStateResults`):
 * a requested task whose read settled WITHOUT resolving it gets an UNANSWERED
 * filler entry (`pinnedKnown: false`) rather than being left absent, so the
 * menu can tell "nobody has answered yet" from "the host answered and this
 * epic just isn't pinned". Absent is reserved for a genuinely in-flight or
 * not-yet-asked task.
 */
describe("combineTaskPinnedStateResults - unanswered vs still-in-flight", () => {
  it("marks a settled miss, an error and a withheld answer unanswered, and leaves in-flight and idle tasks absent", () => {
    const pinnedStates = combineTaskPinnedStateResults(
      [
        settled(
          taskContexts(
            {
              "epic-a": {
                status: "found",
                task: listTaskLight("epic-a", true),
              },
            },
            undefined,
          ),
        ),
        // Settled successfully, but the answer says nothing about the task.
        settled(taskContexts({}, undefined)),
        // The read itself errored - settled, with no data at all.
        { data: undefined, status: "error", isFetching: false },
        // The host could not or would not say: not an answer for the task.
        settled(
          taskContexts(
            { "epic-d": { status: "unknown", reason: "denied" } },
            undefined,
          ),
        ),
        settled(
          taskContexts({ "epic-e": { status: "confirmed-absent" } }, undefined),
        ),
        // In flight: a first fetch, or a background refetch of a previously
        // unanswered read. `isFetching` alone is what keeps this out.
        { data: undefined, status: "pending", isFetching: true },
        // Never asked at all (disabled, or not yet enabled): pending and not
        // fetching.
        { data: undefined, status: "pending", isFetching: false },
      ],
      ["epic-a", "epic-b", "epic-c", "epic-d", "epic-e", "epic-f", "epic-g"],
    );

    expect(pinnedStates.get("epic-a")).toEqual({ pinned: true, ...KNOWN });
    expect(pinnedStates.get("epic-b")).toEqual(UNANSWERED);
    expect(pinnedStates.get("epic-c")).toEqual(UNANSWERED);
    expect(pinnedStates.get("epic-d")).toEqual(UNANSWERED);
    expect(pinnedStates.get("epic-e")).toEqual(UNANSWERED);
    // Still in flight, or never asked - absent, so the menu keeps its
    // spinner for a question that is genuinely still open.
    expect(pinnedStates.has("epic-f")).toBe(false);
    expect(pinnedStates.has("epic-g")).toBe(false);
  });

  it("keeps an answered task's reading while its read is fetching again or failed its latest attempt", () => {
    const answerFor = (epicId: string, pinned: boolean) =>
      taskContexts(
        { [epicId]: { status: "found", task: listTaskLight(epicId, pinned) } },
        undefined,
      );
    const pinnedStates = combineTaskPinnedStateResults(
      [
        {
          data: answerFor("epic-a", true),
          status: "success",
          isFetching: true,
        },
        {
          data: answerFor("epic-b", false),
          status: "error",
          isFetching: false,
        },
        // A read that never answered and is in flight again is still absent.
        { data: undefined, status: "pending", isFetching: true },
      ],
      ["epic-a", "epic-b", "epic-c"],
    );

    expect(pinnedStates.get("epic-a")).toEqual({ pinned: true, ...KNOWN });
    expect(pinnedStates.get("epic-b")).toEqual({ pinned: false, ...KNOWN });
    expect(pinnedStates.has("epic-c")).toBe(false);
  });

  it("does not turn a task's absence while fetching into unanswered, even when its data answers another task", () => {
    const pinnedStates = combineTaskPinnedStateResults(
      [
        {
          data: taskContexts(
            {
              "epic-x": {
                status: "found",
                task: listTaskLight("epic-x", true),
              },
            },
            undefined,
          ),
          status: "success",
          isFetching: true,
        },
      ],
      ["epic-a"],
    );

    expect([...pinnedStates.keys()]).toEqual([]);
  });
});

/**
 * The list query has not answered yet. Every case passing this is asserting the
 * in-flight column, which is also the pre-R1 behaviour - so these are not stale
 * fixtures, they are "nobody has answered" stated explicitly.
 */
const NO_LOCAL_READINGS: ReadonlyMap<string, boolean> = new Map();

/** No session named a host - so `hostId` stays `null` and a pin follows the window. */
const NO_LOCAL_HOSTS: ReadonlyMap<string, string> = new Map();

/**
 * `combineLocalPinReadings` is the only place a row's `pinned` bit is promoted
 * to a READING, and `home` is the whole of the test: a `home: "cloud"` row
 * carries `pinned: false` as "the absence of a claim", so admitting one would
 * publish a false reading for every cloud-homed epic on the host - indetectable
 * downstream, because `pinnedKnown` would then say the answer is known.
 */
describe("combineLocalPinReadings", () => {
  function homedRow(
    epicId: string,
    pinned: boolean,
    home: "local" | "cloud" | undefined,
  ): ListTaskLight {
    return { ...listTaskLight(epicId, pinned), home };
  }

  it("reads the pin off local-homed rows and ignores cloud-homed ones", () => {
    const readings = combineLocalPinReadings([
      {
        data: {
          tasks: [
            homedRow("epic-local-pinned", true, "local"),
            homedRow("epic-local-unpinned", false, "local"),
            homedRow("epic-cloud-unpinned", false, "cloud"),
            homedRow("epic-cloud-pinned", true, "cloud"),
          ],
          hasMore: false,
        },
      },
    ]);

    expect([...readings.entries()].sort()).toEqual([
      ["epic-local-pinned", true],
      ["epic-local-unpinned", false],
    ]);
    // Not `false` for these - ABSENT, which is what keeps `pinnedKnown` false.
    expect(readings.has("epic-cloud-unpinned")).toBe(false);
    expect(readings.has("epic-cloud-pinned")).toBe(false);
  });

  it("ignores a row with no `home` at all - a `@1.5` host answering", () => {
    const readings = combineLocalPinReadings([
      {
        data: { tasks: [homedRow("epic-1", false, undefined)], hasMore: false },
      },
    ]);

    expect(readings.size).toBe(0);
  });

  it("skips a local row whose `pinned` the host OMITTED", () => {
    // `pinned` is optional on the wire. An absent one is silence, exactly like a
    // cloud-homed row's `false` - so it must not enter the map, because
    // MEMBERSHIP is what `pinnedKnown` reports downstream.
    const readings = combineLocalPinReadings([
      {
        data: {
          tasks: [
            { ...homedRow("epic-silent", false, "local"), pinned: undefined },
            homedRow("epic-stated", true, "local"),
          ],
          hasMore: false,
        },
      },
    ]);

    expect(readings.has("epic-silent")).toBe(false);
    expect(readings.get("epic-stated")).toBe(true);
  });

  it("merges every host's page and skips rows with no epic id", () => {
    const readings = combineLocalPinReadings([
      {
        data: {
          tasks: [homedRow("epic-a", true, "local"), listTaskLight(null, true)],
          hasMore: false,
        },
      },
      { data: undefined },
      { data: { tasks: [homedRow("epic-b", false, "local")], hasMore: false } },
    ]);

    expect([...readings.entries()].sort()).toEqual([
      ["epic-a", true],
      ["epic-b", false],
    ]);
  });
});

/**
 * `structuralSharing` for one task's read. Anything that asks the host about
 * a task again (a pin, a rename, a home change) replaces the answer the read
 * already held - and a TRANSIENT `unknown` for it must not demote a `found`
 * reading to "pin state unknown".
 * `confirmed-absent` is a real answer (the task is gone) and any NEW `found`
 * wins outright; only `unknown` gets the earlier reading substituted back in.
 */
describe("keepAnsweredOverTransientUnknown", () => {
  it("keeps the earlier `found` when the incoming resolution for the same id is `unknown`", () => {
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "unknown", reason: "transport" } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(
      taskContexts(
        { row: { status: "found", task: listTaskLight("epic-a", true) } },
        undefined,
      ),
    );
  });

  it("takes the new `confirmed-absent` over an earlier `found` - a real answer, not a transient miss", () => {
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "confirmed-absent" } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(incoming);
  });

  it("takes a new `found` over an earlier `unknown`", () => {
    const previous = taskContexts(
      { row: { status: "unknown", reason: "transport" } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", false) } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(incoming);
  });

  it("passes a non-response straight through, on either side", () => {
    const incoming = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );

    expect(keepAnsweredOverTransientUnknown(undefined, incoming)).toBe(
      incoming,
    );
    expect(
      keepAnsweredOverTransientUnknown({ notATasksResponse: true }, incoming),
    ).toBe(incoming);
  });

  it("returns the incoming object's own identity when nothing needed substituting", () => {
    // No `unknown` row to demote, so the function must not clone `incoming`
    // defensively - a fresh object every combine would defeat the batch's
    // OWN structural-sharing goal one layer up.
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", false) } },
      undefined,
    );

    expect(keepAnsweredOverTransientUnknown(previous, incoming)).toBe(incoming);
  });

  // Follow-up fix: an `unknown` is not uniformly transient. `denied` and
  // `not-found-or-not-permitted` are ACCESS answers - the account lost the
  // task, or was never shown it - and keeping the earlier `found` over one of
  // these would leave a live Pin control on a task the account can no longer
  // write. `transport`/`server`/`auth`/`unexpected-response`/`legacy` stay
  // transient and still keep the earlier `found`, which the first test in
  // this describe already covers for `transport`; the third case here just
  // pins that down alongside the two new ones for contrast.
  it("takes the new `unknown(denied)` over an earlier `found` - an access answer, not a transient miss", () => {
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "unknown", reason: "denied" } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(incoming);
  });

  it("takes the new `unknown(not-found-or-not-permitted)` over an earlier `found` - an access answer, not a transient miss", () => {
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "unknown", reason: "not-found-or-not-permitted" } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(incoming);
  });

  it("keeps the earlier `found` when the incoming `unknown` reason is `transport`", () => {
    const previous = taskContexts(
      { row: { status: "found", task: listTaskLight("epic-a", true) } },
      undefined,
    );
    const incoming = taskContexts(
      { row: { status: "unknown", reason: "transport" } },
      undefined,
    );

    const merged = keepAnsweredOverTransientUnknown(previous, incoming);

    expect(merged).toEqual(
      taskContexts(
        { row: { status: "found", task: listTaskLight("epic-a", true) } },
        undefined,
      ),
    );
  });
});

describe("overlayLocalHomedPinnedStates", () => {
  it("returns the SAME map object when there is nothing to overlay", () => {
    // Deliberate identity preservation, not merely equal content: the common
    // case (no locally-homed epics among the open tabs) must not hand
    // consumers a fresh map every render.
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map([
      [
        "epic-a",
        { pinned: true, home: undefined, hostId: null, pinnedKnown: true },
      ],
    ]);

    const overlaid = overlayLocalHomedPinnedStates(
      queried,
      new Set(),
      NO_LOCAL_READINGS,
      NO_LOCAL_HOSTS,
    );

    expect(overlaid).toBe(queried);
  });

  it("adds an entry for a local-homed epic the queried host never resolved, with pinnedKnown false", () => {
    // The wrong-host gap this hook exists to close: the epic id never reached
    // the queried map at all, so `pinned` has no source and must fall back to
    // filler rather than being left absent. `pinnedKnown: false` is what
    // marks that fallback as a FILLER, not a reading - the flag `epic.set
    // Pinned@1.1` made load-bearing (lane 9 item 5): a consumer that reads
    // `pinned` while this is false is reading "nobody answered" as "not
    // pinned".
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map();

    const overlaid = overlayLocalHomedPinnedStates(
      queried,
      new Set(["epic-local-only"]),
      NO_LOCAL_READINGS,
      NO_LOCAL_HOSTS,
    );

    expect([...overlaid.entries()]).toEqual([
      [
        "epic-local-only",
        { pinned: false, home: "local", hostId: null, pinnedKnown: false },
      ],
    ]);
  });

  it("keeps the queried `pinned` value while overriding `home` to local, with pinnedKnown true", () => {
    // `pinned` is a cloud-only preference the queried host answers correctly
    // regardless of ownership - only `home` is ever overridden by the
    // session's own answer. `pinnedKnown` is `true` here because the queried
    // map ALREADY had this epic - the host resolved it.
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map([
      [
        "epic-both",
        { pinned: true, home: undefined, hostId: null, pinnedKnown: true },
      ],
    ]);

    const overlaid = overlayLocalHomedPinnedStates(
      queried,
      new Set(["epic-both"]),
      NO_LOCAL_READINGS,
      NO_LOCAL_HOSTS,
    );

    expect(overlaid.get("epic-both")).toEqual({
      pinned: true,
      home: "local",
      hostId: null,
      pinnedKnown: true,
    });
  });

  it("keeps pinnedKnown false when the queried entry is itself an UNANSWERED filler", () => {
    // The batch can now settle without resolving an epic and still leave an
    // entry for it - an UNANSWERED filler (`pinnedKnown: false`), not an
    // absence. Before `resolved?.pinnedKnown === true` replaced the old
    // `resolved !== undefined` check, this filler's mere PRESENCE in
    // `queried` flipped the overlay's own `pinnedKnown` to `true` - a settled
    // miss read as a known "not pinned".
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map([
      [
        "epic-unanswered",
        { pinned: false, home: undefined, hostId: null, pinnedKnown: false },
      ],
    ]);

    const overlaid = overlayLocalHomedPinnedStates(
      queried,
      new Set(["epic-unanswered"]),
      NO_LOCAL_READINGS,
      new Map([["epic-unanswered", "host-owning"]]),
    );

    expect(overlaid.get("epic-unanswered")).toEqual({
      pinned: false,
      home: "local",
      hostId: "host-owning",
      pinnedKnown: false,
    });
  });

  it("leaves an epic absent from `localHomedEpicIds` exactly as queried", () => {
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map([
      [
        "epic-cloud",
        { pinned: true, home: undefined, hostId: null, pinnedKnown: true },
      ],
    ]);

    const overlaid = overlayLocalHomedPinnedStates(
      queried,
      new Set(["epic-unrelated"]),
      NO_LOCAL_READINGS,
      NO_LOCAL_HOSTS,
    );

    expect(overlaid.get("epic-cloud")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
  });

  it("takes `pinned` from the LOCAL REGISTRY reading, and marks it known", () => {
    // R1. The cold unverified tab: the cloud batch is withheld, so `queried` is
    // empty and the old code answered `pinnedKnown: false` forever, which the
    // `@1.1` menu renders as permanently unavailable. The host's local arm
    // stores the pin in `local_epic.pinnedByUserId`, and the local-first list
    // line reports it as `pinned` on a `home: "local"` row - a real reading
    // from an account-scoped durable field, with no cloud read behind it.
    const overlaid = overlayLocalHomedPinnedStates(
      new Map(),
      new Set(["epic-local-only"]),
      new Map([["epic-local-only", true]]),
      new Map([["epic-local-only", "host-owning"]]),
    );

    expect(overlaid.get("epic-local-only")).toEqual({
      pinned: true,
      home: "local",
      hostId: "host-owning",
      pinnedKnown: true,
    });
  });

  it("lets the local reading WIN over a cloud answer for the same epic", () => {
    // Precedence, asserted with the two sources DISAGREEING - the only
    // arrangement that can tell which one won. For a local-homed epic the
    // registry is the authority: the cloud has no row for it, so a cloud
    // `pinned: false` there is an absence wearing a boolean. This reverses the
    // old rule, which was right while every pin was a cloud pin.
    const overlaid = overlayLocalHomedPinnedStates(
      new Map([
        [
          "epic-both",
          { pinned: false, home: undefined, hostId: null, pinnedKnown: true },
        ],
      ]),
      new Set(["epic-both"]),
      new Map([["epic-both", true]]),
      new Map([["epic-both", "host-owning"]]),
    );

    expect(overlaid.get("epic-both")?.pinned).toBe(true);
  });

  it("reads `false` from the registry as a READING, not as filler", () => {
    // The discriminating case for `pinnedKnown`, and the reason the reading is
    // a Map rather than a set of pinned ids: an unpinned local epic and an
    // unanswered one are both `pinned: false`, and only the map's KEY
    // distinguishes them. A `Set<string>` of pinned ids could not.
    const overlaid = overlayLocalHomedPinnedStates(
      new Map(),
      new Set(["epic-local-unpinned"]),
      new Map([["epic-local-unpinned", false]]),
      new Map([["epic-local-unpinned", "host-owning"]]),
    );

    expect(overlaid.get("epic-local-unpinned")).toEqual({
      pinned: false,
      home: "local",
      hostId: "host-owning",
      pinnedKnown: true,
    });
  });

  it("does not mutate the queried map it was given", () => {
    const queried: ReadonlyMap<string, TaskPinnedState> = new Map([
      [
        "epic-a",
        { pinned: false, home: undefined, hostId: null, pinnedKnown: true },
      ],
    ]);

    overlayLocalHomedPinnedStates(
      queried,
      new Set(["epic-a"]),
      NO_LOCAL_READINGS,
      NO_LOCAL_HOSTS,
    );

    expect(queried.get("epic-a")).toEqual({
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
  });
});

/**
 * `useRetryUnansweredTaskPinReading` is the demand-driven half of the fix: it
 * re-asks only the ACTIVE `epic.getTaskContexts` queries that both ask for the
 * given epic and have not answered it, and leaves everything else alone -
 * `staleTime: Infinity` means nothing else will ever ask again on its own.
 */
describe("useRetryUnansweredTaskPinReading", () => {
  const HOST_ID = "host-retry";
  const USER_ID = "user-retry";
  const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
  const CONTEXT = { userId: USER_ID, username: "U" };

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    readiness.hostId = HOST_ID;
  });

  function wrapper(
    queryClient: QueryClient,
  ): ({ children }: { readonly children: ReactNode }) => ReactNode {
    return ({ children }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
  }

  it("refetches an active query that has not answered the epic, and leaves an already-answered one alone", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    // This read asks for "epic-a" and settles without resolving it.
    const unansweredKey = openTaskContextReadKey(HOST_ID, USER_ID, "epic-a");
    let unansweredFetches = 0;
    const unansweredObserver = new QueryObserver<GetTaskContextsResponse>(
      queryClient,
      {
        queryKey: unansweredKey,
        queryFn: () => {
          unansweredFetches += 1;
          return Promise.resolve(
            taskContexts(
              { missing: { status: "unknown", reason: "transport" } },
              undefined,
            ),
          );
        },
      },
    );
    const stopUnanswered = unansweredObserver.subscribe(() => undefined);
    await waitFor(() => {
      expect(unansweredObserver.getCurrentResult().isFetching).toBe(false);
    });
    expect(unansweredFetches).toBe(1);

    // This read asks for a DIFFERENT epic ("epic-b") and already answered
    // it - it must not be disturbed by a retry for "epic-a".
    const answeredKey = openTaskContextReadKey(HOST_ID, USER_ID, "epic-b");
    let answeredFetches = 0;
    const answeredObserver = new QueryObserver<GetTaskContextsResponse>(
      queryClient,
      {
        queryKey: answeredKey,
        queryFn: () => {
          answeredFetches += 1;
          return Promise.resolve(
            taskContexts(
              {
                first: {
                  status: "found",
                  task: listTaskLight("epic-b", true),
                },
              },
              undefined,
            ),
          );
        },
      },
    );
    const stopAnswered = answeredObserver.subscribe(() => undefined);
    await waitFor(() => {
      expect(answeredObserver.getCurrentResult().isFetching).toBe(false);
    });
    expect(answeredFetches).toBe(1);

    const { result } = renderHook(
      () => useRetryUnansweredTaskPinReading(["epic-a"]),
      {
        wrapper: wrapper(queryClient),
      },
    );

    result.current("epic-a");

    await waitFor(() => {
      expect(unansweredFetches).toBe(2);
    });
    // The answered query never refetched, even though a retry was in flight
    // at the same time.
    expect(answeredFetches).toBe(1);

    stopUnanswered();
    stopAnswered();
  });

  it("keeps one callback as the ids change, and re-asks the read of the epic it is called for", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result, rerender } = renderHook(
      (epicIds: ReadonlyArray<string>) =>
        useRetryUnansweredTaskPinReading(epicIds),
      { initialProps: ["epic-a"], wrapper: wrapper(queryClient) },
    );
    const retry = result.current;

    // "epic-b" opens: its own read settles without resolving it.
    rerender(["epic-a", "epic-b"]);
    expect(result.current).toBe(retry);
    let fetches = 0;
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: openTaskContextReadKey(HOST_ID, USER_ID, "epic-b"),
      queryFn: () => {
        fetches += 1;
        return Promise.resolve(taskContexts({}, undefined));
      },
      staleTime: Infinity,
    });
    const stop = observer.subscribe(() => undefined);
    await waitFor(() => {
      expect(observer.getCurrentResult().isFetching).toBe(false);
    });

    retry("epic-b");

    expect(fetches).toBe(2);
    stop();
  });

  it.each([
    ["task's map key", "epic-a", 0],
    ["a different map key", "first", 1],
  ] as const)(
    "handles a found row under %s with the expected retry behavior",
    async (_label, resultKey, expectedRefetches) => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const answeredKey = openTaskContextReadKey(HOST_ID, USER_ID, "epic-a");
      const recorder = recordPublications(queryClient);
      const read = countedRead<GetTaskContextsResponse>(
        queryClient,
        answeredKey,
        (call) =>
          Promise.resolve(
            taskContexts(
              {
                [call === 1 ? resultKey : "epic-a"]: {
                  status: "found",
                  task: listTaskLight("epic-a", true),
                },
              },
              undefined,
            ),
          ),
        Infinity,
      );
      const { result, unmount } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-a"]),
        { wrapper: wrapper(queryClient) },
      );
      let restoreRefetchSpy = (): void => undefined;
      try {
        await read.sent(1);
        await recorder.published(answeredKey, 1);
        const refetchQueries = vi.spyOn(queryClient, "refetchQueries");
        restoreRefetchSpy = () => refetchQueries.mockRestore();

        act(() => result.current("epic-a"));
        expect(refetchQueries).toHaveBeenCalledTimes(expectedRefetches);
        expect(read.fetches()).toBe(1 + expectedRefetches);

        if (expectedRefetches === 1) {
          await recorder.published(answeredKey, 2);
        }
        expect(read.fetches()).toBe(1 + expectedRefetches);
      } finally {
        restoreRefetchSpy();
        unmount();
        read.stop();
        recorder.unsubscribe();
      }
    },
  );

  it("is a no-op with no signed-in user id", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const refetchSpy = vi.spyOn(queryClient, "refetchQueries");

    const { result } = renderHook(
      () => useRetryUnansweredTaskPinReading(["epic-a"]),
      {
        wrapper: wrapper(queryClient),
      },
    );

    result.current("epic-a");

    expect(refetchSpy).not.toHaveBeenCalled();
  });

  /**
   * A minimal `Omit<ListTasksRequest, "cursor">` for building a pin-reading
   * key. Its content is irrelevant to routing - only the population and the
   * scope (host/user) matter to `pinReadingQueryAsksFor` /
   * `epicPinReadingQueryKeyMatchesScope` - so one fixed shape is reused for
   * every pin-reading key in this describe block.
   */
  const PIN_READING_REQUEST = {
    limit: 1,
    filters: null,
    extensionPhaseVersion: "1",
    extensionEpicVersion: "1",
  };

  function localHomedRow(epicId: string, pinned: boolean): ListTaskLight {
    return { ...listTaskLight(epicId, pinned), home: "local" as const };
  }

  function pinReadingPage(tasks: readonly ListTaskLight[]): ListTasksResponse {
    return { tasks: [...tasks], hasMore: false };
  }

  /**
   * Local-homed routing: a live session's own pin-reading list, not the
   * window's `epic.getTaskContexts` batch, is the authority for a local-homed
   * epic - that batch does not own it and cannot resolve it. These three
   * cases pin the SELECTION between the two sources; each is built so that
   * collapsing the routing back into "check both sources for every epic"
   * (the pre-routing shape) makes it fail.
   */
  describe("routes to exactly one source per epic", () => {
    it("refetches an unanswered LOCAL pin-reading query, and leaves an unanswered getTaskContexts query for the same epic alone", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      // The owning host's pin-reading page for a population that includes
      // "epic-l", settled without a local reading for it.
      const pinReadingKey = queryKeys.cloudEpicPinReading(
        HOST_ID,
        USER_ID,
        PIN_READING_REQUEST,
        ["epic-l"],
      );
      let pinReadingFetches = 0;
      const pinReadingObserver = new QueryObserver<ListTasksResponse>(
        queryClient,
        {
          queryKey: pinReadingKey,
          queryFn: () => {
            pinReadingFetches += 1;
            return Promise.resolve(pinReadingPage([]));
          },
        },
      );
      const stopPinReading = pinReadingObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(pinReadingObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(pinReadingFetches).toBe(1);

      // The window's cloud batch also asks for "epic-l" (the same tab's
      // reading is requested from both places before the routing knows which
      // one owns it) and also settles without answering it. If routing were
      // removed - both sources checked for every epic - this one would also
      // refetch.
      const taskContextsKey = openTaskContextReadKey(
        HOST_ID,
        USER_ID,
        "epic-l",
      );
      let taskContextsFetches = 0;
      const taskContextsObserver = new QueryObserver<GetTaskContextsResponse>(
        queryClient,
        {
          queryKey: taskContextsKey,
          queryFn: () => {
            taskContextsFetches += 1;
            return Promise.resolve(
              taskContexts(
                { missing: { status: "unknown", reason: "transport" } },
                undefined,
              ),
            );
          },
        },
      );
      const stopTaskContexts = taskContextsObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(taskContextsObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(taskContextsFetches).toBe(1);

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-l"]),
        {
          wrapper: wrapper(queryClient),
        },
      );

      result.current("epic-l");

      await waitFor(() => {
        expect(pinReadingFetches).toBe(2);
      });
      // The getTaskContexts query never refetched, even though it also asks
      // for "epic-l" and also lacks an answer for it.
      expect(taskContextsFetches).toBe(1);

      stopPinReading();
      stopTaskContexts();
    });

    it("does not refetch anything once the local pin-reading answers the epic, even with an unanswered getTaskContexts query for it", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      const pinReadingKey = queryKeys.cloudEpicPinReading(
        HOST_ID,
        USER_ID,
        PIN_READING_REQUEST,
        ["epic-l2"],
      );
      let pinReadingFetches = 0;
      const pinReadingObserver = new QueryObserver<ListTasksResponse>(
        queryClient,
        {
          queryKey: pinReadingKey,
          queryFn: () => {
            pinReadingFetches += 1;
            return Promise.resolve(
              pinReadingPage([localHomedRow("epic-l2", true)]),
            );
          },
        },
      );
      const stopPinReading = pinReadingObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(pinReadingObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(pinReadingFetches).toBe(1);

      // Deliberately still unanswered for "epic-l2" - if routing were
      // removed and both sources checked unconditionally, this would
      // refetch even though the epic is local-homed and already known.
      const taskContextsKey = openTaskContextReadKey(
        HOST_ID,
        USER_ID,
        "epic-l2",
      );
      let taskContextsFetches = 0;
      const taskContextsObserver = new QueryObserver<GetTaskContextsResponse>(
        queryClient,
        {
          queryKey: taskContextsKey,
          queryFn: () => {
            taskContextsFetches += 1;
            return Promise.resolve(
              taskContexts(
                { missing: { status: "unknown", reason: "transport" } },
                undefined,
              ),
            );
          },
        },
      );
      const stopTaskContexts = taskContextsObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(taskContextsObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(taskContextsFetches).toBe(1);

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-l2"]),
        {
          wrapper: wrapper(queryClient),
        },
      );

      result.current("epic-l2");

      // Nothing to refetch on either side - give any stray microtask a
      // chance to land, then confirm neither count moved.
      await Promise.resolve();
      await Promise.resolve();
      expect(pinReadingFetches).toBe(1);
      expect(taskContextsFetches).toBe(1);

      stopPinReading();
      stopTaskContexts();
    });

    it("refetches an unanswered CLOUD getTaskContexts query, and leaves an unrelated active pin-reading query alone", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      // "epic-c" is cloud-homed: no pin-reading population anywhere names it.
      const taskContextsKey = openTaskContextReadKey(
        HOST_ID,
        USER_ID,
        "epic-c",
      );
      let taskContextsFetches = 0;
      const taskContextsObserver = new QueryObserver<GetTaskContextsResponse>(
        queryClient,
        {
          queryKey: taskContextsKey,
          queryFn: () => {
            taskContextsFetches += 1;
            return Promise.resolve(
              taskContexts(
                { missing: { status: "unknown", reason: "transport" } },
                undefined,
              ),
            );
          },
        },
      );
      const stopTaskContexts = taskContextsObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(taskContextsObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(taskContextsFetches).toBe(1);

      // An unrelated LOCAL epic's pin-reading query, also unanswered - present
      // only to prove the cloud retry does not sweep it up. If the routing
      // predicate dropped its per-epic population check, this would refetch
      // too.
      const pinReadingKey = queryKeys.cloudEpicPinReading(
        HOST_ID,
        USER_ID,
        PIN_READING_REQUEST,
        ["epic-other"],
      );
      let pinReadingFetches = 0;
      const pinReadingObserver = new QueryObserver<ListTasksResponse>(
        queryClient,
        {
          queryKey: pinReadingKey,
          queryFn: () => {
            pinReadingFetches += 1;
            return Promise.resolve(pinReadingPage([]));
          },
        },
      );
      const stopPinReading = pinReadingObserver.subscribe(() => undefined);
      await waitFor(() => {
        expect(pinReadingObserver.getCurrentResult().isFetching).toBe(false);
      });
      expect(pinReadingFetches).toBe(1);

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-c"]),
        {
          wrapper: wrapper(queryClient),
        },
      );

      result.current("epic-c");

      await waitFor(() => {
        expect(taskContextsFetches).toBe(2);
      });
      // The unrelated pin-reading query never refetched.
      expect(pinReadingFetches).toBe(1);

      stopTaskContexts();
      stopPinReading();
    });
  });

  /**
   * The presentation read is one query per host, account and task, with a key
   * of its own. A retry for the tab strip's row must not re-spend another
   * surface's lookup that asks for the same id - not a wider title batch, and
   * not even a lookup of exactly this one task, which has the same ids but is
   * a different read with a different freshness contract.
   */
  describe("matches the presentation read of the task exactly", () => {
    /** An observer whose read settles without resolving anything. */
    async function settleUnanswered(
      queryClient: QueryClient,
      queryKey: readonly unknown[],
    ) {
      const state = { fetches: 0 };
      const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
        queryKey,
        queryFn: () => {
          state.fetches += 1;
          return Promise.resolve(
            taskContexts(
              { missing: { status: "unknown", reason: "transport" } },
              undefined,
            ),
          );
        },
      });
      const stop = observer.subscribe(() => undefined);
      await waitFor(() => {
        expect(observer.getCurrentResult().isFetching).toBe(false);
      });
      expect(state.fetches).toBe(1);
      return { state, stop };
    }

    it("refetches the task's own presentation read and leaves other surfaces' lookups of it alone", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const own = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-x"),
      );
      // A title lookup of EXACTLY this task: the same ids as the presentation
      // read, and unanswered for it too.
      const titleOfOne = await settleUnanswered(
        queryClient,
        hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, ["epic-x"]),
      );
      // A wider surface's lookup that merely contains it.
      const wider = await settleUnanswered(
        queryClient,
        hostQueryKeys.epicTaskContexts(HOST_ID, USER_ID, [
          "epic-other",
          "epic-x",
        ]),
      );
      // The presentation read of ANOTHER task, also unanswered.
      const sibling = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-y"),
      );

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-x", "epic-y"]),
        { wrapper: wrapper(queryClient) },
      );

      result.current("epic-x");

      await waitFor(() => {
        expect(own.state.fetches).toBe(2);
      });
      expect(titleOfOne.state.fetches).toBe(1);
      expect(wider.state.fetches).toBe(1);
      expect(sibling.state.fetches).toBe(1);

      own.stop();
      titleOfOne.stop();
      wider.stop();
      sibling.stop();
    });

    it("re-asks the one task it is called for, not the other unanswered tasks of the strip", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const first = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-a"),
      );
      const second = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-b"),
      );

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-a", "epic-b"]),
        { wrapper: wrapper(queryClient) },
      );

      result.current("epic-b");

      await waitFor(() => {
        expect(second.state.fetches).toBe(2);
      });
      expect(first.state.fetches).toBe(1);

      first.stop();
      second.stop();
    });

    it("leaves the same task's read on another host or account alone", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const own = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-x"),
      );
      const otherHost = await settleUnanswered(
        queryClient,
        openTaskContextReadKey("host-elsewhere", USER_ID, "epic-x"),
      );
      const otherAccount = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, "user-elsewhere", "epic-x"),
      );

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-x"]),
        { wrapper: wrapper(queryClient) },
      );

      result.current("epic-x");

      await waitFor(() => {
        expect(own.state.fetches).toBe(2);
      });
      expect(otherHost.state.fetches).toBe(1);
      expect(otherAccount.state.fetches).toBe(1);

      own.stop();
      otherHost.stop();
      otherAccount.stop();
    });

    it("re-asks nothing when the window has no host runtime", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const own = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-x"),
      );
      readiness.hostId = null;

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-x"]),
        { wrapper: wrapper(queryClient) },
      );

      result.current("epic-x");

      // Whatever the call asked of the cache, nothing was started by it.
      expect(queryClient.isFetching()).toBe(0);
      expect(own.state.fetches).toBe(1);

      own.stop();
    });

    it("sends a local-homed epic to its owning host's list and a cloud one to its own presentation read", async () => {
      useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      // epic-x is local-homed: its owning host's pin-reading list has it, and
      // the window's presentation read of it is unanswered too.
      const ownerList = await (async () => {
        const state = { fetches: 0 };
        const observer = new QueryObserver<ListTasksResponse>(queryClient, {
          queryKey: queryKeys.cloudEpicPinReading(
            HOST_ID,
            USER_ID,
            PIN_READING_REQUEST,
            ["epic-x"],
          ),
          queryFn: () => {
            state.fetches += 1;
            return Promise.resolve(pinReadingPage([]));
          },
        });
        const stop = observer.subscribe(() => undefined);
        await waitFor(() => {
          expect(observer.getCurrentResult().isFetching).toBe(false);
        });
        return { state, stop };
      })();
      const presentation = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-x"),
      );
      // epic-cloud is cloud-homed: only its presentation read exists.
      const cloudPresentation = await settleUnanswered(
        queryClient,
        openTaskContextReadKey(HOST_ID, USER_ID, "epic-cloud"),
      );

      const { result } = renderHook(
        () => useRetryUnansweredTaskPinReading(["epic-x", "epic-cloud"]),
        { wrapper: wrapper(queryClient) },
      );

      // The local-homed row is re-asked at its owner and nowhere else.
      result.current("epic-x");
      await waitFor(() => {
        expect(ownerList.state.fetches).toBe(2);
      });
      expect(presentation.state.fetches).toBe(1);
      expect(cloudPresentation.state.fetches).toBe(1);

      // The cloud row is re-asked through its own presentation read, and the
      // owner's list is not spent on it.
      result.current("epic-cloud");
      await waitFor(() => {
        expect(cloudPresentation.state.fetches).toBe(2);
      });
      expect(ownerList.state.fetches).toBe(2);
      expect(presentation.state.fetches).toBe(1);

      ownerList.stop();
      presentation.stop();
      cloudPresentation.stop();
    });
  });
});

import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  QueryClient,
  QueryObserver,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import {
  checkFirstPageCommit,
  commitFirstPageFacets,
  holdFirstPage,
  observeFirstPage,
  requestedFirstPage,
  trackFirstPageRead,
  type RefreshReason,
} from "../first-page-refresh";
import {
  answerReplacing,
  beginFacetRead,
  type FacetRead,
  type UnaskedReader,
} from "../unasked-first-page-read";

const IDENTITY = "pool|person|recent";
const KEY = ["first-page-refresh"];

// The first seeds start with the review traces. Continue each from its
// resulting state and generate the other traces entirely from enabled steps.
const rows = ["tick", "success"] as const;
const replacePicker = [...rows, "picker", "save"] as const;
const replaceFallback = [...rows, "save", "picker", "fail", "save"] as const;
const offline = [
  ["filters", "local", "filters", "success"],
  ["save", "filters", "local", "local", "tick", "success"],
  ["filters", "local", "save", "local", "fail"],
] as const;
const schedules = [
  ...offline,
  [...replacePicker, "filters", "history", "fail", "late", "success"],
  [...replaceFallback, "history", "fail", "late", "success"],
  [
    ...replacePicker,
    "picker",
    "picker",
    "history",
    "cancel",
    "late",
    "success",
  ],
  [
    ...replaceFallback,
    "picker",
    "picker",
    "history",
    "cancel",
    "late",
    "success",
  ],
  [...rows, "cursor", "picker", "save", "cursor", "history", "fail", "fail"],
  [
    "selection",
    "filters",
    "selection",
    "selection",
    "success",
    "selection",
    "success",
  ],
  [...rows, "cursor", "picker", "history", "cursor", "success"],
] as const;
type Step = (typeof schedules)[number][number];
type Read = {
  reader: UnaskedReader;
  reply: PromiseWithResolvers<ListTasksResponse>;
  answer?: ListTasksResponse;
  done?: Promise<unknown>;
  facets?: FacetRead;
  cursorVersion: number;
};

function page(local: boolean): ListTasksResponse {
  return {
    tasks: [],
    hasMore: false,
    completeness: {
      cloudPage: local ? "unavailable" : "settled",
      facets: local ? "partial" : "server",
      localRows: "none",
      sort: local ? "loaded-union" : "server",
    },
  };
}

// Drive the real Query retryer, cancellation, cache writes and observer wakes.
// The oracle below keeps its own debt from UI events and accepted answers.
// It never calls requestedFirstPage to poll for or repair missing work.
function scenario(initiallyOffline: boolean) {
  const client = new QueryClient();
  const cache = client.getQueryCache();
  client.setQueryData(KEY, page(initiallyOffline));
  const seeded = cache.find({ queryKey: KEY, exact: true });
  if (!seeded) throw new Error("Missing seeded query");
  const query = seeded;
  const late: Read[] = [];
  let active: Read | undefined;
  let selection: (() => void) | undefined;
  let cursor: (() => void) | undefined;
  let cursorVersion = 0;
  let fallbacks = 0;
  let owed = false;
  let terminal = false;
  let carried = false;
  let local = initiallyOffline;
  let externalEvents = 0;
  let lastFallbackEvent = 0;

  const fetchPage = ({ signal }: QueryFunctionContext) => {
    const read = active;
    if (!read) throw new Error("No pending reply");
    trackFirstPageRead(cache, query, read.reader);
    read.facets = beginFacetRead(query, undefined);
    if (read.reader === "tick") read.facets.mode = "rows";
    const held = client.getQueryData<ListTasksResponse>(KEY);
    if (!held) throw new Error("Missing held page");
    return answerReplacing(held, read.reply.promise, {
      signal,
      isStale: () => query.state.isInvalidated,
    });
  };
  const observer = new QueryObserver(client, {
    queryKey: KEY,
    enabled: false,
    retry: false,
    gcTime: Infinity,
    queryFn: fetchPage,
    structuralSharing: (_, value) => {
      if (!active?.facets) throw new Error("Unexpected cache write");
      checkFirstPageCommit(
        IDENTITY,
        query,
        active.reader !== "activity" && cursorVersion !== active.cursorVersion,
      );
      if (!active.answer || active.answer !== value)
        throw new Error("Stale commit");
      commitFirstPageFacets(
        query,
        active.facets,
        active.answer.completeness?.cloudPage,
      );
      return value;
    },
  });
  const stop = observer.subscribe(() => undefined);

  function start(reader: UnaskedReader) {
    if (reader === "list") {
      if (!owed || cursor || selection || (active && active.reader !== "tick"))
        throw new Error("Unnecessary or blocked fallback");
      if (lastFallbackEvent === externalEvents)
        throw new Error("Fallback without a new external event");
      lastFallbackEvent = externalEvents;
      fallbacks++;
    }
    if (active) late.push(active);
    active = {
      reader,
      reply: Promise.withResolvers<ListTasksResponse>(),
      cursorVersion,
    };
    active.done = observer.refetch({ cancelRefetch: true });
  }

  function request(reason: RefreshReason, age: number) {
    const reader = requestedFirstPage(IDENTITY, query, reason, age);
    if (reader) start(reader);
  }

  function mount() {
    return observeFirstPage(IDENTITY, () => {
      if (selection || cursor) throw new Error("Wake during hold");
      request("resume", 0);
    });
  }
  let history: (() => void) | undefined = mount();
  let picker: (() => void) | undefined;

  function togglePane(step: "picker" | "history" | "filters") {
    if (step === "history") {
      if (history) {
        history();
        history = undefined;
        selection?.();
        selection = undefined;
      } else {
        history = mount();
        request("list", Infinity);
      }
      return;
    }
    if (step === "picker" && picker) {
      picker();
      picker = undefined;
      return;
    }
    if (step === "picker") picker = mount();
    if (step === "filters" || carried || active?.reader === "tick") {
      owed = true;
      terminal = false;
    }
    request("filters", step === "filters" ? 0 : Infinity);
  }

  async function settle(step: "success" | "local" | "fail" | "cancel") {
    const read = active;
    if (!read?.done) throw new Error("Nothing to settle");
    let expected = query.state.data;
    if (step === "cancel") {
      late.push(read);
      await client.cancelQueries({ queryKey: KEY });
    } else if (step === "fail" || (step === "local" && !local)) {
      // A poorer answer over settled rows is rejected by answerReplacing.
      terminal = read.reader === "list";
      if (step === "fail") read.reply.reject(new Error("Read failed"));
      else read.reply.resolve(page(true));
    } else {
      read.answer = page(step === "local");
      const blocked =
        selection ||
        (read.reader !== "activity" && read.cursorVersion !== cursorVersion);
      if (blocked) {
        if (selection || cursor) owed = true;
      } else {
        expected = read.answer;
        local = step === "local";
        carried = read.reader === "tick";
        if (!carried && !local) owed = false;
        terminal = local && read.reader === "list";
      }
      read.reply.resolve(read.answer);
    }
    await read.done;
    expect(query.state.data).toBe(expected);
    active = undefined;
  }

  function choices(): Step[] {
    const events: Step[] = ["history", "picker"];
    if (history || picker) events.push("filters");
    if (history) events.push("save", "selection");
    if (cursor || history) events.push("cursor");
    if (history && !active && !cursor && !selection && (!local || owed))
      events.push("tick");
    if (active) events.push("success", "local", "fail", "cancel");
    if (late.length) events.push("late");
    return events;
  }

  async function act(step: Step) {
    switch (step) {
      case "cursor":
        if (cursor) {
          cursor();
          cursor = undefined;
        } else {
          cursorVersion++;
          cursor = holdFirstPage(IDENTITY, "cursor");
        }
        break;
      case "selection":
        if (selection) {
          selection();
          selection = undefined;
        } else selection = holdFirstPage(IDENTITY, "selection");
        break;
      case "tick":
        terminal = false;
        request("tick", 0);
        break;
      case "save":
        terminal = false;
        start("activity");
        break;
      case "late": {
        const stale = late.shift();
        if (!stale) throw new Error("No superseded read");
        const before = query.state.data;
        stale.reply.resolve(page(false));
        await stale.reply.promise;
        expect(query.state.data).toBe(before);
        break;
      }
      case "local":
      case "success":
      case "fail":
      case "cancel":
        await settle(step);
        break;
      default:
        togglePane(step);
    }
  }

  return {
    choices,
    async step(event: Step) {
      // Only outside actions (including an explicit client.cancelQueries)
      // can start a new interval. Answers, errors and late replies cannot.
      if (!["success", "local", "fail", "late"].includes(event))
        externalEvents++;
      await act(event);
      // Only the release queue is virtual. The transport, real query and
      // observer refetch settle above before the queued wakes run.
      vi.runAllTicks();
      if (fallbacks > externalEvents) throw new Error("Too many fallbacks");
      if (terminal && active) throw new Error("Failed fallback retried itself");
      if (owed && (history || picker) && !selection && !cursor && !terminal) {
        if (
          !active ||
          active.reader === "tick" ||
          query.state.fetchStatus !== "fetching"
        )
          throw new Error("Unserved count demand");
      }
    },
    async close() {
      history?.();
      picker?.();
      selection?.();
      cursor?.();
      await client.cancelQueries({ queryKey: KEY });
      for (const read of late) read.reply.resolve(page(false));
      active?.reply.resolve(page(false));
      await Promise.all([...late.map((read) => read.done), active?.done]);
      vi.runAllTicks();
      stop();
      client.clear();
    },
  };
}

it("serves outstanding counts across 256 seeded sequences of 24 events", async () => {
  vi.useFakeTimers({ toFake: ["queueMicrotask"] });
  try {
    for (let seed = 1; seed <= 256; seed++) {
      const run = scenario(
        seed <= offline.length || (seed > schedules.length && seed % 2 === 0),
      );
      const trace: Step[] = [];
      let random = seed;
      try {
        for (let i = 0; i < 24; i++) {
          random = (random * 1_664_525 + 1_013_904_223) >>> 0;
          const choices = run.choices();
          const event =
            schedules[seed - 1]?.[i] ??
            choices[Math.floor((random / 2 ** 32) * choices.length)];
          trace.push(event);
          await run.step(event);
        }
      } catch (cause) {
        throw new Error(`seed ${seed}: ${trace.join(" ")}`, { cause });
      } finally {
        await run.close();
      }
    }
  } finally {
    vi.useRealTimers();
  }
});

import { test, expect, type Page } from "@playwright/test";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { open, push, read, type Paint } from "./support/record-paint";
import { nextFrames } from "./support/fixtures";
import { message, type Wire } from "./support/record-stream";

type Pane = "focused" | "detailed";
type Port = "primary" | "beside";
declare global {
  interface Window {
    __independentViews: () => boolean;
  }
}

function prompt(id: string) {
  const { message: body, sender } = message(id, "Next prompt", 120);
  return {
    kind: "prompt",
    queueItemId: "q-" + id,
    messageId: id,
    message: body,
    sender,
    settings: {
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      agentMode: "regular",
      permissionMode: "supervised",
      profileId: null,
      serviceTier: null,
      reasoningEffort: null,
      ultracode: false,
    },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 120,
    updatedAt: 120,
  };
}
function manifest(id: string, ordinal: number) {
  return {
    turnId: "m/" + id,
    state: "present",
    terminal: true,
    order: [{ kind: "message", id, tag: "10" }],
    placement: {
      epoch: 1,
      indexRevision: 1,
      afterRowId: null,
      rows: [{ rowId: id, ordinal, hidden: false, context: {} }],
    },
  };
}
async function subscribe(
  page: Page,
  port: Port,
  view: Pane,
  { items, queued }: { items: object[]; queued: boolean },
) {
  const first = message("first", "Start here", 100);
  await page.evaluate(
    ({ port, first, items, queued, rule, firstTurn }) => {
      const stream = port === "primary" ? window.__recordHost : window.__beside;
      stream.subscribe();
      const { entries, tail } = stream.publication([first], null);
      const snapshot = {
        ...stream.opening,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        transcriptEpoch: 1,
        recordIndexRevision: 1,
        activeTurn: null,
        sendWouldQueue: queued,
        runStatus: "idle",
        rowCount: entries.length,
        queue: { status: items.length ? "running" : "idle", items },
        ...(rule ? { focusedIndex: { ruleVersion: rule } } : {}),
        turns: [firstTurn],
        liveTurnIds: [],
        tail: {
          ...tail,
          recordTags: { messages: { first: "10" }, events: {} },
        },
      };
      stream.deliver({ kind: "snapshot", snapshot });
      stream.deliver({
        kind: "skeletonChunk",
        chunk: {
          epoch: 1,
          recordIndexRevision: 1,
          fromOrdinal: 0,
          entries,
          isFinal: true,
        },
      });
    },
    {
      port,
      first,
      items,
      queued,
      rule: view === "focused" ? BOTS_VIEW_RULE_VERSION : null,
      firstTurn: manifest("first", 0),
    },
  );
  await nextFrames(page, 5);
}
/** `published` names the panes whose transcript has a row for the message. */
function visible(
  frame: Paint,
  queued: boolean,
  published: ReadonlySet<Pane>,
): boolean {
  return (["focused", "detailed"] as const).every((pane) => {
    const rows = frame.rows.filter(
      (r) => r.pane === pane && r.id !== "assistant:live",
    );
    // A waiting item is in the Message queue until it has a transcript row.
    if (queued && !published.has(pane))
      return (
        rows.length === 1 &&
        rows[0].id === "first" &&
        rows[0].text.includes("Start here") &&
        !rows[0].text.includes("Next prompt")
      );
    return (
      rows.length === 2 &&
      rows[0].text.includes("Start here") &&
      rows[1].text.split("Next prompt").length === 2 &&
      rows[1].top >= rows[0].bottom - 1
    );
  });
}

for (const first of ["focused", "detailed"] as const)
  for (const queued of [false, true])
    for (const acceptedFirst of [false, true])
      for (const reconnect of [false, true]) {
        test(
          [
            first,
            queued ? "queued" : "direct",
            acceptedFirst ? "accepted first" : "turn first",
            reconnect ? "reconnect" : "connected",
          ].join(" "),
          async ({ page }, info) => {
            await open(page, first, false, { paired: true });
            const second = first === "focused" ? "detailed" : "focused";
            await subscribe(page, "primary", first, { queued, items: [] });
            await page.waitForFunction(() => Object.hasOwn(window, "__beside"));
            await subscribe(page, "beside", second, { queued, items: [] });
            await page.waitForFunction(() => window.__independentViews());
            const id = await page.evaluate(() => {
              window.__recordPaint.phase = "press";
              return window.__recordHost.send("Next prompt");
            });
            await nextFrames(page, 5);
            const items = queued ? [prompt(id)] : [];
            if (queued)
              await push(page, "queued", [
                { kind: "queueChanged", queue: { status: "running", items } },
              ]);
            await push(page, "waiting", []);
            const saved = message(id, "Next prompt", 120);
            const turn: Wire = {
              kind: "turn",
              answer: null,
              turns: [manifest(id, 1)],
              bodies: {
                messages: [saved],
                events: [],
                recordTags: { messages: { [id]: "10" }, events: {} },
              },
            };
            const accepted: Wire = { kind: "messageAccepted", message: saved };
            await push(page, "first", [acceptedFirst ? accepted : turn]);
            if (reconnect) {
              await page.evaluate(() => window.__beside.disconnect());
              await push(page, "disconnect", []);
              await subscribe(page, "beside", second, { queued, items });
            }
            await push(page, "second", [acceptedFirst ? turn : accepted]);
            if (queued)
              await push(page, "drained", [
                { kind: "queueChanged", queue: { status: "idle", items: [] } },
              ]);
            await page.evaluate((frame) => {
              window.__recordPaint.phase = "both";
              window.__beside.deliver(frame);
            }, turn);
            const inFirstPane = new Set([
              "second",
              "drained",
              "both",
              "broken",
            ]);
            if (!acceptedFirst) {
              inFirstPane.add("first");
              inFirstPane.add("disconnect");
            }
            // `read` breaks a row on purpose after both panes have it.
            const inSecondPane = new Set(["both", "broken"]);
            const publishedIn = (phase: string): ReadonlySet<Pane> => {
              const panes = new Set<Pane>();
              if (inFirstPane.has(phase)) panes.add(first);
              if (inSecondPane.has(phase)) panes.add(second);
              return panes;
            };
            const valid = (frame: Paint) =>
              visible(frame, queued, publishedIn(frame.phase));
            const frames = await read(page, info, valid, "Next prompt");
            const from = frames.findIndex((f) => f.phase === "press");
            expect(from).toBeGreaterThanOrEqual(0);
            expect(frames.slice(from).find((f) => !valid(f))).toBeUndefined();
          },
        );
      }

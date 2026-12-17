import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import {
  CourierBotDoingContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import type { CourierBotDoing } from "@/components/courier/courier-bot-doing";
import type { CourierWorker } from "@/components/courier/courier-worker-lists";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { mountFixturePage } from "./chat-tree-fixture-session";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  messengerFactory,
  queryClient,
  runnerHost,
  seedWorkingLine,
  SESSION,
} from "./courier-working-line-seed";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE WORKER LISTS ABOVE A BOT'S MESSAGE BOX, in real Chrome.
 *
 * The real `CourierWorkingLine` over a working list of six workers (Claude,
 * Codex, a harness this app does not draw, and none) and a failed list of
 * four, with titles from two letters to exactly 120, and states from a short
 * line the host reports to one of about 150 characters, and waiting.
 *
 * - `list`: `working` or `failed`, the list that starts open;
 * - `theme`: `light` or `dark`;
 * - `tile`: a width in pixels for the row the line sits in (a narrow tile);
 *   absent, the row takes the page;
 * - `root`: the page's text size in pixels, set on the root element as the
 *   app's text-size setting does; absent, 15, the app's default;
 * - `stops=all`: the working list is six workers that ALL have a Stop, each
 *   with a short one-line title and a short one-line state;
 * - `rows=11`: the working list is eleven workers whose titles run 20, 60 and
 *   120 characters in turn and whose states cycle through "Working" (no line
 *   from the host), "Running in the background" and a 60-character line;
 * - `doing`: the bot's own step (a `CourierBotDoing`); `waiting=1` ends its
 *   turn so the line says it waits on its workers.
 *
 * `window.__setWorkerDoing(id, line)` changes the line the host reports for
 * one worker (`null`: none) while the page is open.
 */
const QUERY = new URLSearchParams(window.location.search);

declare global {
  interface Window {
    __setWorkerDoing(workerId: string, line: string | null): void;
  }
}

// Exactly 120 characters, wide ones: one line, cut wherever it runs out of room.
const LONG_TITLE =
  "MIGRATE THE BILLING SERVICE TO THE NEW LEDGER SCHEMA AND BACKFILL EVERY HISTORICAL INVOICE BEFORE MONTH-END CLOSE MMMMMM";
const DOING_SHORT = "Reading files";
const DOING_LONG =
  "Running the full integration suite against the staging database and waiting for the nightly migration job to finish before it checks the results";

/** A worker with no activity is a failed one. */
function worker(
  id: string,
  title: string,
  harnessId: string | null,
  activity: CourierWorker["activity"],
): CourierWorker {
  return {
    id,
    title,
    hostId: HOST_ID,
    updatedAt: 1,
    harnessId,
    pendingMove: false,
    activity,
    failed: activity === null,
  };
}

const SIX_WORKING: ReadonlyArray<CourierWorker> = [
  worker("wla-1", LONG_TITLE, "claude", "working"),
  worker("wla-2", "Fix", "codex", "working"),
  worker(
    "wla-3",
    "Write the release notes for the spring update",
    null,
    "working",
  ),
  worker("wla-4", "Check the mobile layout", "no-such-harness", "working"),
  worker(
    "wla-5",
    "Wait for the deploy to finish and tell me",
    "claude",
    "waiting",
  ),
  worker("wla-6", "Watch the build", "codex", "waiting"),
];

const FAILED: ReadonlyArray<CourierWorker> = [
  worker("wla-f1", LONG_TITLE, "claude", null),
  worker("wla-f2", "Ok", "codex", null),
  worker(
    "wla-f3",
    "Rebuild the search index after the schema change",
    null,
    null,
  ),
  worker("wla-f4", "Try the other approach", "no-such-harness", null),
];

const FILLER =
  "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ";
const ELEVEN_DOING = [
  null,
  "Running in the background",
  "Running the full test suite for the billing package and mock",
] as const;

function filled(index: number, length: number): string {
  const text = `${String(index + 1)} ${FILLER}`.slice(0, length);
  return text.endsWith(" ") ? `${text.slice(0, -1)}x` : text;
}

const ELEVEN_HARNESSES = ["claude", "codex", null, "no-such-harness"] as const;
const ELEVEN: ReadonlyArray<CourierWorker> = Array.from(
  { length: 11 },
  (_, index) =>
    worker(
      `wla-e${String(index)}`,
      filled(index, [20, 60, 120][index % 3] ?? 20),
      ELEVEN_HARNESSES[index % 4] ?? null,
      "working",
    ),
);

const BIG = QUERY.get("rows") === "11";
const ALL_STOPS = QUERY.get("stops") === "all";
const SHORT_NAMES = ["Build", "Lint", "Docs", "Tests", "Deploy", "Seed"];
const SHORT_HARNESSES = ["claude", "codex", null, "claude", "codex", null];
const SHORT: ReadonlyArray<CourierWorker> = SHORT_NAMES.map((name, index) =>
  worker(
    `wla-s${String(index)}`,
    name,
    SHORT_HARNESSES[index] ?? null,
    "working",
  ),
);
/** The workers the page draws, and which of them work, stop and say what. */
interface FixtureLists {
  readonly working: ReadonlyArray<CourierWorker>;
  readonly stoppable: ReadonlyArray<string>;
  readonly workingIds: ReadonlyArray<string>;
  readonly doingById: ReadonlyArray<readonly [string, string]>;
}

function fixtureLists(): FixtureLists {
  if (BIG) {
    return {
      working: ELEVEN,
      stoppable: ELEVEN.filter((_, index) => index % 2 === 0).map((w) => w.id),
      workingIds: ELEVEN.map((w) => w.id),
      doingById: ELEVEN.flatMap((w, index) => {
        const line = ELEVEN_DOING[index % 3];
        return line === null ? [] : [[w.id, line] as const];
      }),
    };
  }
  if (ALL_STOPS) {
    return {
      working: SHORT,
      stoppable: SHORT.map((w) => w.id),
      workingIds: SHORT.map((w) => w.id),
      doingById: SHORT.flatMap((w, index) =>
        index % 2 === 0 ? [[w.id, "Reading files"] as const] : [],
      ),
    };
  }
  return {
    working: SIX_WORKING,
    stoppable: ["wla-1", "wla-2", "wla-4"],
    workingIds: ["wla-1", "wla-2", "wla-3", "wla-4"],
    doingById: [
      ["wla-1", DOING_SHORT],
      ["wla-2", DOING_LONG],
      ["wla-3", "Editing files"],
    ],
  };
}

const {
  working: WORKING,
  stoppable: STOPPABLE,
  workingIds: WORKING_IDS,
  doingById: DOING_BY_ID,
} = fixtureLists();

seedWorkingLine(DOING_SHORT);
useAgentActivityStore.setState({
  byHost: new Map([
    [
      HOST_ID,
      {
        servedBy: "local",
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            EPIC_ID,
            {
              ...EMPTY_EPIC_AGENT_ACTIVITY,
              working: new Set(WORKING_IDS),
              doing: new Map(DOING_BY_ID),
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      },
    ],
  ]),
});

window.__setWorkerDoing = (workerId, line) => {
  useAgentActivityStore.setState((previous) => {
    const host = previous.byHost.get(HOST_ID);
    const epic = host?.byEpic.get(EPIC_ID);
    if (host === undefined || epic === undefined) {
      throw new Error("worker activity fixture is not seeded");
    }
    const doing = new Map(epic.doing);
    if (line === null) doing.delete(workerId);
    else doing.set(workerId, line);
    const byEpic = new Map(host.byEpic);
    byEpic.set(EPIC_ID, { ...epic, doing });
    const byHost = new Map(previous.byHost);
    byHost.set(HOST_ID, { ...host, byEpic });
    return { ...previous, byHost };
  });
};

// The app's default text size unless the page is given another, written to
// the root element as the app's text-size setting does.
const ROOT = Number(QUERY.get("root") ?? "15");
document.documentElement.style.fontSize = `${String(ROOT)}px`;
const LIST = QUERY.get("list") === "failed" ? "failed" : "working";
setWorkerListOpen(EPIC_ID, BOT_ID, LIST);
const THEME = QUERY.get("theme");
if (THEME === "light" || THEME === "dark") {
  useSettingsStore.getState().setTheme(THEME);
}
const TILE = Number(QUERY.get("tile") ?? "0");
const DOING = (QUERY.get("doing") ?? "thinking") as CourierBotDoing;
const BOT_WORKS = QUERY.get("waiting") !== "1";

export function WorkerListAlignmentFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <TabHostContext value={HOST_ID}>
          <div className="flex h-safe-dvh w-full flex-col justify-end bg-canvas text-foreground">
            <div
              data-testid="wla-tile"
              className="flex flex-wrap items-center gap-1 px-2 pb-2"
              style={TILE > 0 ? { width: `${String(TILE)}px` } : undefined}
            >
              <CourierWorkingContext value={BOT_WORKS}>
                <CourierBotDoingContext value={DOING}>
                  <CourierWorkingLine
                    epicId={EPIC_ID}
                    chatId={BOT_ID}
                    self={{
                      id: BOT_ID,
                      title: "Bot",
                      activity: BOT_WORKS ? "turn" : false,
                      hostId: HOST_ID,
                    }}
                    working={BOT_WORKS}
                    stepShown
                    stopTargets={STOPPABLE.map((id) => ({
                      id,
                      title: id,
                      activity: "turn",
                      hostId: HOST_ID,
                    }))}
                    workers={{ working: WORKING, failed: FAILED }}
                  />
                </CourierBotDoingContext>
              </CourierWorkingContext>
            </div>
          </div>
        </TabHostContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <WorkerListAlignmentFixture />);

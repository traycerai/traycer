import { useEffect, useState, type ReactElement } from "react";
import { toast } from "sonner";
import type {
  TaskMove,
  TaskMovePlan,
} from "@traycer/protocol/host/epic/task-move-cloud";
import {
  TaskMoveFinalView,
  TaskMoveHiddenBarView,
  TaskMoveMovingView,
  TaskMoveSurfaceLayer,
} from "@/components/task-move/task-move-moving";
import { Toaster } from "@/components/ui/sonner";
import {
  buildTaskMoveAcceptModel,
  buildTaskMoveFinalModel,
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveHiddenLine,
  taskMoveRequestLine,
  taskMoveSlowLines,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import { createRoot } from "react-dom/client";
import { Dialog } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  TaskMoveChangeView,
  TaskMoveDialogContent,
  TaskMoveOverviewView,
} from "@/components/task-move/task-move-views";
import {
  TaskMoveAcceptView,
  TaskMoveRequestBarView,
  TaskMoveRequestPickerView,
} from "@/components/task-move/task-move-request";
import {
  buildMoveOverview,
  folderKeyOf,
  INITIAL_MOVE_CHOICES,
  taskMoveRequestRefusalSentence,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-overview";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK MOVE DIALOG, ONE STATE PER PAGE, from sample facts run through
 * the real `buildMoveOverview`. `?state=` is `checking`, `choices` (two
 * left), `clean`, `blocker`, `copied` (a folder with no remote copied),
 * `change`,
 * `outdated` or `limits` (unpushed work the package cannot carry all of); after the start, over a sample task,
 * `moving`, `stop` (a busy agent), `problem` (a folder that failed),
 * `undoing`, `undo-long` (the undo is taking long), `stuck` (agents still
 * being saved after two minutes), `finish-long` (every agent arrived, the
 * move not finished after two minutes), `hidden`, `finishing` (after the owner changed), `done`, `done-paused` (Slack
 * threads and a Jira issue it paused), `cancelled`, and `walk` (overview,
 * Move, the move running, done). A team's
 * task: `person` (an Admin picks a member), `waiting` (the request's line on
 * the task), `accept` (the member opens it), `request-ended` (it ended while
 * open), `to-person` (their overview)
 * `team-source` (to another team, a member's computer out of reach) and
 * `sub-agents` (a shared agent's private sub-agent comes along),
 * `not-brought` (a folder on a member's own computer stays) and
 * `person-repos` (the member's computer must already have the repos).
 * The two notices are in `task-move-notices`. `?theme=dark`
 * draws it dark. `browser-tests/task-move-dialog.spec.ts` checks Move against the
 * answers left and keeps a picture of each state.
 */
const params = new URLSearchParams(window.location.search);
const THEME = params.get("theme");
if (THEME === "dark" || THEME === "light") {
  useSettingsStore.getState().setTheme(THEME);
}
const STATE = params.get("state") ?? "choices";

const LAPTOP = "host-laptop";
const MINI = "host-mini";
const NOTES_KEY = folderKeyOf(LAPTOP, "/Users/anurag/code/latency-notes");

const BLOCKING_CHATS: Partial<
  Record<string, NonNullable<MoveInputs["preview"]>["blockingChats"]>
> = {
  blocker: [{ chatId: "a2", reason: "too-large", historyBytes: 214_000_000 }],
};

const INPUTS: MoveInputs = {
  direction: "personal-to-team",
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "a1",
      title: "Find the p99 regression",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
    },
    {
      chatId: "a2",
      title: "Bisect checkout-api deploys",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
    },
    {
      chatId: "a3",
      title: "Add tracing to the cart call",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
    },
    {
      chatId: "a4",
      title: "Write the incident summary",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "codex",
      parentChatId: null,
    },
    {
      chatId: "a5",
      title: "Compare pool sizes",
      hostId: MINI,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
    },
    {
      chatId: "a7",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: "claude-code",
      parentChatId: null,
    },
    {
      chatId: "a8",
      title: "Draft reply to Priya",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: "claude-code",
      parentChatId: null,
    },
  ],
  sources: [
    {
      hostId: LAPTOP,
      label: "Anurag’s MacBook Pro",
      state: "ok",
      facts: {
        chats: [
          {
            chatId: "a1",
            busy: false,
            folderPaths: ["/Users/anurag/code/checkout-api"],
          },
          {
            chatId: "a2",
            busy: false,
            folderPaths: ["/Users/anurag/code/checkout-api"],
          },
          { chatId: "a3", busy: true, folderPaths: ["/Users/anurag/code/web"] },
          {
            chatId: "a4",
            busy: false,
            folderPaths: ["/Users/anurag/code/latency-notes"],
          },
          {
            chatId: "a7",
            busy: false,
            folderPaths: ["/Users/anurag/code/checkout-api"],
          },
          { chatId: "a8", busy: false, folderPaths: [] },
        ],
        folders: [
          {
            folderPath: "/Users/anurag/code/checkout-api",
            workspacePath: "/Users/anurag/code/checkout-api",
            repo: { owner: "acme", repo: "checkout-api" },
            branch: "fix/p99-latency",
            unpushedCommits: 3,
            editedFiles: 4,
            newFiles: 2,
            limits: STATE === "limits" ? ["stashes", "lfs"] : [],
          },
          {
            folderPath: "/Users/anurag/code/web",
            workspacePath: "/Users/anurag/code/web",
            repo: { owner: "acme", repo: "web" },
            branch: "main",
            unpushedCommits: 0,
            editedFiles: 0,
            newFiles: 0,
            limits: [],
          },
          {
            folderPath: "/Users/anurag/code/latency-notes",
            workspacePath: "/Users/anurag/code/latency-notes",
            repo: null,
            branch: null,
            unpushedCommits: 0,
            editedFiles: 0,
            newFiles: 0,
            limits: [],
          },
        ],
      },
    },
    STATE === "outdated"
      ? { hostId: MINI, label: "Anurag’s Mac mini", state: "outdated" }
      : { hostId: MINI, label: "Anurag’s Mac mini", state: "off" },
  ],
  targets: [
    {
      hostId: "host-box",
      label: "build-box-01",
      sandbox: false,
      clonePaths: new Map([
        ["acme/checkout-api", "/srv/code/checkout-api"],
        ["acme/web", "/srv/code/web"],
      ]),
      providerIds: new Set(["claude-code"]),
      outdated: false,
    },
    {
      hostId: "host-ci",
      label: "ci-runner-east",
      sandbox: false,
      clonePaths: new Map(),
      providerIds: null,
      outdated: false,
    },
    {
      hostId: "host-sandbox",
      label: "acme-sandbox-1",
      sandbox: true,
      clonePaths: new Map(),
      providerIds: null,
      outdated: false,
    },
  ],
  teamHostIds: new Set(["host-box", "host-ci", "host-sandbox"]),
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-priya" }, { kind: "link" }],
    blockingChats: BLOCKING_CHATS[STATE] ?? [],
    stayingChats: 2,
    attachmentBytes: 12_400_000,
    repos: [
      { repo: { owner: "acme", repo: "checkout-api" }, covered: true },
      { repo: { owner: "acme", repo: "web" }, covered: true },
    ],
  },
  names: new Map([["user-priya", "priya@contoso.com"]]),
  notInPersonal: [],
};

/** A team's task moving to the member who accepted: their own computers. */
const PERSON_INPUTS: MoveInputs = {
  ...INPUTS,
  direction: "team-to-person",
  teamName: "Personal",
  environmentId: "env-me",
  chats: INPUTS.chats.filter((chat) => !chat.isPrivate),
  sources: INPUTS.sources.map((source) => ({
    ...source,
    label: source.hostId === LAPTOP ? "build-box-01" : "Dana Whitfield",
  })),
  targets: [
    {
      hostId: "host-me",
      label: "Anurag’s MacBook Pro",
      sandbox: false,
      clonePaths: new Map([
        ["acme/checkout-api", "/Users/anurag/code/checkout-api"],
        ["acme/web", "/Users/anurag/code/web"],
      ]),
      providerIds: new Set(["claude-code", "codex"]),
      outdated: false,
    },
    {
      hostId: "host-me-sandbox",
      label: "anurag-sandbox",
      sandbox: true,
      clonePaths: new Map(),
      providerIds: null,
      outdated: false,
    },
  ],
  teamHostIds: new Set(["host-me", "host-me-sandbox"]),
  preview: {
    refusals: [],
    losesAccess: [{ kind: "team", environmentId: "env-acme" }],
    blockingChats: [],
    stayingChats: 1,
    attachmentBytes: 12_400_000,
    repos: [],
    foldersNotBrought: [
      {
        sourceHostId: LAPTOP,
        folderPath: "/Users/anurag/code/latency-notes",
        reason: "no-remote-to-person",
      },
    ],
  },
  names: new Map([["env-acme", "Acme Platform"]]),
};

/** A team's task moving to another team; one member's computer is out of reach. */
const TEAM_INPUTS: MoveInputs = {
  ...INPUTS,
  direction: "team-to-team",
  teamName: "Northwind Labs",
  environmentId: "env-north",
  sources: INPUTS.sources.map((source) =>
    source.hostId === LAPTOP ? source : { ...source, label: "Dana Whitfield" },
  ),
  preview: {
    refusals: [],
    losesAccess: [
      { kind: "person", userId: "user-dana" },
      { kind: "person", userId: "user-priya" },
    ],
    blockingChats: [],
    stayingChats: 2,
    attachmentBytes: 12_400_000,
    repos: [
      { repo: { owner: "acme", repo: "checkout-api" }, covered: true },
      { repo: { owner: "acme", repo: "web" }, covered: false },
    ],
  },
  names: new Map([
    ["user-dana", "Dana Whitfield"],
    ["user-priya", "priya@contoso.com"],
  ]),
};

/** A shared agent with a private sub-agent: it comes along, and the team sees it. */
const SUB_AGENT_INPUTS: MoveInputs = {
  ...TEAM_INPUTS,
  chats: [
    ...TEAM_INPUTS.chats,
    {
      chatId: "a9",
      title: "Scratch notes on the cart query",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: "claude-code",
      parentChatId: "a1",
    },
  ],
};

/** A team's task whose agent works in a folder on a member's own computer. */
const NOT_BROUGHT_INPUTS: MoveInputs = {
  ...TEAM_INPUTS,
  sources: TEAM_INPUTS.sources.map((source) =>
    source.hostId === MINI
      ? { ...source, label: "Dana’s MacBook Air" }
      : source,
  ),
  preview:
    TEAM_INPUTS.preview === null
      ? null
      : {
          ...TEAM_INPUTS.preview,
          foldersNotBrought: [
            {
              sourceHostId: MINI,
              folderPath: "/Users/dana/code/pool-bench",
              reason: "other-members-computer",
            },
          ],
        },
};

const COPY_FIX =
  "/Users/anurag/.traycer/worktrees/checkout-api/fix-p99-latency";
const COPY_BISECT =
  "/Users/anurag/.traycer/worktrees/checkout-api/bisect-deploys";

/**
 * Two agents each in its own copy of checkout-api (one per branch): one
 * repository to the person, told apart by branch in Change.
 */
const COPIES_INPUTS: MoveInputs = {
  ...INPUTS,
  sources: INPUTS.sources.map((source) =>
    source.state !== "ok"
      ? source
      : {
          ...source,
          facts: {
            chats: source.facts.chats.map((chat) => {
              if (chat.chatId === "a1")
                return { ...chat, folderPaths: [COPY_FIX] };
              if (chat.chatId === "a2") {
                return { ...chat, folderPaths: [COPY_BISECT] };
              }
              return chat;
            }),
            folders: source.facts.folders.flatMap((folder) =>
              folder.folderPath !== "/Users/anurag/code/checkout-api"
                ? [folder]
                : [
                    { ...folder, folderPath: COPY_FIX },
                    {
                      ...folder,
                      folderPath: COPY_BISECT,
                      branch: "bisect-deploys",
                      editedFiles: 1,
                      newFiles: 0,
                    },
                  ],
            ),
          },
        },
  ),
};

/** The same two copies of a repository with a 62-character name. */
const LONG_COPIES_INPUTS: MoveInputs = {
  ...COPIES_INPUTS,
  sources: COPIES_INPUTS.sources.map((source) =>
    source.state !== "ok"
      ? source
      : {
          ...source,
          facts: {
            ...source.facts,
            folders: source.facts.folders.map((folder) =>
              folder.folderPath === COPY_FIX ||
              folder.folderPath === COPY_BISECT
                ? {
                    ...folder,
                    workspacePath:
                      "/Users/anurag/code/checkout-api-service-for-the-payments-team-in-the-eu-region-01",
                  }
                : folder,
            ),
          },
        },
  ),
};

/**
 * A folder whose computer cannot send code to the target: a repository's
 * unpushed work stays, a folder with no remote stays whole.
 */
const NO_COMMON_OWNER_INPUTS: MoveInputs = {
  ...INPUTS,
  preview:
    INPUTS.preview === null
      ? null
      : {
          ...INPUTS.preview,
          foldersNotBrought: [
            {
              sourceHostId: LAPTOP,
              folderPath: "/Users/anurag/code/checkout-api",
              reason: "no-common-owner",
            },
            {
              sourceHostId: LAPTOP,
              folderPath: "/Users/anurag/code/latency-notes",
              reason: "no-common-owner",
            },
          ],
        },
};

/** A move to Personal while the person's one computer that is on is not in Personal. */
const PERSON_LOCAL_INPUTS: MoveInputs = {
  ...PERSON_INPUTS,
  targets: [],
  notInPersonal: ["Anurag’s MacBook Pro"],
};

/** The member's overview when their computer's repositories are not read yet. */
const PERSON_REPOS_INPUTS: MoveInputs = {
  ...PERSON_INPUTS,
  targets: PERSON_INPUTS.targets
    .filter((target) => !target.sandbox)
    .map((target) => ({ ...target, clonePaths: null })),
  preview:
    PERSON_INPUTS.preview === null
      ? null
      : {
          ...PERSON_INPUTS.preview,
          foldersNotBrought: [
            {
              sourceHostId: LAPTOP,
              folderPath: "/Users/anurag/code/latency-notes",
              reason: "no-remote-to-person",
            },
          ],
          reposNeededOnTarget: [
            { owner: "acme", repo: "checkout-api" },
            { owner: "acme", repo: "web" },
          ],
        },
};

const MEMBERS = [
  { userId: "user-me", label: "You", sub: null },
  { userId: "user-dana", label: "Dana Whitfield", sub: "dana@acme.com" },
  { userId: "user-lee", label: "Lee Park", sub: "lee@acme.com" },
];

const ANSWERED: MoveChoices = {
  ...INITIAL_MOVE_CHOICES,
  offline: { a5: "sync" },
  folders: { [NOTES_KEY]: STATE === "copied" ? "bring" : "leave" },
};

const NO_OP = () => undefined;

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";
const AGENTS = INPUTS.chats.filter((chat) => !chat.isPrivate);

type ChatState = TaskMove["chats"][number]["state"];

const END_REASONS: ReadonlyMap<TaskMove["state"], TaskMove["endReason"]> =
  new Map([
    ["done", "moved"],
    ["cancelled", "cancelled"],
  ]);

function sampleMove(
  state: TaskMove["state"],
  chatStates: ReadonlyArray<ChatState>,
  folders: TaskMove["folders"],
): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state,
    endReason: END_REASONS.get(state) ?? null,
    chats: AGENTS.map((chat, index) => ({
      chatId: chat.chatId,
      state: chatStates[index] ?? "pending",
    })),
    folders,
  };
}

const FOLDERS_READY: TaskMove["folders"] = [
  {
    sourceHostId: LAPTOP,
    folderPath: COPY_FIX,
    workspacePath: "/Users/anurag/code/checkout-api",
    repo: { owner: "acme", repo: "checkout-api" },
    branch: "fix/p99-latency",
    state: "ready",
  },
  {
    sourceHostId: LAPTOP,
    folderPath: "/Users/anurag/code/web",
    workspacePath: "/Users/anurag/code/web",
    repo: { owner: "acme", repo: "web" },
    branch: "main",
    state: "ready",
  },
];

/** The plan this window started the move with: repos and unpushed work. */
const PLAN: TaskMovePlan = {
  to: { kind: "team", environmentId: "env-acme" },
  targetHostId: "host-box",
  privateChatIds: [],
  leaveChatIds: [],
  cloudCopyChatIds: ["a5"],
  folders: [
    {
      sourceHostId: LAPTOP,
      folderPath: "/Users/anurag/code/checkout-api",
      workspacePath: "/Users/anurag/code/checkout-api",
      repo: { owner: "acme", repo: "checkout-api" },
      bring: true,
    },
    {
      sourceHostId: LAPTOP,
      folderPath: "/Users/anurag/code/web",
      workspacePath: "/Users/anurag/code/web",
      repo: { owner: "acme", repo: "web" },
      bring: true,
    },
  ],
  bringUnpushedWork: true,
};

const SURROUNDINGS: TaskMoveSurroundings = {
  toName: "Acme Platform",
  agentTitles: new Map(AGENTS.map((chat) => [chat.chatId, chat.title])),
  agentHosts: new Map(AGENTS.map((chat) => [chat.chatId, chat.hostId])),
  busyChatIds: new Set(["a3"]),
  hostLabels: new Map([
    [LAPTOP, "Anurag’s MacBook Pro"],
    [MINI, "Anurag’s Mac mini"],
    ["host-box", "build-box-01"],
  ]),
  names: new Map(),
  viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
  plan: PLAN,
};

const WEB_PACKED: TaskMove["folders"] = [
  FOLDERS_READY[0],
  {
    sourceHostId: LAPTOP,
    folderPath: "/Users/anurag/code/web",
    workspacePath: "/Users/anurag/code/web",
    repo: { owner: "acme", repo: "web" },
    branch: "main",
    state: "packed",
  },
];

/**
 * Each state as the server can answer it: before the owner changes, agents
 * reach `adopted` at most; `rekeyed` comes only after (`committed`, `done`).
 */
const MOVE_DONE_BASE = sampleMove(
  "done",
  ["rekeyed", "rekeyed", "rekeyed", "rekeyed", "rekeyed"],
  [
    FOLDERS_READY[0],
    {
      sourceHostId: LAPTOP,
      folderPath: "/Users/anurag/code/web",
      workspacePath: "/Users/anurag/code/web",
      repo: { owner: "acme", repo: "web" },
      branch: "main",
      state: "skipped",
    },
  ],
);

const MOVES: ReadonlyMap<string, TaskMove> = new Map(
  Object.entries({
    moving: sampleMove(
      "preparing",
      ["adopted", "adopted", "pending", "copying", "pending"],
      WEB_PACKED,
    ),
    stop: sampleMove(
      "preparing",
      ["adopted", "copied", "pending", "pending", "pending"],
      FOLDERS_READY,
    ),
    problem: sampleMove(
      "preparing",
      ["adopted", "adopted", "pending", "published", "pending"],
      [
        FOLDERS_READY[0],
        {
          sourceHostId: LAPTOP,
          folderPath: "/Users/anurag/code/web",
          workspacePath: "/Users/anurag/code/web",
          repo: { owner: "acme", repo: "web" },
          branch: "main",
          state: "failed",
        },
      ],
    ),
    undoing: sampleMove(
      "rolling_back",
      ["copied", "copied", "pending", "pending", "pending"],
      FOLDERS_READY,
    ),
    "undo-long": sampleMove(
      "rolling_back",
      ["copied", "copied", "pending", "pending", "pending"],
      FOLDERS_READY,
    ),
    "finish-long": sampleMove(
      "preparing",
      ["adopted", "adopted", "adopted", "adopted", "adopted"],
      FOLDERS_READY,
    ),
    stuck: sampleMove(
      "preparing",
      ["pending", "pending", "pending", "pending", "pending"],
      FOLDERS_READY,
    ),
    hidden: sampleMove(
      "preparing",
      ["adopted", "adopted", "pending", "copying", "pending"],
      WEB_PACKED,
    ),
    finishing: sampleMove(
      "committed",
      ["rekeyed", "rekeyed", "adopted", "adopted", "adopted"],
      FOLDERS_READY,
    ),
    done: MOVE_DONE_BASE,
    "done-paused": {
      ...MOVE_DONE_BASE,
      pausedThreads: [
        { chatId: "a1", provider: "slack" },
        { chatId: "a2", provider: "slack" },
        { chatId: "a4", provider: "jira" },
      ],
    },
    cancelled: sampleMove(
      "cancelled",
      ["pending", "pending", "pending", "pending", "pending"],
      FOLDERS_READY,
    ),
  }),
);

const ACTIONS = {
  onCancel: NO_OP,
  onHide: NO_OP,
  onStop: NO_OP,
  onProblem: NO_OP,
};

const MOVING_COMPOSER =
  "This task is moving to Acme Platform. You can message its agents when it is done.";
const OPEN_COMPOSER =
  "Ask anything, @tag files/folder, or use / to show available commands";

/** A sample task under the dialog: what the layer covers. */
function SampleTask(props: {
  readonly top: ReactElement | null;
  /** What the message box says: closed while moving, open otherwise. */
  readonly composer: string;
  readonly children: ReactElement | null;
}): ReactElement {
  return (
    <div className="flex h-screen bg-background text-foreground">
      <aside className="w-60 shrink-0 border-r p-3 text-ui-sm text-muted-foreground">
        <p className="mb-2 text-ui-xs uppercase">Personal</p>
        <p className="rounded-md bg-foreground/8 px-2 py-1.5 text-foreground">
          Checkout latency regression
        </p>
        <p className="px-2 py-1.5">Flaky e2e on Safari</p>
      </aside>
      <div className="relative flex min-w-0 flex-1 flex-col">
        {props.top}
        <div className="flex h-10 shrink-0 items-center border-b px-3 text-ui-sm">
          Find the p99 regression
        </div>
        <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-end gap-4 p-6">
          <p className="self-end rounded-lg border bg-muted/45 px-4 py-3">
            p99 on POST /checkout went from 180 ms to 420 ms after Tuesday’s
            deploy. Find what changed.
          </p>
          <p>
            The regression comes from the new stock check in reserveStock. It
            runs one query per cart line.
          </p>
          <p
            className="rounded-lg border px-4 py-3 text-muted-foreground"
            data-testid="sample-composer"
          >
            {props.composer}
          </p>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function MovingFixture(): ReactElement {
  const move = MOVES.get(STATE);
  useEffect(() => {
    if (STATE === "cancelled" && move !== undefined) {
      toast(taskMoveEndedLine(move, SURROUNDINGS.toName));
    }
  }, [move]);
  if (move === undefined) throw new Error(`unknown state ${STATE}`);
  const model = buildTaskMoveMovingModel(move, SURROUNDINGS);
  if (STATE === "hidden") {
    return (
      <SampleTask
        composer={MOVING_COMPOSER}
        top={
          <TaskMoveHiddenBarView
            line={taskMoveHiddenLine(model)}
            onShow={NO_OP}
          />
        }
      >
        {null}
      </SampleTask>
    );
  }
  if (STATE === "cancelled") {
    return (
      <SampleTask top={null} composer={OPEN_COMPOSER}>
        <Toaster />
      </SampleTask>
    );
  }
  if (STATE === "done" || STATE === "done-paused") {
    return (
      <SampleTask top={null} composer={OPEN_COMPOSER}>
        <TaskMoveSurfaceLayer>
          <TaskMoveFinalView
            model={buildTaskMoveFinalModel(move, SURROUNDINGS)}
            onDone={NO_OP}
          />
        </TaskMoveSurfaceLayer>
      </SampleTask>
    );
  }
  return (
    <SampleTask top={null} composer={MOVING_COMPOSER}>
      <TaskMoveSurfaceLayer>
        <TaskMoveMovingView
          model={model}
          slowLines={taskMoveSlowLines(move, SURROUNDINGS, {
            // Every agent and the undo have shown for over two minutes.
            waitingChatIds:
              STATE === "stuck"
                ? new Set(AGENTS.map((chat) => chat.chatId))
                : new Set(),
            undoingLong: STATE === "undo-long",
            finishingLong: STATE === "finish-long",
          })}
          cancelling={false}
          actions={ACTIONS}
        />
      </TaskMoveSurfaceLayer>
    </SampleTask>
  );
}

/**
 * The walk as the server answers it: agents published, copied and adopted
 * before the owner changes (Cancel still offered), then re-owned after it
 * (finishing, no Cancel), then done.
 */
const WALK_STEPS: ReadonlyArray<{
  readonly state: TaskMove["state"];
  readonly chats: ReadonlyArray<ChatState>;
}> = [
  {
    state: "preparing",
    chats: ["pending", "pending", "pending", "pending", "pending"],
  },
  {
    state: "preparing",
    chats: ["copying", "published", "pending", "pending", "pending"],
  },
  {
    state: "preparing",
    chats: ["adopted", "copying", "copying", "published", "pending"],
  },
  {
    state: "preparing",
    chats: ["adopted", "adopted", "adopted", "copying", "copying"],
  },
  {
    state: "preparing",
    chats: ["adopted", "adopted", "adopted", "adopted", "adopted"],
  },
  {
    state: "committed",
    chats: ["rekeyed", "rekeyed", "adopted", "adopted", "adopted"],
  },
  {
    state: "committed",
    chats: ["rekeyed", "rekeyed", "rekeyed", "rekeyed", "adopted"],
  },
  {
    state: "done",
    chats: ["rekeyed", "rekeyed", "rekeyed", "rekeyed", "rekeyed"],
  },
];

function WalkFixture(): ReactElement {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (step === null || step >= WALK_STEPS.length - 1) return;
    const timer = setTimeout(() => setStep(step + 1), 1100);
    return () => clearTimeout(timer);
  }, [step]);
  if (step === null) {
    return (
      <SampleTask top={null} composer={OPEN_COMPOSER}>
        <Dialog open>
          <TaskMoveDialogContent closeDisabled={false}>
            <TaskMoveOverviewView
              taskTitle="Checkout latency regression"
              teamName={INPUTS.teamName}
              toPerson={false}
              overview={buildMoveOverview(INPUTS, ANSWERED)}
              bringUnpushedWork
              starting={false}
              focusChange={false}
              actions={{
                onChange: NO_OP,
                onOfflineAnswer: NO_OP,
                onFolderAnswer: NO_OP,
                onPickTarget: NO_OP,
                onTogglePrivate: NO_OP,
                onToggleUnpushed: NO_OP,
                onCheckAgain: NO_OP,
                onCancel: NO_OP,
                onStart: () => setStep(0),
              }}
            />
          </TaskMoveDialogContent>
        </Dialog>
      </SampleTask>
    );
  }
  const at = WALK_STEPS[step] ?? WALK_STEPS[0];
  const move = sampleMove(
    at.state,
    at.chats,
    step === 0
      ? FOLDERS_READY.map((folder) => ({
          ...folder,
          state: "pending" as const,
        }))
      : FOLDERS_READY,
  );
  const surroundings = { ...SURROUNDINGS, busyChatIds: new Set<string>() };
  const done = at.state === "done";
  return (
    <SampleTask top={null} composer={done ? OPEN_COMPOSER : MOVING_COMPOSER}>
      <TaskMoveSurfaceLayer>
        {done ? (
          <TaskMoveFinalView
            model={buildTaskMoveFinalModel(move, surroundings)}
            onDone={NO_OP}
          />
        ) : (
          <TaskMoveMovingView
            model={buildTaskMoveMovingModel(move, surroundings)}
            slowLines={[]}
            cancelling={false}
            actions={ACTIONS}
          />
        )}
      </TaskMoveSurfaceLayer>
    </SampleTask>
  );
}

/** A request to Dana that lapses in six days, as the server answers it. */
const REQUEST_EXPIRES_AT = Date.now() + 6 * 24 * 60 * 60 * 1000;
const REQUEST_MOVE: TaskMove = {
  ...sampleMove("requested", [], []),
  from: { kind: "team", environmentId: "env-acme" },
  to: { kind: "personal", userId: "user-dana" },
  targetHostId: null,
  requestedByUserId: "user-lee",
  expiresAt: REQUEST_EXPIRES_AT,
};

function RequestFixture(): ReactElement {
  const [picked, setPicked] = useState<string | null>("user-dana");
  if (STATE === "waiting") {
    const waiting = taskMoveRequestLine(REQUEST_MOVE, {
      ...SURROUNDINGS,
      toName: "Dana Whitfield",
      names: new Map([["user-dana", "Dana Whitfield"]]),
      viewer: {
        userId: "user-lee",
        adminOfEnvironmentIds: new Set(["env-acme"]),
      },
    });
    return (
      <SampleTask
        composer={OPEN_COMPOSER}
        top={
          <TaskMoveRequestBarView
            line={waiting?.line ?? ""}
            action={{ label: "Cancel request", run: NO_OP }}
            pending={false}
          />
        }
      >
        {null}
      </SampleTask>
    );
  }
  return (
    <SampleTask top={null} composer={OPEN_COMPOSER}>
      <Dialog open>
        <TaskMoveDialogContent closeDisabled={false}>
          {STATE === "person" ? (
            <TaskMoveRequestPickerView
              taskTitle="Checkout latency regression"
              teamName="Acme Platform"
              members={MEMBERS}
              picked={picked}
              sending={false}
              onPick={setPicked}
              onCancel={NO_OP}
              onSend={NO_OP}
            />
          ) : (
            <TaskMoveAcceptView
              model={buildTaskMoveAcceptModel({
                taskTitle: "Checkout latency regression",
                teamName: "Acme Platform",
                agentCount: 5,
                askedBy: "Lee Park",
                expiresAt: REQUEST_EXPIRES_AT,
              })}
              closedLine={
                STATE === "request-ended"
                  ? taskMoveRequestRefusalSentence(
                      "MOVE_ENDED",
                      "Acme Platform",
                    )
                  : null
              }
              declining={false}
              onDecline={NO_OP}
              onChoose={NO_OP}
              onClose={NO_OP}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
    </SampleTask>
  );
}

export function Fixture(): ReactElement {
  if (
    STATE === "person" ||
    STATE === "waiting" ||
    STATE === "accept" ||
    STATE === "request-ended"
  ) {
    return (
      <TooltipProvider>
        <RequestFixture />
      </TooltipProvider>
    );
  }
  if (STATE === "walk") {
    return (
      <TooltipProvider>
        <WalkFixture />
      </TooltipProvider>
    );
  }
  if (MOVES.has(STATE)) {
    return (
      <TooltipProvider>
        <MovingFixture />
      </TooltipProvider>
    );
  }
  return <OverviewFixture />;
}

/** The overview states whose facts differ from `INPUTS`. */
const OVERVIEW_INPUTS: ReadonlyMap<string, MoveInputs> = new Map([
  ["to-person", PERSON_INPUTS],
  ["team-source", TEAM_INPUTS],
  ["sub-agents", SUB_AGENT_INPUTS],
  ["not-brought", NOT_BROUGHT_INPUTS],
  ["person-repos", PERSON_REPOS_INPUTS],
  ["no-common-owner", NO_COMMON_OWNER_INPUTS],
  ["copies", COPIES_INPUTS],
  ["copies-change", COPIES_INPUTS],
  ["copies-long-change", LONG_COPIES_INPUTS],
  ["person-local", PERSON_LOCAL_INPUTS],
  ["person-local-change", PERSON_LOCAL_INPUTS],
]);

function OverviewFixture(): ReactElement {
  const [choices, setChoices] = useState<MoveChoices>(
    STATE === "choices" ? INITIAL_MOVE_CHOICES : ANSWERED,
  );
  const inputs = OVERVIEW_INPUTS.get(STATE) ?? INPUTS;
  const overview = buildMoveOverview(inputs, choices);
  return (
    <TooltipProvider>
      <Dialog open>
        <TaskMoveDialogContent closeDisabled={false}>
          {STATE === "change" ||
          STATE === "person-local-change" ||
          STATE === "copies-change" ||
          STATE === "copies-long-change" ? (
            <TaskMoveChangeView
              teamName={inputs.teamName}
              overview={overview}
              onBack={NO_OP}
              onPickTarget={(hostId) =>
                setChoices((current) => ({ ...current, targetHostId: hostId }))
              }
              onFolderAnswer={(folderKey, answer) =>
                setChoices((current) => ({
                  ...current,
                  folders: { ...current.folders, [folderKey]: answer },
                }))
              }
              onReset={NO_OP}
              focusCrumb={false}
            />
          ) : (
            <TaskMoveOverviewView
              taskTitle="Checkout latency regression"
              teamName={inputs.teamName}
              toPerson={inputs.direction === "team-to-person"}
              overview={STATE === "checking" ? null : overview}
              bringUnpushedWork={choices.bringUnpushedWork}
              starting={false}
              focusChange={false}
              actions={{
                onChange: NO_OP,
                onOfflineAnswer: (chatId, answer) =>
                  setChoices((current) => ({
                    ...current,
                    offline: { ...current.offline, [chatId]: answer },
                  })),
                onFolderAnswer: (folderKey, answer) =>
                  setChoices((current) => ({
                    ...current,
                    folders: { ...current.folders, [folderKey]: answer },
                  })),
                onPickTarget: NO_OP,
                onTogglePrivate: NO_OP,
                onToggleUnpushed: () =>
                  setChoices((current) => ({
                    ...current,
                    bringUnpushedWork: !current.bringUnpushedWork,
                  })),
                onCheckAgain: NO_OP,
                onCancel: NO_OP,
                onStart: NO_OP,
              }}
            />
          )}
        </TaskMoveDialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("task move dialog fixture root missing");
createRoot(root).render(<Fixture />);

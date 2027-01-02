import { TaskMoveBlockedView } from "@/components/task-move/task-move-blocked";
import { taskMoveReason } from "@/lib/task-move/task-move-reason";
import { useEffect, useState, type ReactElement } from "react";
import { taskMoveRequestRefusalSentence } from "@/lib/task-move/task-move-overview";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  TaskMoveHiddenBarView,
  TaskMoveMovingView,
  TaskMoveSurfaceLayer,
} from "@/components/task-move/task-move-moving";
import {
  TaskMoveRequestBarView,
  TaskMoveRequestClosedView,
  TaskMoveRequestPickerView,
  type TaskMoveMemberOption,
} from "@/components/task-move/task-move-request";
import { TaskMoveSetupStripView } from "@/components/task-move/task-move-setup-strip";
import { TaskMoveEndView } from "@/components/task-move/task-move-end";
import {
  TaskMoveOverviewView,
  type TaskMoveReviewMode,
} from "@/components/task-move/task-move-views";
import {
  TaskMoveDialogContent,
  type TaskMoveRoute,
} from "@/components/task-move/task-move-frame";
import { Dialog } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildPostMoveSetup } from "@/lib/task-move/task-move-dependencies";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-facts";
import {
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveHiddenLine,
  taskMoveRequestLine,
  taskMoveSlowLines,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import {
  baseMove,
  LAPTOP,
  MINI,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

const params = new URLSearchParams(window.location.search);
const THEME = params.get("theme");
if (THEME === "dark" || THEME === "light") {
  useSettingsStore.getState().setTheme(THEME);
}
const STATE = params.get("state") ?? "choices";

if (STATE.startsWith("layout-")) {
  document.documentElement.style.fontSize = "20px";
  if (STATE === "layout-people" || STATE === "layout-overview")
    document.documentElement.style.setProperty(
      "--safe-area-inset-bottom",
      "28px",
    );
}

const BLOCKING_CHATS: Partial<
  Record<string, NonNullable<MoveInputs["preview"]>["blockingChats"]>
> = {
  blocker: [{ chatId: "a2", reason: "too-large", historyBytes: 214_000_000 }],
};

const NOW = Date.now();
const REQUEST_EXPIRES_AT = NOW + 6 * 24 * 60 * 60 * 1000;

const INPUTS: MoveInputs = {
  collaborators: {
    directUsers: [
      {
        key: "me",
        userId: "user-me",
        displayName: "Jordan",
        email: "",
        handle: "",
        avatarUrl: null,
        role: "owner",
        accessSource: "direct-user",
        teamId: null,
        teamName: null,
      },
    ],
    teams: [],
    ownerTeam: null,
    flatRows: [],
  },
  targetTeamId: null,
  sourceEnvironmentId: null,
  direction: "personal-to-team",
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "a1",
      title: "Checkout Architect",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: NOW - 10 * 60_000,
    },
    {
      chatId: "a2",
      title: "Bisect checkout-api deploys",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: "a1",
      chatKind: "agent",
      appearance: null,
      publishedAt: NOW - 10 * 60_000,
    },
    {
      chatId: "a3",
      title: "Stripe Webhook Debugger",
      hostId: MINI,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: "claude-code",
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: NOW - 14 * 60_000,
    },
    {
      chatId: "a4",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: "claude-code",
      parentChatId: null,
      chatKind: "bot",
      appearance: null,
      publishedAt: NOW - 20 * 60_000,
    },
  ],
  sources: [
    {
      hostId: LAPTOP,
      label: "Work MacBook Pro",
      state: "ok",
      facts: {
        chats: [
          {
            chatId: "a1",
            folderPaths: ["/workspace/web-storefront"],
            requestedSecrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
            mcpServers: [
              {
                name: "Figma",
                catalogueId: "figma",
                endpointHash: null,
                hostname: null,
              },
              {
                name: "GitHub",
                catalogueId: "github",
                endpointHash: null,
                hostname: null,
              },
            ],
          },
          {
            chatId: "a2",
            folderPaths: ["/workspace/web-storefront"],
            requestedSecrets: [],
            mcpServers: [],
          },
          {
            chatId: "a4",
            folderPaths: [],
            requestedSecrets: [],
            mcpServers: [],
          },
        ],
        folders: [
          {
            folderPath: "/workspace/web-storefront",
            workspacePath: "/workspace/web-storefront",
            uncommittedFiles: 3,
            unpushedCommits: 1,
            checkFailed: false,
          },
        ],
        truncated: false,
      },
    },
    STATE === "outdated"
      ? { hostId: MINI, label: "Home Linux", state: "outdated" }
      : { hostId: MINI, label: "Home Linux", state: "off" },
  ],
  targets: [
    {
      hostId: "host-sandbox",
      label: "api-dev-sandbox",
      sandbox: true,
      off: true,
      sandboxState: "suspended",
      providerIds: null,
    },
    {
      hostId: "host-box",
      label: "eng-build-01",
      sandbox: false,
      off: false,
      sandboxState: null,
      providerIds: new Set(["claude-code"]),
    },
  ],
  viewerUserId: "user-me",
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-maya" }, { kind: "link" }],
    blockingChats: BLOCKING_CHATS[STATE] ?? [],
    stayingChats: 1,
    bindingImpacts: [
      {
        chatId: "a3",
        provider: "slack",
        scopeLabel: "#checkout-alerts",
        outcome: "may_pause",
        canConnectToPrevent: true,
      },
      {
        chatId: "a3",
        provider: "linear",
        scopeLabel: "ENG-412 trigger",
        outcome: "will_pause",
        canConnectToPrevent: false,
      },
    ],
  },
  names: new Map([["user-maya", "Maya Chen"]]),
  notInPersonal: [],
  activeTurnChatIds: new Set(),
  runningShellChatIds: new Set(),
  destinationAccess: { canEdit: true, transportReadOnly: false },
  secretsReachComputers: false,
  destinationSecrets: {
    status: "ok",
    names: new Set(["STRIPE_WEBHOOK_SECRET"]),
    computerNames: new Set(),
  },
  destinationConnectors: {
    services: {
      status: "ok",
      services: [
        {
          catalogueId: "github",
          tools: {
            status: "connected",
            serverId: "00000000-0000-4000-8000-000000000001",
          },
          events: null,
          actionSnapshot: { tools: null, install: null },
        },
      ],
    },
    servers: { status: "ok", servers: [] },
  },
};

const CLEAN_INPUTS: MoveInputs = {
  ...INPUTS,
  chats: INPUTS.chats.filter(
    (chat) => chat.hostId === LAPTOP && !chat.isPrivate,
  ),
  sources: [
    {
      hostId: LAPTOP,
      label: "Work MacBook Pro",
      state: "ok",
      facts: {
        chats: [
          {
            chatId: "a1",
            folderPaths: [],
            requestedSecrets: [],
            mcpServers: [],
          },
          {
            chatId: "a2",
            folderPaths: [],
            requestedSecrets: [],
            mcpServers: [],
          },
        ],
        folders: [],
        truncated: false,
      },
    },
  ],
  preview: {
    refusals: [],
    losesAccess: [],
    blockingChats: [],
    stayingChats: 0,
    bindingImpacts: [],
  },
};

const MEMBERS: ReadonlyArray<TaskMoveMemberOption> = [
  {
    userId: "user-me",
    label: "You",
    sub: "Admin · no request needed",
    isSelf: true,
  },
  { userId: "user-alex", label: "Alex Rivera", sub: "Editor", isSelf: false },
  { userId: "user-priya", label: "Priya Nair", sub: "Editor", isSelf: false },
];

const PERSON_INPUTS: MoveInputs = {
  ...INPUTS,
  direction: "team-to-person",
  sourceEnvironmentId: "env-acme",
  collaborators: {
    directUsers: [],
    teams: [],
    flatRows: [],
    ownerTeam: {
      key: "team-acme",
      teamId: "team-acme",
      teamName: "Acme Platform",
      role: "owner",
      members: MEMBERS.map(({ userId, label, isSelf }) => ({
        key: userId,
        userId,
        displayName: isSelf ? "Jordan Lee" : label,
        email: "",
        handle: "",
        avatarUrl: null,
        role: "editor",
        accessSource: "team",
        teamId: "team-acme",
        teamName: "Acme Platform",
      })),
    },
  },
  teamName: "Personal",
  environmentId: "env-me",
  chats: INPUTS.chats
    .filter((chat) => !chat.isPrivate)
    .map((chat) => ({ ...chat, ownerUserId: "env-acme" })),
  sources: INPUTS.sources.map((source) =>
    source.state === "ok"
      ? {
          ...source,
          facts: {
            ...source.facts,
            chats: source.facts.chats.map((chat) =>
              chat.chatId === "a1"
                ? { ...chat, requestedSecrets: ["STRIPE_SECRET_KEY"] }
                : chat,
            ),
          },
        }
      : source,
  ),
  targets: [
    {
      hostId: "host-me",
      label: "Personal MacBook Pro",
      sandbox: false,
      off: false,
      sandboxState: null,
      providerIds: new Set(["claude-code"]),
    },
  ],
  preview: {
    refusals: [],
    losesAccess: [{ kind: "team", environmentId: "env-acme" }],
    blockingChats: [],
    stayingChats: 0,
    bindingImpacts: [
      {
        chatId: "a3",
        provider: "slack",
        scopeLabel: "#checkout-alerts",
        outcome: "will_pause",
        canConnectToPrevent: false,
      },
    ],
  },
  names: new Map([["env-acme", "Acme Platform"]]),
  destinationConnectors: {
    services: {
      status: "ok",
      services: [
        {
          catalogueId: "figma",
          tools: {
            status: "connected",
            serverId: "00000000-0000-4000-8000-000000000002",
          },
          events: null,
          actionSnapshot: { tools: null, install: null },
        },
      ],
    },
    servers: { status: "ok", servers: [] },
  },
};

const TEAM_INPUTS: MoveInputs = {
  ...INPUTS,
  direction: "team-to-team",
  sourceEnvironmentId: "env-acme",
  collaborators: undefined,
  chats: PERSON_INPUTS.chats,
  teamName: "Meridian Labs",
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
    stayingChats: 1,
    bindingImpacts: [],
  },
  names: new Map([
    ["user-dana", "Dana Whitfield"],
    ["user-priya", "priya@contoso.com"],
  ]),
};

const SHARED_INPUTS: MoveInputs = {
  ...INPUTS,
  chats: [
    ...CLEAN_INPUTS.chats,
    {
      ...INPUTS.chats[0],
      chatId: "team-bot",
      title: "Deploy guide",
      ownerUserId: "env-acme",
      hostId: "host-box",
    },
  ],
  preview: CLEAN_INPUTS.preview,
  sources: CLEAN_INPUTS.sources,
  targetTeamId: "team-acme",
  collaborators: {
    directUsers: INPUTS.collaborators?.directUsers ?? [],
    teams: [
      {
        key: "team-acme",
        teamId: "team-acme",
        teamName: "Acme Platform",
        role: "editor",
        members: [],
        teamMembersAvailable: false,
      },
    ],
    ownerTeam: null,
    flatRows: [],
  },
};

const OLD_INPUTS: MoveInputs = {
  ...TEAM_INPUTS,
  sources: TEAM_INPUTS.sources.map((source) =>
    source.hostId === MINI ? { ...source, state: "outdated" } : source,
  ),
};

const SLACK_INPUTS: MoveInputs = {
  ...INPUTS,
  chats: CLEAN_INPUTS.chats,
  sources: INPUTS.sources.filter((s) => s.hostId === LAPTOP),
  preview: INPUTS.preview && {
    ...INPUTS.preview,
    bindingImpacts: [
      {
        chatId: "a1",
        provider: "slack",
        scopeLabel: "#checkout-alerts",
        outcome: "may_pause",
        canConnectToPrevent: true,
      },
    ],
  },
};

const CONNECTED_INPUTS: MoveInputs = {
  ...SLACK_INPUTS,
  preview: SLACK_INPUTS.preview && {
    ...SLACK_INPUTS.preview,
    bindingImpacts: SLACK_INPUTS.preview.bindingImpacts.map((impact) => ({
      ...impact,
      keepsRunning: true,
      canConnectToPrevent: false,
    })),
  },
};

const CLASH_INPUTS: MoveInputs = {
  ...CLEAN_INPUTS,
  targets: [
    {
      hostId: LAPTOP,
      label: "Work MacBook Pro",
      sandbox: false,
      off: false,
      sandboxState: null,
      providerIds: new Set(["claude-code"]),
    },
  ],
  preview: INPUTS.preview && {
    ...INPUTS.preview,
    blockingChats: [{ chatId: "a1", reason: "on-target-computer" }],
  },
};

const SUB_AGENT_INPUTS: MoveInputs = {
  ...INPUTS,
  chats: [
    ...INPUTS.chats,
    {
      chatId: "a9",
      title: "Scratch notes on the cart query",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: "claude-code",
      parentChatId: "a1",
      chatKind: "agent",
      appearance: null,
      publishedAt: NOW - 5 * 60_000,
    },
  ],
};

const PERSON_LOCAL_INPUTS: MoveInputs = {
  ...PERSON_INPUTS,
  targets: [],
  notInPersonal: ["Personal MacBook Pro"],
};

const NO_OP = () => undefined;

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
): TaskMove {
  return baseMove({
    state,
    endReason: END_REASONS.get(state) ?? null,
    chats: AGENTS.map((chat, index) => ({
      chatId: chat.chatId,
      state: chatStates[index] ?? "pending",
      sourceHostId: chat.hostId,
    })),
  });
}

const SURROUNDINGS: TaskMoveSurroundings = {
  toName: "Acme Platform",
  agentTitles: new Map(AGENTS.map((chat) => [chat.chatId, chat.title])),
  agentAppearances: new Map(AGENTS.map((chat) => [chat.chatId, null])),
  agentHosts: new Map(AGENTS.map((chat) => [chat.chatId, chat.hostId])),
  busyChatIds: new Set(["a2"]),
  stoppableChatIds: new Set(["a2"]),
  startedHere: true,
  offlineHostIds: STATE === "offline" ? new Set([MINI]) : new Set<string>(),
  hostLabels: new Map([
    [LAPTOP, "Work MacBook Pro"],
    [MINI, "Home Linux"],
    ["host-box", "eng-build-01"],
  ]),
  names: new Map(),
  viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
};

const MOVES: ReadonlyMap<string, TaskMove> = new Map(
  Object.entries({
    moving: sampleMove("preparing", ["copied", "pending", "copying"]),
    copying: sampleMove("preparing", ["published", "copying", "copied"]),
    stop: sampleMove("preparing", ["copied", "pending", "pending"]),
    undoing: sampleMove("rolling_back", ["copied", "pending", "pending"]),
    "undo-long": sampleMove("rolling_back", ["copied", "pending", "pending"]),
    "finish-long": sampleMove("preparing", ["copied", "copied", "copied"]),
    stuck: sampleMove("preparing", ["pending", "pending", "pending"]),
    hidden: sampleMove("preparing", ["copied", "pending", "copying"]),
    finishing: sampleMove("committed", ["rekeyed", "copied", "copied"]),
    handover: sampleMove("preparing", ["copied", "copied", "copied"]),
    offline: sampleMove("preparing", ["copied", "published", "pending"]),
    landed: {
      ...sampleMove("done", ["rekeyed", "rekeyed", "rekeyed"]),
      pausedThreads: [
        { chatId: "a3", provider: "linear", scopeLabel: "ENG-412" },
      ],
    },
    cancelled: sampleMove("cancelled", ["pending", "pending", "pending"]),
  }),
);

const MOVING_COMPOSER =
  "This task is moving to Acme Platform. You can message its bots when it is done.";
const OPEN_COMPOSER =
  "Ask anything, @tag files/folder, or use / to show available commands";

function SampleTask(props: {
  readonly top: ReactElement | null;
  readonly composer: string;
  readonly children: ReactElement | null;
}): ReactElement {
  return (
    <div className="flex h-dvh w-full bg-background text-foreground">
      <aside className="hidden w-1/4 max-w-60 shrink-0 border-r p-3 text-ui-sm text-muted-foreground sm:block">
        <p className="mb-2 text-ui-xs uppercase">Personal</p>
        <p className="rounded-md bg-foreground/8 px-2 py-1.5 text-foreground">
          Checkout Flow Redesign
        </p>
        <p className="px-2 py-1.5">Billing Export Fix</p>
      </aside>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div data-epic-shell-root="true" className="contents">
          {props.top}
          <div className="flex h-10 shrink-0 items-center border-b px-3 text-ui-sm">
            Checkout Architect
          </div>
          <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-end gap-4 p-6">
            <p className="self-end rounded-lg border bg-foreground/5 px-4 py-3">
              Verifying PaymentIntent idempotency headers against webhook
              retries.
            </p>
            <button
              type="button"
              className="rounded-lg border px-4 py-3 text-left text-muted-foreground"
              data-testid="sample-composer"
            >
              {props.composer}
            </button>
          </div>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function endInputs(): MoveInputs {
  if (STATE === "end-simple")
    return { ...CLEAN_INPUTS, chats: CLEAN_INPUTS.chats.slice(0, 1) };
  if (STATE === "end-large")
    return {
      ...INPUTS,
      chats: Array.from({ length: 24 }, (_, i) => ({
        ...INPUTS.chats[0],
        chatId: "end-bot-" + String(i),
        title: "Build bot " + String(i + 1),
      })),
    };
  if (STATE === "end-back")
    return {
      ...INPUTS,
      direction: "team-to-person",
      sourceEnvironmentId: "env-acme",
      chats: INPUTS.chats.map((chat) => ({ ...chat, ownerUserId: "env-acme" })),
    };
  return {
    ...INPUTS,
    chats: INPUTS.chats.map((chat) =>
      STATE === "end-full" && chat.chatId === "a1"
        ? { ...chat, providerId: "other-provider" }
        : chat,
    ),
  };
}

function endScenario() {
  const failed = STATE === "end-failed" || STATE === "end-unknown";
  const waiting = STATE === "end-waiting";
  const saved = STATE === "end-saved" || STATE === "end-full";
  const back = STATE === "end-back";
  const inputs = endInputs();
  const { chats } = inputs;
  const target = back ? "Workstation" : "eng-build-01";
  const computerLabel = waiting ? "Home Linux" : target;
  const initialFacts = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
  const savedRoot = initialFacts.trees.find(
    (tree) => tree.root.chatId === "a3",
  );
  const facts =
    saved && savedRoot
      ? buildMoveOverview(inputs, {
          ...INITIAL_MOVE_CHOICES,
          offline: { a3: { copyKey: savedRoot.copyKey } },
        })
      : initialFacts;
  const move = baseMove({
    state: failed ? "cancelled" : "done",
    endReason: failed ? "auto-cancelled" : "moved",
    ...(back
      ? {
          from: { kind: "team", environmentId: "env-acme" } as const,
          to: { kind: "personal", userId: "user-me" } as const,
        }
      : {}),
    targetHostId: waiting ? MINI : "host-box",
    chats: chats
      .filter((chat) => !chat.isPrivate)
      .map((chat) => ({
        chatId: chat.chatId,
        state: failed ? "pending" : "rekeyed",
        sourceHostId: saved && chat.chatId === "a3" ? null : chat.hostId,
      })),
  });
  return { move, facts, back, waiting, failed, chats, computerLabel };
}

function EndFixture(): ReactElement {
  const [open, setOpen] = useState(true);
  const { move, facts, back, waiting, failed, chats, computerLabel } =
    endScenario();
  const setup = buildPostMoveSetup({
    snapshot: facts.setupSnapshot,
    pausedThreads: [],
    botLookup: new Map(
      chats.map((chat) => [
        chat.chatId,
        { chatId: chat.chatId, title: chat.title, appearance: null },
      ]),
    ),
    destination: {
      label: back ? "Personal" : "Acme Platform",
      kind: back ? "personal" : "team",
      canEdit: true,
      transportReadOnly: false,
      targetHostLabel: computerLabel,
      targetIsSandbox: false,
      secretsReachComputers: false,
    },
    destinationSecrets: {
      status: "ok",
      names: new Set(),
      computerNames: new Set(),
    },
    destinationConnectors: {
      services: { status: "ok", services: [] },
      servers: { status: "ok", servers: [] },
    },
  });
  return (
    <SampleTask composer={OPEN_COMPOSER} top={null}>
      {open ? (
        <TaskMoveEndView
          Surface={TaskMoveSurfaceLayer}
          taskId="task-1"
          taskTitle="Checkout Flow Redesign"
          route={{
            from: back
              ? { kind: "team", name: "Acme Platform" }
              : { kind: "personal", name: "Personal" },
            to: back
              ? { kind: "personal", name: "Personal" }
              : { kind: "team", name: "Acme Platform" },
          }}
          facts={facts}
          move={move}
          computerLabel={computerLabel}
          offlineSource={
            failed && STATE !== "end-unknown" ? "Home Linux" : null
          }
          waiting={waiting}
          setup={setup}
          actions={{
            onOpenSecrets: NO_OP,
            onOpenConnectors: NO_OP,
            onOpenBot: NO_OP,
            onOpenBotSettings: NO_OP,
            onDismiss: NO_OP,
          }}
          onClose={() => setOpen(false)}
          onRetry={failed ? NO_OP : null}
        />
      ) : null}
    </SampleTask>
  );
}

function EndRequestFixture(): ReactElement {
  useEffect(() => {
    toast(
      STATE === "end-declined"
        ? "Acme Platform declined the move. Nothing changed."
        : "The move request expired. Nothing changed.",
    );
  }, []);
  return (
    <SampleTask top={null} composer={OPEN_COMPOSER}>
      <Toaster />
    </SampleTask>
  );
}

function movingRoute(): TaskMoveRoute {
  if (STATE === "layout-people") {
    return {
      from: { kind: "person", name: "Alexandria Extremely Long Familyname" },
      to: { kind: "person", name: "Jordan Theodore Verylongname" },
    };
  }
  if (STATE === "layout-loading") {
    return { from: { kind: "loading" }, to: { kind: "loading" } };
  }
  return {
    from:
      STATE === "layout-unknown"
        ? null
        : { kind: "personal", name: "Personal" },
    to: { kind: "team", name: "Acme Platform" },
  };
}

function MovingFixture(): ReactElement {
  const move = MOVES.get(STATE.startsWith("layout-") ? "moving" : STATE);
  useEffect(() => {
    if (STATE === "cancelled" && move !== undefined) {
      toast(taskMoveEndedLine(move, SURROUNDINGS.toName));
    } else if (STATE === "landed") {
      toast("Moved to Acme Platform");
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
            forceFocusShow={false}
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
  if (STATE === "landed") {
    const postMove = buildPostMoveSetup({
      snapshot: {
        movingBots: AGENTS.map((bot) => ({
          chatId: bot.chatId,
          title: bot.title,
        })),
        secrets: [{ key: "STRIPE_SECRET_KEY", botIds: ["a1"] }],
        mcpServers: [
          {
            name: "Figma",
            catalogueId: "figma",
            endpointHash: null,
            hostname: null,
            botIds: ["a1"],
          },
        ],
      },
      pausedThreads: move.pausedThreads,
      botLookup: new Map(
        AGENTS.map((bot) => [
          bot.chatId,
          { chatId: bot.chatId, title: bot.title, appearance: null },
        ]),
      ),
      destination: {
        label: "Acme Platform",
        kind: "team",
        canEdit: true,
        transportReadOnly: false,
        targetHostLabel: "api-dev-sandbox",
        targetIsSandbox: true,
        secretsReachComputers: false,
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(),
        computerNames: new Set(),
      },
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: { status: "ok", servers: [] },
      },
    });
    return (
      <SampleTask
        composer={OPEN_COMPOSER}
        top={
          <TaskMoveSetupStripView
            destinationLabel="Acme Platform"
            model={postMove}
            actions={{
              onOpenSecrets: NO_OP,
              onOpenConnectors: NO_OP,
              onOpenBot: NO_OP,
              onOpenBotSettings: NO_OP,
              onDismiss: NO_OP,
            }}
          />
        }
      >
        <Toaster />
      </SampleTask>
    );
  }
  return (
    <SampleTask top={null} composer={MOVING_COMPOSER}>
      <TaskMoveMovingView
        taskTitle={
          STATE === "layout-people"
            ? "Checkout Flow Redesign and the storefront payment service"
            : "Checkout Flow Redesign"
        }
        route={movingRoute()}
        taskId="task-1"
        model={model}
        slowLines={taskMoveSlowLines(move, SURROUNDINGS, {
          waitingChatIds:
            STATE === "stuck"
              ? new Set(AGENTS.map((chat) => chat.chatId))
              : new Set(),
          undoingLong: STATE === "undo-long",
          finishingLong: STATE === "finish-long",
        })}
        cancelling={false}
        stoppingChatIds={[]}
        actions={{ onCancel: NO_OP, onHide: NO_OP, onStop: NO_OP }}
      />
    </SampleTask>
  );
}

const WALK_STEPS: ReadonlyArray<{
  readonly state: TaskMove["state"];
  readonly chats: ReadonlyArray<ChatState>;
}> = [
  { state: "preparing", chats: ["pending", "pending", "pending"] },
  { state: "preparing", chats: ["copied", "copying", "pending"] },
  { state: "preparing", chats: ["copied", "copying", "published"] },
  { state: "preparing", chats: ["copied", "copied", "copied"] },
  { state: "committed", chats: ["rekeyed", "copied", "copied"] },
  { state: "done", chats: ["rekeyed", "rekeyed", "rekeyed"] },
];

function WalkFixture(): ReactElement {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (step === null || step >= WALK_STEPS.length - 1) return;
    const timer = setTimeout(() => setStep(step + 1), 1_100);
    return () => clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (step !== null && WALK_STEPS[step]?.state === "done") {
      toast("Moved to Acme Platform");
    }
  }, [step]);
  if (step === null) {
    return (
      <SampleTask top={null} composer={OPEN_COMPOSER}>
        <Dialog open>
          <TaskMoveDialogContent closeDisabled={false}>
            <TaskMoveOverviewView
              taskId="task-1"
              taskTitle="Checkout Flow Redesign"
              mode={{
                kind: "direct",
                teamName: CLEAN_INPUTS.teamName,
                source: { kind: "personal", name: "Personal" },
              }}
              overview={buildMoveOverview(CLEAN_INPUTS, INITIAL_MOVE_CHOICES)}
              previewPending={false}
              polling={false}
              reviewError={null}
              rechecking={false}
              starting={false}
              computerError={null}
              setupOpen={false}
              actions={{
                onPickTarget: NO_OP,
                onOfflineAnswer: NO_OP,
                onTogglePrivate: NO_OP,
                onCheckAgain: NO_OP,
                onSetupOpenChange: NO_OP,
                onOpenConnectors: NO_OP,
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
  const move = sampleMove(at.state, at.chats);
  const surroundings = { ...SURROUNDINGS, busyChatIds: new Set<string>() };
  const done = at.state === "done";
  return (
    <SampleTask top={null} composer={done ? OPEN_COMPOSER : MOVING_COMPOSER}>
      {done ? (
        <Toaster />
      ) : (
        <TaskMoveMovingView
          taskTitle="Checkout Flow Redesign"
          route={{
            from: { kind: "personal", name: "Personal" },
            to: { kind: "team", name: "Acme Platform" },
          }}
          taskId="task-1"
          model={buildTaskMoveMovingModel(move, surroundings)}
          slowLines={[]}
          cancelling={false}
          stoppingChatIds={[]}
          actions={{ onCancel: NO_OP, onHide: NO_OP, onStop: NO_OP }}
        />
      )}
    </SampleTask>
  );
}

const REQUEST_MOVE: TaskMove = {
  ...sampleMove("requested", []),
  from: { kind: "team", environmentId: "env-acme" },
  to: { kind: "personal", userId: "user-alex" },
  targetHostId: null,
  requestedByUserId:
    STATE === "review-return" || STATE === "review-return-off"
      ? "user-alex"
      : "user-jordan",
  expiresAt: REQUEST_EXPIRES_AT,
};

const requestLines = new Set([
  "waiting",
  "waiting-long",
  "sender",
  "observer",
  "declined",
  "expired",
]);

function RequestLineFixture(): ReactElement {
  const end = STATE === "declined" || STATE === "expired" ? STATE : null;
  const viewer =
    new Map([
      ["sender", "user-jordan"],
      ["observer", "user-me"],
    ]).get(STATE) ?? "user-alex";
  const waiting = taskMoveRequestLine(
    end
      ? {
          ...REQUEST_MOVE,
          state: "cancelled",
          endReason: end,
          expiresAt: null,
        }
      : REQUEST_MOVE,
    {
      ...SURROUNDINGS,
      toName: "Alex Rivera",
      names: new Map([
        ["user-alex", "Alex Rivera"],
        ["user-jordan", "Jordan Lee"],
        ["env-acme", "Acme Platform"],
      ]),
      viewer: {
        userId: viewer,
        adminOfEnvironmentIds: new Set(STATE === "sender" ? ["env-acme"] : []),
      },
    },
    STATE === "waiting-long" ? "A".repeat(300) : "Checkout Flow Redesign",
  );
  return (
    <SampleTask
      composer={OPEN_COMPOSER}
      top={
        <TaskMoveRequestBarView
          line={waiting?.line ?? ""}
          action={waiting?.action ?? null}
          onReview={NO_OP}
          onCancel={NO_OP}
          pending={false}
        />
      }
    >
      {null}
    </SampleTask>
  );
}

function RequestFixture(): ReactElement {
  const [setupOpen, setSetupOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>("user-alex");
  const [acceptChoices, setAcceptChoices] =
    useState<MoveChoices>(INITIAL_MOVE_CHOICES);
  if (requestLines.has(STATE)) return <RequestLineFixture />;
  let dialogContent: ReactElement;
  if (
    STATE === "person" ||
    STATE === "person-off" ||
    STATE === "layout-strip"
  ) {
    dialogContent = (
      <TaskMoveRequestPickerView
        taskTitle="Checkout Flow Redesign"
        teamName="Acme Platform"
        members={
          STATE === "layout-strip"
            ? MEMBERS.map((member) =>
                member.userId === "user-alex"
                  ? {
                      ...member,
                      label:
                        "Alexandria Rivera Montserrat Celeste Anastasia Solana da Costa Hernandez Fernandes Villanueva Alexander van der Westhuizen",
                    }
                  : member,
              )
            : MEMBERS
        }
        onRetryMembers={null}
        overview={
          STATE === "person-off"
            ? buildMoveOverview(PERSON_INPUTS, INITIAL_MOVE_CHOICES)
            : null
        }
        checkFailed={false}
        checking={false}
        rechecking={false}
        onCheckAgain={NO_OP}
        picked={picked}
        sending={false}
        onPick={setPicked}
        onCancel={NO_OP}
        onSend={NO_OP}
      />
    );
  } else if (STATE === "request-ended") {
    dialogContent = (
      <TaskMoveRequestClosedView
        taskTitle="Checkout Flow Redesign"
        teamName="Acme Platform"
        closedLine={taskMoveRequestRefusalSentence(
          "MOVE_ENDED",
          "Acme Platform",
        )}
        onClose={NO_OP}
      />
    );
  } else {
    const acceptOverview = buildMoveOverview(
      STATE === "review-return-off"
        ? PERSON_INPUTS
        : {
            ...PERSON_INPUTS,
            chats: PERSON_INPUTS.chats.filter((c) => c.hostId === LAPTOP),
          },
      acceptChoices,
    );
    dialogContent = (
      <TaskMoveOverviewView
        taskId="task-1"
        taskTitle="Checkout Flow Redesign"
        mode={{
          kind: "accept",
          selfRequest:
            STATE === "review-return" || STATE === "review-return-off",
          fromTeamName: "Acme Platform",
          askedBy: "Jordan Lee",
          expiresAt: REQUEST_EXPIRES_AT,
          declining: false,
          onDecline: NO_OP,
          retryPersonal: null,
        }}
        overview={acceptOverview}
        previewPending={false}
        polling={false}
        reviewError={null}
        rechecking={false}
        starting={false}
        computerError={null}
        setupOpen={setupOpen}
        actions={{
          onPickTarget: (hostId) =>
            setAcceptChoices((current) => ({
              ...current,
              targetHostId: hostId,
            })),
          onOfflineAnswer: (chatId, answer) =>
            setAcceptChoices((current) => ({
              ...current,
              offline: { ...current.offline, [chatId]: answer },
            })),
          onTogglePrivate: NO_OP,
          onCheckAgain: NO_OP,
          onSetupOpenChange: setSetupOpen,
          onOpenConnectors: NO_OP,
          onCancel: NO_OP,
          onStart: NO_OP,
        }}
      />
    );
  }
  return (
    <SampleTask top={null} composer={OPEN_COMPOSER}>
      <Dialog open>
        <TaskMoveDialogContent closeDisabled={false}>
          {dialogContent}
        </TaskMoveDialogContent>
      </Dialog>
    </SampleTask>
  );
}

const OVERVIEW_INPUTS: ReadonlyMap<string, MoveInputs> = new Map([
  ["review-small", CLEAN_INPUTS],
  [
    "review-rich",
    {
      ...SUB_AGENT_INPUTS,
      runningShellChatIds: new Set(["a2"]),
      preview: SUB_AGENT_INPUTS.preview && {
        ...SUB_AGENT_INPUTS.preview,
        losesAccess: [
          ...SUB_AGENT_INPUTS.preview.losesAccess,
          { kind: "person", userId: "user-kai" },
          { kind: "person", userId: "user-belle" },
        ],
      },
      names: new Map([
        ...SUB_AGENT_INPUTS.names,
        ["user-kai", "Kai Li"],
        ["user-belle", "Belle Roy"],
      ]),
    },
  ],
  [
    "review-private",
    {
      ...SUB_AGENT_INPUTS,
      preview: SUB_AGENT_INPUTS.preview && {
        ...SUB_AGENT_INPUTS.preview,
        stayingChats: 0,
      },
    },
  ],
  ["review-left", SUB_AGENT_INPUTS],
  ["review-setup", SUB_AGENT_INPUTS],
  ["review-shared", SHARED_INPUTS],
  [
    "review-teams",
    {
      ...TEAM_INPUTS,
      chats: TEAM_INPUTS.chats.filter((c) => c.hostId === LAPTOP),
    },
  ],
  ["review-outdated", OLD_INPUTS],
  ["review-connector", SLACK_INPUTS],
  ["review-connector-ready", CONNECTED_INPUTS],
  ["review-host-conflict", CLASH_INPUTS],
  ["team-source", TEAM_INPUTS],
  ["sub-agents", SUB_AGENT_INPUTS],
  ["person-local", PERSON_LOCAL_INPUTS],
  ["self-request", PERSON_LOCAL_INPUTS],
]);

function overviewInputs(recheckStep: number): MoveInputs {
  if (STATE === "blocked-request")
    return {
      ...PERSON_INPUTS,
      names: new Map([
        ...PERSON_INPUTS.names,
        ["user-alex", "Alex Rivera"] as const,
      ]),
    };
  if (STATE === "keyboard-recheck")
    return recheckStep >= 3 ? CLEAN_INPUTS : PERSON_LOCAL_INPUTS;
  if (STATE === "layout-crumb" || STATE === "layout-overview")
    return {
      ...INPUTS,
      teamName: "Meridian Platform Infrastructure and Reliability Group",
    };
  return OVERVIEW_INPUTS.get(STATE) ?? INPUTS;
}

function OverviewFixture(): ReactElement {
  const [recheckStep, setRecheckStep] = useState(0);
  const [checking, setChecking] = useState(false);
  const pending = STATE === "blocked-request";
  const inputs = overviewInputs(recheckStep);
  const [choices, setChoices] = useState<MoveChoices>(() => {
    if (STATE === "choices") return INITIAL_MOVE_CHOICES;
    const { trees } = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    return {
      targetHostId: "host-box",
      offline: Object.fromEntries(
        trees
          .filter((tree) => tree.offline)
          .map((tree) => [tree.root.chatId, { copyKey: tree.copyKey }]),
      ),
      privateTicked: new Set(STATE === "review-private" ? ["a4"] : []),
    };
  });
  const [setupOpen, setSetupOpen] = useState(
    [
      "review-setup",
      "setup-open",
      "layout-crumb",
      "review-connector",
      "review-connector-ready",
    ].includes(STATE),
  );
  const mode: TaskMoveReviewMode =
    inputs.direction === "team-to-person"
      ? {
          kind: "accept",
          selfRequest: STATE === "self-request",
          fromTeamName: "Acme Platform",
          askedBy: "Jordan Lee",
          expiresAt: REQUEST_EXPIRES_AT,
          declining: false,
          onDecline: NO_OP,
          retryPersonal: null,
        }
      : {
          kind: "direct",
          teamName: inputs.teamName,
          source:
            inputs.direction === "team-to-team"
              ? { kind: "team", name: "Acme Platform" }
              : { kind: "personal", name: "Personal" },
        };
  const facts = buildMoveOverview(inputs, choices);
  const reason = taskMoveReason(facts, {
    viewerUserId: inputs.viewerUserId,
    names: inputs.names,
    sourceAdmin: pending,
    planHandle: null,
    offer: "link",
    failed: false,
    move: pending ? REQUEST_MOVE : null,
    refusals:
      STATE === "keyboard-recheck" && recheckStep === 2
        ? ["TASK_LOCAL_ONLY"]
        : [],
    localNotInPersonal: true,
    targetCanEdit: true,
  });

  const checkAgain = () => {
    setChecking(true);
    const finish = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      window.removeEventListener("keyup", finish);
      setRecheckStep((step) => step + 1);
      setChecking(false);
    };
    window.addEventListener("keyup", finish);
  };
  if (reason?.kind === "blocked")
    return (
      <TooltipProvider>
        <Dialog open>
          <TaskMoveDialogContent closeDisabled={false}>
            <TaskMoveBlockedView
              taskTitle="Checkout Flow Redesign"
              mode={
                pending ? { kind: "request", teamName: "Acme Platform" } : mode
              }
              viewer={inputs.viewerUserId}
              now={
                STATE === "person-local"
                  ? {
                      ...facts.now,
                      readers: [
                        {
                          kind: "person",
                          viewer: true,
                          userId: inputs.viewerUserId,
                          name: null,
                        },
                        {
                          kind: "team",
                          sharedAsEditor: false,
                          memberCount: 1,
                          name: "Acme Platform",
                          members: [
                            {
                              kind: "person",
                              viewer: true,
                              userId: inputs.viewerUserId,
                              name: null,
                            },
                          ],
                        },
                      ],
                    }
                  : facts.now
              }
              reason={reason}
              busy={checking}
              checking={checking}
              onClose={NO_OP}
              onCheckAgain={STATE === "keyboard-recheck" ? checkAgain : NO_OP}
              onRemedy={NO_OP}
            />
          </TaskMoveDialogContent>
        </Dialog>
      </TooltipProvider>
    );
  return (
    <TooltipProvider>
      <Dialog open>
        <TaskMoveDialogContent closeDisabled={false}>
          <TaskMoveOverviewView
            taskId="task-1"
            taskTitle="Checkout Flow Redesign"
            mode={mode}
            overview={STATE === "checking" ? null : facts}
            previewPending={false}
            polling={false}
            rechecking={false}
            starting={false}
            computerError={reason?.kind === "computer" ? reason.error : null}
            reviewError={reason?.kind === "inline" ? reason.error : null}
            setupOpen={setupOpen}
            actions={{
              onPickTarget: (hostId) =>
                setChoices((current) => ({
                  ...current,
                  targetHostId: hostId,
                })),
              onOfflineAnswer: (chatId, answer) =>
                setChoices((current) => ({
                  ...current,
                  offline: { ...current.offline, [chatId]: answer },
                })),
              onTogglePrivate: (chatId) =>
                setChoices((current) => {
                  const ticked = new Set(current.privateTicked);
                  if (!ticked.delete(chatId)) ticked.add(chatId);
                  return { ...current, privateTicked: ticked };
                }),
              onCheckAgain: NO_OP,
              onSetupOpenChange: setSetupOpen,
              onOpenConnectors: NO_OP,
              onCancel: NO_OP,
              onStart: NO_OP,
            }}
          />
        </TaskMoveDialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

export function Fixture(): ReactElement {
  if (STATE === "end-declined" || STATE === "end-expired") {
    return <EndRequestFixture />;
  }
  if (STATE.startsWith("end-")) {
    return <EndFixture />;
  }
  if (
    STATE === "layout-strip" ||
    STATE === "person" ||
    STATE === "person-off" ||
    requestLines.has(STATE) ||
    STATE === "accept" ||
    STATE === "review-return-off" ||
    STATE === "review-return" ||
    STATE === "review-request" ||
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
  if (
    MOVES.has(STATE) ||
    ["layout-people", "layout-unknown", "layout-loading"].includes(STATE)
  ) {
    return (
      <TooltipProvider>
        <MovingFixture />
      </TooltipProvider>
    );
  }
  return <OverviewFixture />;
}

const root = document.querySelector("#root");
if (root === null) throw new Error("task move dialog fixture root missing");
createRoot(root).render(<Fixture />);

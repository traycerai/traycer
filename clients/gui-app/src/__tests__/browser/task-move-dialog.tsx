import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Dialog } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  TaskMoveChangeView,
  TaskMoveDialogContent,
  TaskMoveOverviewView,
} from "@/components/task-move/task-move-views";
import {
  buildMoveOverview,
  folderKeyOf,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-overview";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK MOVE DIALOG, ONE STATE PER PAGE, from sample facts run through
 * the real `buildMoveOverview`. `?state=` is `checking`, `choices` (two
 * left), `clean`, `blocker`, `change`, `outdated` or `limits` (unpushed work
 * the package cannot carry all of); `?theme=dark` draws it
 * dark. `browser-tests/task-move-dialog.spec.ts` checks Move against the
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

const INPUTS: MoveInputs = {
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "a1",
      title: "Find the p99 regression",
      hostId: LAPTOP,
      isPrivate: false,
    },
    {
      chatId: "a2",
      title: "Bisect checkout-api deploys",
      hostId: LAPTOP,
      isPrivate: false,
    },
    {
      chatId: "a3",
      title: "Add tracing to the cart call",
      hostId: LAPTOP,
      isPrivate: false,
    },
    {
      chatId: "a4",
      title: "Write the incident summary",
      hostId: LAPTOP,
      isPrivate: false,
    },
    {
      chatId: "a5",
      title: "Compare pool sizes",
      hostId: MINI,
      isPrivate: false,
    },
    {
      chatId: "a7",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      isPrivate: true,
    },
    {
      chatId: "a8",
      title: "Draft reply to Priya",
      hostId: LAPTOP,
      isPrivate: true,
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
            repo: { owner: "acme", repo: "checkout-api" },
            branch: "fix/p99-latency",
            unpushedCommits: 3,
            editedFiles: 4,
            newFiles: 2,
            limits: STATE === "limits" ? ["stashes", "lfs"] : [],
          },
          {
            folderPath: "/Users/anurag/code/web",
            repo: { owner: "acme", repo: "web" },
            branch: "main",
            unpushedCommits: 0,
            editedFiles: 0,
            newFiles: 0,
            limits: [],
          },
          {
            folderPath: "/Users/anurag/code/latency-notes",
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
    },
    {
      hostId: "host-ci",
      label: "ci-runner-east",
      sandbox: false,
      clonePaths: new Map(),
    },
    {
      hostId: "host-sandbox",
      label: "acme-sandbox-1",
      sandbox: true,
      clonePaths: new Map(),
    },
  ],
  teamHostIds: new Set(["host-box", "host-ci", "host-sandbox"]),
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-priya" }, { kind: "link" }],
    blockingChats:
      STATE === "blocker"
        ? [{ chatId: "a2", reason: "too-large", historyBytes: 214_000_000 }]
        : [],
    stayingChats: 2,
    attachmentBytes: 12_400_000,
    repos: [
      { repo: { owner: "acme", repo: "checkout-api" }, covered: true },
      { repo: { owner: "acme", repo: "web" }, covered: true },
    ],
  },
  names: new Map([["user-priya", "priya@contoso.com"]]),
};

const ANSWERED: MoveChoices = {
  ...INITIAL_MOVE_CHOICES,
  offline: { a5: "sync" },
  folders: { [NOTES_KEY]: "leave" },
};

const NO_OP = () => undefined;

export function Fixture(): ReactElement {
  const [choices, setChoices] = useState<MoveChoices>(
    STATE === "choices" ? INITIAL_MOVE_CHOICES : ANSWERED,
  );
  const overview = buildMoveOverview(INPUTS, choices);
  return (
    <TooltipProvider>
      <Dialog open>
        <TaskMoveDialogContent>
          {STATE === "change" ? (
            <TaskMoveChangeView
              teamName={INPUTS.teamName}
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
              teamName={INPUTS.teamName}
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

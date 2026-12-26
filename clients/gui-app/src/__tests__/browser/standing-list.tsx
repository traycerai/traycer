import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorStandingRow } from "@traycer/protocol/environment/connector-bot-settings";
import { StandingList } from "@/components/task-bots/bot-triggers/standing-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  SharedTaskCollaboratorsContext,
  type SharedTaskCollaborators,
} from "@/hooks/epic/task-shared-reads-context";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real `StandingList` in a column as wide as the Edit bot window's body,
 * over a client that serves `standing.list`, `standing.allow` and
 * `standing.remove`. `?scene=` is `one`, `many`, `save-failed` or
 * `load-failed`; `&theme=dark` draws it dark.
 */

const PARAMS = new URLSearchParams(window.location.search);
const SCENE = PARAMS.get("scene") ?? "one";
const VIEWER_ID = "standing-viewer";
const BOT = {
  taskId: "standing-task",
  botOwnerKey: "standing-owner",
  botChatId: "standing-bot",
};

const ROWS: Readonly<Record<string, readonly ConnectorStandingRow[]>> = {
  one: [
    {
      provider: "sentry",
      action: "resolve",
      label: "Resolve issues in Sentry",
      allowedBy: "user-sam",
    },
  ],
  many: [
    {
      provider: "jira",
      action: `public:12345:${"a".repeat(64)}`,
      label:
        "Post for customers in International support and customer relations on international-support-and-customer-relations.atlassian.net",
      allowedBy: "user-alexandra",
    },
    {
      provider: "github",
      action: "tool:merge_pull_request",
      label: "Merge pull requests in GitHub",
      allowedBy: "user-sam",
    },
    {
      provider: "sentry",
      action: "set_up",
      label: "Set up in Sentry",
      allowedBy: null,
    },
  ],
};

const COLLABORATORS = [
  ["user-sam", "Sam Rivera"],
  ["user-alexandra", "Alexandra-Wilhelmina ".repeat(7).slice(0, 120)],
].map(([userId, displayName]): EpicCollaboratorView => ({
  key: `user:${userId}`,
  userId,
  displayName,
  email: "",
  handle: "",
  avatarUrl: null,
  role: "editor",
  accessSource: "direct-user",
  teamId: null,
  teamName: null,
}));
const PEOPLE: SharedTaskCollaborators = {
  epicId: BOT.taskId,
  collaborators: {
    directUsers: COLLABORATORS,
    teams: [],
    ownerTeam: null,
    flatRows: COLLABORATORS,
  },
};

let served: readonly ConnectorStandingRow[] = ROWS[SCENE] ?? ROWS.one;
const sent: string[] = [];

function answer(
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> {
  sent.push(request.op);
  switch (request.op) {
    case "standing.list":
      return Promise.resolve(
        SCENE === "load-failed"
          ? { kind: "unavailable" }
          : { kind: "ok", answer: { op: request.op, standing: served } },
      );
    case "standing.allow": {
      if (SCENE === "save-failed")
        return Promise.resolve({ kind: "unavailable" });
      const { provider, action } = request.write;
      const row = ROWS.one
        .concat(ROWS.many)
        .find((held) => held.provider === provider && held.action === action);
      if (row === undefined) return Promise.resolve({ kind: "unavailable" });
      served = [...served, row];
      return Promise.resolve({ kind: "ok", answer: { op: request.op, row } });
    }
    case "standing.remove": {
      if (SCENE === "save-failed")
        return Promise.resolve({ kind: "unavailable" });
      const { provider, action } = request.query;
      served = served.filter(
        (held) => held.provider !== provider || held.action !== action,
      );
      return Promise.resolve({ kind: "ok", answer: { op: request.op } });
    }
    default:
      return Promise.resolve({ kind: "unavailable" });
  }
}

const SIGN_IN: BotConnectorSignIn = {
  identity: VIEWER_ID,
  session: 1,
  credential: 0,
};
const CLIENT: BotConnectorSettingsClient = {
  signIn: () => SIGN_IN,
  subscribe: () => () => undefined,
  send: (request) => answer(request),
};

useAuthStore.setState({
  status: "signed-in",
  profile: { userId: VIEWER_ID, userName: "Person", email: "p@example.com" },
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
});
if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

declare global {
  interface Window {
    __standingProbe?: { readonly sent: () => readonly string[] };
  }
}
window.__standingProbe = { sent: () => [...sent] };

const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
createRoot(container).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <BotConnectorSettingsClientContext value={CLIENT}>
      <TooltipProvider>
        <div className="p-4">
          <div
            data-testid="standing-body"
            style={{ width: "min(100%, 34rem)" }}
          >
            <SharedTaskCollaboratorsContext value={PEOPLE}>
              <StandingList bot={BOT} disabled={false} />
            </SharedTaskCollaboratorsContext>
          </div>
        </div>
      </TooltipProvider>
    </BotConnectorSettingsClientContext>
  </QueryClientProvider>,
);

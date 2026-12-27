import { useState, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { AddServices } from "@/components/task-bots/bot-channels/add-services";
import type { ChannelRowMenu } from "@/components/task-bots/bot-channels/channel-row";
import { BotListeningPanel } from "@/components/task-bots/bot-channels/listening/bot-listening-panel";
import {
  ServiceRow,
  ServiceRowActions,
} from "@/components/task-bots/bot-channels/service-row";
import { useServiceNameEditor } from "@/components/task-bots/bot-channels/service-name-dialog";
import { TeamsAppChannel } from "@/components/task-bots/bot-channels/teams-app-channel";
import {
  addedTeams,
  teamsRow,
} from "@/components/task-bots/bot-channels/teams-row";
import type { TeamsRowControl } from "@/components/task-bots/bot-channels/use-teams-row";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import {
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
  type TeamsPageListening,
  type TeamsPageState,
} from "./bot-teams-app-states";
import { createPageQueryClient } from "./page-query-client";

/**
 * A bot's Teams row in Edit bot, in the state `?state` names
 * (`bot-teams-app-states.ts`), with the words the app gives that state. Its
 * presses only open and close what the page itself holds.
 */

const PARAMS = new URLSearchParams(window.location.search);
const THEME = PARAMS.get("theme");
if (THEME === "dark" || THEME === "light")
  useSettingsStore.getState().setTheme(THEME);

const NAME = PARAMS.get("state") ?? "on";
if (!Object.hasOwn(TEAMS_PAGE_STATES, NAME)) throw new Error(`no ${NAME}`);
const STATE: TeamsPageState = TEAMS_PAGE_STATES[NAME];
const BOT = STATE.input.bot ?? {
  name: "Reviewer",
  description: "Reviews pull requests",
};
const CAN_EDIT = STATE.input.canEdit ?? true;

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "bot-teams-app",
  extra: {},
});

const BOT_KEY: ConnectorBotKey = {
  taskId: "bot-teams-app-epic",
  botOwnerKey: "bot-teams-app-owner",
  botChatId: "bot-teams-app-chat",
};
const SIGN_IN: BotConnectorSignIn = {
  identity: "user-1",
  session: 1,
  credential: 0,
};
// The listening panel reads only for the person who is signed in.
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: SIGN_IN.identity, username: SIGN_IN.identity },
});

function answerFixtureConnector(
  listening: TeamsPageListening | null,
  request: BotConnectorSettingsRequest,
  state: {
    audience: TeamsPageListening["audience"];
    people: TeamsPageListening["people"];
  },
): BotConnectorSettingsResult {
  if (request.op === "service-name.get")
    return {
      kind: "ok",
      answer: {
        op: request.op,
        name:
          STATE.app.state === "connected" && NAME === "on"
            ? {
                name: STATE.app.name,
                followsDisplayName: true,
                version: "1",
                workspaceLabel: "Teams",
                maxLength: 30,
                username: null,
              }
            : null,
      },
    };
  if (listening === null) return { kind: "not_found" };
  switch (request.op) {
    case "places.list":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          page: request.query.view === "set" ? listening.set : listening.all,
        },
      };
    case "service-audience.get":
      return {
        kind: "ok",
        answer: {
          op: request.op,
          audience: { audience: state.audience, updatedAt: null },
        },
      };
    case "service-audience.update":
      state.audience = request.write.audience;
      return {
        kind: "ok",
        answer: {
          op: request.op,
          audience: { audience: state.audience, updatedAt: null },
        },
      };
    case "people.list":
      return { kind: "ok", answer: { op: request.op, people: state.people } };
    case "people.remove":
      state.people = state.people.filter(
        (person) => person.person !== request.query.person,
      );
      return { kind: "ok", answer: { op: request.op } };
    default:
      return { kind: "not_found" };
  }
}

function createFixtureConnectorClient(
  listening: TeamsPageListening | null,
): BotConnectorSettingsClient {
  const state = {
    audience: listening?.audience ?? "anyone",
    people: listening?.people ?? [],
  };
  return {
    signIn: () => SIGN_IN,
    subscribe: () => () => undefined,
    send: (
      request: BotConnectorSettingsRequest,
    ): Promise<BotConnectorSettingsResult> =>
      Promise.resolve(answerFixtureConnector(listening, request, state)),
  };
}

const connectorClient = createFixtureConnectorClient(STATE.listening);

function useTeamsControl(onOpenPanel: () => void): TeamsRowControl {
  const [panel, setPanel] = useState(STATE.panel);
  const openPanel = (kind: typeof panel) => {
    if (kind !== null) onOpenPanel();
    setPanel(kind);
  };
  const choices = useQuery(
    queryOptions({
      queryKey: ["bot-teams-app-choices"],
      queryFn: () => Promise.resolve(TEAMS_PAGE_CHOICES),
    }),
  );
  const pending = STATE.input.pending ?? [];
  const nameEditor = useServiceNameEditor({
    bot: BOT_KEY,
    provider: "teams",
    installKey:
      CAN_EDIT && STATE.app.state === "connected" ? STATE.app.installKey : null,
    disabled: false,
    onConnect: () => undefined,
  });
  return {
    nameEditor,
    row: teamsRow({
      app: STATE.app,
      bot: BOT,
      environment: "Acme",
      canEdit: CAN_EDIT,
      removalsOnly: false,
      adding: true,
      answered: false,
      pending,
      failed: null,
      refusalSeen: false,
      noTeams: null,
      everythingIn: [],
      ...STATE.input,
    }),
    connectedApp: STATE.app.state === "connected" ? STATE.app : null,
    trip: STATE.trip,
    copyTripRequest: () => undefined,
    dismissTrip: () => undefined,
    unread: null,
    add: null,
    canAdd: true,
    run: (step) => {
      if (step.kind === "pick") openPanel("add");
      return Promise.resolve(true);
    },
    busy: false,
    pending,
    panel,
    openPanel,
    closePanel: () => setPanel(null),
    choices,
    removalsOnly: false,
    appStays: STATE.app.state === "connected" && STATE.app.access === "each",
  };
}

function OtherService(props: {
  readonly provider: "github" | "linear";
}): ReactNode {
  return (
    <ServiceRow
      provider={props.provider}
      status={{ text: "@Reviewer", tone: "plain" }}
      menu={{
        expanded: false,
        disabled: false,
        setAnchor: () => undefined,
        onPress: () => undefined,
      }}
    >
      <ServiceRowActions
        provider={props.provider}
        handle="@Reviewer"
        actions={[]}
        setButton={undefined}
      />
    </ServiceRow>
  );
}

function Editor(props: { readonly title: ReactNode }): ReactNode {
  const [listeningOpen, setListeningOpen] = useState(
    STATE.listening?.open ?? false,
  );
  const [listeningAnchor, setListeningAnchor] =
    useState<HTMLButtonElement | null>(null);
  const teams = useTeamsControl(() => setListeningOpen(false));
  const listeningMenu: ChannelRowMenu | null =
    STATE.listening === null
      ? null
      : {
          expanded: listeningOpen,
          disabled: false,
          setAnchor: setListeningAnchor,
          onPress: () => {
            teams.closePanel();
            setListeningOpen((open) => !open);
          },
        };
  return (
    <>
      {props.title}
      <Tabs value="channels" className="min-h-0 min-w-0">
        <TabsList variant="line" className="w-full">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="channels">Channels</TabsTrigger>
          <TabsTrigger value="triggers">Triggers</TabsTrigger>
        </TabsList>
        <section aria-label="Channels" className="min-w-0 pt-4">
          <AddServices
            inChatService
            services={[
              {
                provider: "slack",
                disabled: false,
                onPress: () => undefined,
              },
            ]}
          >
            <TeamsAppChannel
              teams={teams}
              botName={BOT.name}
              menu={listeningMenu}
              canEdit={CAN_EDIT}
              disabled={false}
            />
            <OtherService provider="github" />
            <OtherService provider="linear" />
          </AddServices>
          {listeningOpen && STATE.listening !== null ? (
            <BotListeningPanel
              bot={BOT_KEY}
              provider="teams"
              installKey={null}
              mentionsOnly={false}
              teams={
                STATE.app.state === "connected"
                  ? addedTeams(STATE.app).length
                  : null
              }
              anchor={listeningAnchor}
              locked={!CAN_EDIT}
              onClose={() => setListeningOpen(false)}
            />
          ) : null}
        </section>
      </Tabs>
    </>
  );
}

export function BotTeamsAppPage(): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <BotConnectorSettingsClientContext value={connectorClient}>
        <div className="h-dvh bg-canvas" />
        {phone ? (
          <Sheet open>
            <SheetContent side="bottom" className="pb-safe-bottom">
              <div className="flex min-h-0 flex-col gap-4 p-4">
                <Editor title={<SheetTitle>{BOT.name}</SheetTitle>} />
              </div>
            </SheetContent>
          </Sheet>
        ) : (
          <Dialog open>
            <DialogContent
              data-bot-editor=""
              layout="padded"
              className="overflow-visible sm:max-w-154"
            >
              <Editor title={<DialogTitle>{BOT.name}</DialogTitle>} />
            </DialogContent>
          </Dialog>
        )}
      </BotConnectorSettingsClientContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <BotTeamsAppPage />);

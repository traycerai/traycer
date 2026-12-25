import { useState, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { AddServices } from "@/components/task-bots/bot-channels/add-services";
import {
  ServiceRow,
  ServiceRowActions,
} from "@/components/task-bots/bot-channels/service-row";
import { TeamsAppChannel } from "@/components/task-bots/bot-channels/teams-app-channel";
import { teamsRow } from "@/components/task-bots/bot-channels/teams-row";
import type { TeamsRowControl } from "@/components/task-bots/bot-channels/use-teams-row";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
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

function useTeamsControl(): TeamsRowControl {
  const [panel, setPanel] = useState(STATE.panel);
  const choices = useQuery(
    queryOptions({
      queryKey: ["bot-teams-app-choices"],
      queryFn: () => Promise.resolve(TEAMS_PAGE_CHOICES),
    }),
  );
  const pending = STATE.input.pending ?? [];
  return {
    row: teamsRow({
      app: STATE.app,
      bot: BOT,
      environment: "Acme",
      canEdit: CAN_EDIT,
      removalsOnly: false,
      adding: true,
      pending,
      failed: null,
      refusalSeen: false,
      noTeams: null,
      ...STATE.input,
    }),
    connectedApp: STATE.app.state === "connected" ? STATE.app : null,
    trip: STATE.trip,
    copyTripRequest: () => undefined,
    dismissTrip: () => undefined,
    unread: null,
    add: null,
    run: (step) => {
      if (step.kind === "pick") setPanel("add");
    },
    busy: false,
    pending,
    panel,
    openPanel: setPanel,
    closePanel: () => setPanel(null),
    choices,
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
      />
    </ServiceRow>
  );
}

function Editor(props: { readonly title: ReactNode }): ReactNode {
  const teams = useTeamsControl();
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
              menu={null}
              canEdit={CAN_EDIT}
              removalsOnly={false}
              disabled={false}
            />
            <OtherService provider="github" />
            <OtherService provider="linear" />
          </AddServices>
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
            layout="padded"
            className="overflow-visible sm:max-w-xl"
          >
            <Editor title={<DialogTitle>{BOT.name}</DialogTitle>} />
          </DialogContent>
        </Dialog>
      )}
    </FixtureProviders>
  );
}

mountFixturePage(() => <BotTeamsAppPage />);

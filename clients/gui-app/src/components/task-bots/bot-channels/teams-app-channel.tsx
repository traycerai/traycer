import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy, Pencil, Trash2, X } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import {
  AttemptWaysOn,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import {
  attemptCancel,
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import {
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import type { ChannelRowMenu } from "./channel-row";
import {
  ServiceRow,
  ServiceRowActions,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "./service-row";
import { TeamsPanel } from "./teams-panel";
import { teamNames, type ConnectedTeamsApp, type TeamsRow } from "./teams-row";
import { CONNECT_FAILED_LINE, TEAMS_ROW_COPY as COPY } from "./teams-row-copy";
import type { TeamsRowControl } from "./use-teams-row";

const TEAMS = "Teams";
const CONNECTOR = { catalogueId: "teams", name: TEAMS, environment: null };
/** What the app says of a failure it has no words for. */
const UNKNOWN_FAILURE = attemptFailure({ failure: null }, CONNECTOR).line;

interface TeamsAppChannelProps {
  readonly teams: TeamsRowControl;
  /** The bot's name as saved. */
  readonly botName: string;
  /** Opens what the bot hears in Teams, once it is there. */
  readonly menu: ChannelRowMenu | null;
  /** The bot's app may be changed or taken away. */
  readonly canEdit: boolean;
  /** The bot's computer is gone, so its app can only be taken away. */
  readonly removalsOnly: boolean;
  /** The editor is saving. */
  readonly disabled: boolean;
}

/** A bot's Teams row in every state. Each press on it applies at once. */
export function TeamsAppChannel(props: TeamsAppChannelProps): ReactNode {
  const { teams } = props;
  const { row, trip, unread } = teams;
  if (trip !== null) return <TeamsTrip teams={teams} view={trip} />;
  if (row !== null) return <TeamsStanding {...props} row={row} />;
  if (unread === null) return null;
  return (
    <TeamsRowFrame
      status={{ text: COPY.loadFailed, tone: "failed" }}
      menu={null}
      buttons={
        <RowButton primary={false} disabled={false} onClick={unread.retry}>
          {COPY.retry}
        </RowButton>
      }
      end={null}
      below={null}
    />
  );
}

/**
 * The row's parts. On a phone the buttons with words take a line of their own,
 * because the status needs the first one.
 */
function TeamsRowFrame(props: {
  readonly status: ServiceRowStatus;
  readonly menu: ChannelRowMenu | null;
  readonly buttons: ReactNode;
  /** The "⋯", or the way out. */
  readonly end: ReactNode;
  readonly below: ReactNode;
}): ReactNode {
  const { buttons, end, below } = props;
  const phone = useBotEditorSheet();
  return (
    <>
      <ServiceRow provider="teams" status={props.status} menu={props.menu}>
        <div className="flex items-center gap-1.5 empty:hidden">
          {phone ? null : buttons}
          <div className="-ml-1 flex items-center empty:hidden">{end}</div>
        </div>
      </ServiceRow>
      {phone ? (
        <div className="-mt-1 flex flex-wrap items-center gap-2 pr-2 pb-2.5 pl-12 empty:hidden">
          {buttons}
        </div>
      ) : null}
      {below === null ? null : (
        <div className="flex min-w-0 flex-col gap-2.5 px-2 pb-3 sm:pr-3.5 sm:pl-16">
          {below}
        </div>
      )}
    </>
  );
}

function RowButton(props: {
  /** The one thing to do next. */
  readonly primary: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      variant={props.primary ? "default" : "outline"}
      size={phone ? "touch" : "sm"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

function CopyRequestButton(props: {
  readonly text: string;
  readonly label: string;
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  return (
    <RowButton
      primary={false}
      disabled={false}
      onClick={() => copy(props.text)}
    >
      {copied ? <Check aria-hidden /> : null}
      {copied ? CONNECTOR_LIST_COPY.copied : props.label}
    </RowButton>
  );
}

function EndButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      variant="muted"
      size={phone ? "icon-sm-touch" : "icon"}
      className={cn(phone && "-mr-1")}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <X aria-hidden />
    </Button>
  );
}

/** The browser trip that connects Teams, on the row of the bot it is for. */
function TeamsTrip(props: {
  readonly teams: TeamsRowControl;
  readonly view: ReturnView;
}): ReactNode {
  const { teams, view } = props;
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const phase = attemptPhase(view);
  if (phase === "failed") {
    const failure = attemptFailure(view, CONNECTOR);
    return (
      <TeamsRowFrame
        status={{
          text:
            failure.line === UNKNOWN_FAILURE
              ? CONNECT_FAILED_LINE
              : failure.line,
          tone: "failed",
        }}
        menu={null}
        buttons={
          <>
            {failure.message === null ? null : (
              <CopyRequestButton
                text={failure.message}
                label={CONNECTOR_LIST_COPY.copyMessage}
              />
            )}
            {failure.retry ? (
              <RowButton
                primary
                disabled={false}
                onClick={returnActions(view).again}
              >
                {COPY.tryAgain}
              </RowButton>
            ) : null}
          </>
        }
        end={
          <EndButton
            label="Dismiss"
            disabled={false}
            onClick={teams.dismissTrip}
          />
        }
        below={null}
      />
    );
  }
  const entering = typing === view.phase && phase === "waiting";
  const { line, tone } = attemptStatus(
    view,
    phase,
    TEAMS,
    CONNECTOR_LIST_COPY.waiting(TEAMS),
  );
  const notice = returnNotice(view);
  const cancel = attemptCancel(view);
  return (
    <TeamsRowFrame
      status={{ text: line, tone: tone === "failed" ? "failed" : "waiting" }}
      menu={null}
      buttons={
        entering ? null : (
          <AttemptWaysOn
            view={view}
            onEnterCode={() => setTyping(view.phase)}
            onCopyRequest={teams.copyTripRequest}
            onCancel={returnActions(view).cancel}
          />
        )
      }
      end={
        entering || cancel === null ? null : (
          <EndButton
            label={CONNECTOR_LIST_COPY.cancel}
            disabled={cancel === "waits"}
            onClick={returnActions(view).cancel}
          />
        )
      }
      below={
        entering ? (
          <ReturnCodeEntry
            view={view}
            name={TEAMS}
            onBack={() => setTyping(null)}
          />
        ) : (
          notice && (
            <p role="alert" className="text-ui-xs text-destructive">
              {notice}
            </p>
          )
        )
      }
    />
  );
}

/** The words a row offers: the request, the next step, or the bot in Teams. */
function StandingButtons(props: {
  readonly teams: TeamsRowControl;
  readonly row: TeamsRow;
  /** Null where the row has no "Open in Teams". */
  readonly openUrl: string | null;
  readonly disabled: boolean;
}): ReactNode {
  const { teams, openUrl } = props;
  const { action, request } = props.row;
  return (
    <>
      {request === null ? null : (
        <CopyRequestButton
          text={request}
          label={CONNECTOR_LIST_COPY.copyRequest}
        />
      )}
      {action === null ? null : (
        <RowButton
          primary={action.primary}
          disabled={props.disabled || teams.busy}
          onClick={() => teams.run(action.step)}
        >
          {action.label}
          {action.step.kind === "open" ? <ArrowUpRight aria-hidden /> : null}
        </RowButton>
      )}
      {openUrl === null ? null : (
        <RowButton
          primary={false}
          disabled={false}
          onClick={() => teams.run({ kind: "open", url: openUrl })}
        >
          {COPY.openInTeams}
          <ArrowUpRight aria-hidden />
        </RowButton>
      )}
    </>
  );
}

/**
 * A phone's row has no room for "Open in Teams" beside a line that says no more
 * than the bot's name, so it goes behind the "⋯" there, as it does beside a
 * next step or a request. It stays in a row without a "⋯".
 */
function opensInRow(
  { request, action, line }: TeamsRow,
  menuApp: ConnectedTeamsApp | null,
  phone: boolean,
): boolean {
  if (request !== null || action !== null) return menuApp === null;
  return !phone || menuApp === null || line !== `@${menuApp.name}`;
}

/** The "⋯" of a bot that is in Teams, or the way out. */
function StandingEnd(
  props: TeamsAppChannelProps & {
    readonly row: TeamsRow;
    /** The bot in Teams, where it may be changed. */
    readonly app: ConnectedTeamsApp | null;
    readonly openUrl: string | null;
  },
): ReactNode {
  const { teams, app, disabled } = props;
  const { end } = props.row;
  if (app !== null) return <TeamsMenu {...props} app={app} />;
  if (end === null) return null;
  return (
    <EndButton
      label={end.label}
      disabled={
        disabled || (end.step.kind === "cancel-connection" && teams.busy)
      }
      onClick={() => teams.run(end.step)}
    />
  );
}

function TeamsStanding(
  props: TeamsAppChannelProps & { readonly row: TeamsRow },
): ReactNode {
  const { teams, row, disabled, canEdit } = props;
  const { inTeams } = row;
  const phone = useBotEditorSheet();
  /** What the list of teams hangs from. */
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const menuApp = canEdit ? inTeams : null;
  const inTeamsUrl = inTeams?.openUrl ?? null;
  const openUrl = opensInRow(row, menuApp, phone) ? inTeamsUrl : null;
  return (
    <div className="min-w-0">
      {/* The list of teams takes a press beside this as one beside the list. */}
      <div
        ref={setAnchor}
        tabIndex={-1}
        className={cn(
          "min-w-0 outline-none",
          teams.panel !== null && "bg-foreground/6",
        )}
      >
        <TeamsRowFrame
          status={{ text: row.line, tone: row.tone }}
          menu={inTeams === null ? null : props.menu}
          buttons={
            <StandingButtons
              teams={teams}
              row={row}
              openUrl={openUrl}
              disabled={disabled}
            />
          }
          end={
            <StandingEnd
              {...props}
              app={menuApp}
              openUrl={openUrl === null ? inTeamsUrl : null}
            />
          }
          below={null}
        />
      </div>
      {teams.panel === null || anchor === null ? null : (
        <TeamsPanel
          key={teams.panel}
          kind={teams.panel}
          anchor={anchor}
          teams={teams}
          app={teams.connectedApp}
          name={teams.connectedApp?.name ?? props.botName}
          disabled={disabled}
        />
      )}
    </div>
  );
}

/** What can be done about a bot that is in Teams. */
function TeamsMenu(
  props: TeamsAppChannelProps & {
    readonly app: ConnectedTeamsApp;
    /** Where the row itself has no room for "Open in Teams". */
    readonly openUrl: string | null;
  },
): ReactNode {
  const { teams, app, disabled, openUrl } = props;
  const openLink = useOpenLink();
  const [removing, setRemoving] = useState(false);
  const { copy } = useClipboardCopy({
    resetMs: 0,
    onSuccess: null,
    onError: null,
  });
  const handle = `@${app.name}`;
  const { addUrl } = app;
  const actions: ServiceRowAction[] = [
    ...(openUrl === null
      ? []
      : [
          {
            icon: ArrowUpRight,
            label: COPY.openInTeams,
            external: true,
            destructive: false,
            disabled: false,
            onSelect: () => void openLink(openUrl, "app", null),
          },
        ]),
    {
      icon: Copy,
      label: COPY.copyName(app.name),
      external: false,
      destructive: false,
      disabled: false,
      onSelect: () => copy(handle),
    },
    ...(props.removalsOnly || teams.appStays
      ? []
      : [
          {
            icon: Pencil,
            label: COPY.changeTeams,
            external: false,
            destructive: false,
            disabled,
            onSelect: () => teams.openPanel("change"),
          },
        ]),
    ...(props.removalsOnly || app.access === "full" || addUrl === null
      ? []
      : [
          {
            icon: Pencil,
            label: COPY.addToAnotherTeam,
            external: true,
            destructive: false,
            disabled: false,
            onSelect: () => void openLink(addUrl, "app", null),
          },
        ]),
    {
      icon: Trash2,
      label: COPY.remove,
      external: false,
      destructive: true,
      disabled,
      onSelect: () => setRemoving(true),
    },
  ];
  return (
    <>
      <ServiceRowActions provider="teams" handle={handle} actions={actions} />
      <ConfirmDestructiveDialog
        open={removing}
        onOpenChange={setRemoving}
        title={COPY.removeTitle(app.name)}
        description={removeLine(app, teams.appStays)}
        cascadeSummary={null}
        blockedReason={null}
        actionLabel="Remove"
        isPending={false}
        onConfirm={() => {
          setRemoving(false);
          teams.run({
            kind: "write",
            write: { op: "disconnect", installKey: app.installKey },
          });
        }}
      />
    </>
  );
}

/** What a person loses by it, naming the teams the bot is in. */
function removeLine(app: ConnectedTeamsApp, appStays: boolean): string | null {
  const names = teamNames(
    app.teams.flatMap(({ state, name }) => (state === "failed" ? [] : [name])),
  );
  if (names === "") return appStays ? COPY.removeAppStays : null;
  return appStays ? COPY.removeStops(names) : COPY.removeAll(names);
}

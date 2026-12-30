import { useState, type ReactNode } from "react";
import { ArrowUpRight, Copy, Pencil, Trash2, X } from "lucide-react";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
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
import {
  allTeamsAdding,
  teamNames,
  type ConnectedTeamsApp,
  type TeamsRow,
} from "./teams-row";
import { RowButton } from "./teams-row-buttons";
import { TEAMS_ROW_COPY as COPY } from "./teams-row-copy";
import {
  standingParts,
  tripParts,
  unreadParts,
  type TeamsRowEnd,
  type TeamsTripOptions,
} from "./teams-row-parts";
import { useCodeEntry } from "./use-slack-row";
import type { TeamsRowControl } from "./use-teams-row";

interface TeamsAppChannelProps {
  readonly teams: TeamsRowControl;
  /** The bot's name as saved. */
  readonly botName: string;
  /** Opens what the bot hears in Teams, once it is there. */
  readonly menu: ChannelRowMenu | null;
  /** The bot's app may be changed or taken away. */
  readonly canEdit: boolean;
  /** The editor is saving. */
  readonly disabled: boolean;
}

/** A bot's Teams row in every state. Each press on it applies at once. */
export function TeamsAppChannel(props: TeamsAppChannelProps): ReactNode {
  const { teams } = props;
  const { row, trip, unread } = teams;
  if (trip !== null)
    return (
      <TeamsTrip
        teams={teams}
        view={trip}
        options={{ leads: true, locked: props.disabled }}
      />
    );
  if (row?.cancelling)
    return (
      <TeamsRowFrame
        status={{ tone: row.tone, text: row.line }}
        menu={null}
        buttons={null}
        end={null}
        below={null}
      />
    );
  if (row !== null) return <TeamsStanding {...props} row={row} />;
  if (unread === null) return null;
  const { status, buttons } = unreadParts(unread);
  return (
    <TeamsRowFrame
      status={status}
      menu={null}
      buttons={buttons}
      end={null}
      below={null}
    />
  );
}

/** The browser trip that connects Teams, on the row of the bot it is for. */
function TeamsTrip(props: {
  readonly teams: TeamsRowControl;
  readonly view: ReturnView;
  readonly options: TeamsTripOptions;
}): ReactNode {
  const { teams, view } = props;
  const code = useCodeEntry(view);
  const { status, buttons, end, below } = tripParts(
    teams,
    view,
    code,
    props.options,
  );
  return (
    <TeamsRowFrame
      status={status}
      menu={null}
      buttons={buttons}
      // A code entry opened from the menu has its own way back.
      end={end === null || code.asked ? null : <EndButton end={end} />}
      below={below}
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
  readonly note?: ReactNode;
  readonly below: ReactNode;
}): ReactNode {
  const { buttons, end, below } = props;
  const phone = useBotEditorSheet();
  return (
    <>
      <ServiceRow
        provider="teams"
        status={props.status}
        menu={props.menu}
        below={props.note}
      >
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

function EndButton({ end }: { readonly end: TeamsRowEnd }): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      variant="muted"
      size={phone ? "icon-sm-touch" : "icon"}
      className={cn(phone && "-mr-1")}
      aria-label={end.label}
      disabled={end.disabled}
      onClick={() => void end.run()}
    >
      <X aria-hidden />
    </Button>
  );
}

/**
 * A phone's row has no room for "Open in Teams" beside a line that says no more
 * than the bot's name, so it goes behind the "⋯" there, as it does beside a
 * next step or a request. It stays in a row without a "⋯".
 */
function opensInRow(
  { request, action, line, detail }: TeamsRow,
  menuApp: ConnectedTeamsApp | null,
  phone: boolean,
): boolean {
  if (request !== null || action !== null) return menuApp === null;
  if (!phone || menuApp === null || detail !== null) return true;
  return line !== `@${menuApp.name}`;
}

/** While every team is pending, Cancel takes the place of the menu. */
function ChangeTeamsWhileAdding({
  teams,
  canEdit,
  disabled,
}: TeamsAppChannelProps): ReactNode {
  if (
    !canEdit ||
    teams.removalsOnly ||
    teams.appStays ||
    teams.connectedApp === null ||
    !allTeamsAdding(teams.connectedApp)
  )
    return null;
  return (
    <RowButton
      primary={false}
      disabled={disabled}
      onClick={() => teams.openPanel("change")}
    >
      {COPY.changeTeams}
    </RowButton>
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
  const {
    status,
    buttons,
    end,
    below: note,
  } = standingParts({
    teams,
    row,
    openUrl,
    disabled,
    leads: true,
  });
  const wayOut = end === null ? null : <EndButton end={end} />;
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
          status={teams.nameEditor.pending ?? status}
          menu={inTeams === null ? null : props.menu}
          buttons={
            <>
              {buttons}
              <ChangeTeamsWhileAdding {...props} />
            </>
          }
          end={
            menuApp === null ? (
              wayOut
            ) : (
              <TeamsMenu
                {...props}
                app={menuApp}
                openUrl={openUrl === null ? inTeamsUrl : null}
              />
            )
          }
          note={note}
          below={teams.nameEditor.refusal}
        />
      </div>
      {teams.nameEditor.dialog}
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
            onSelect: () => void openLink(openUrl, "service", null),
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
    ...(teams.removalsOnly || teams.appStays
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
    ...(teams.removalsOnly || app.access === "full" || addUrl === null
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
    ...teams.nameEditor.actions,
    {
      icon: Trash2,
      label: COPY.remove,
      external: false,
      destructive: true,
      asksRemoval: true,
      disabled,
      onSelect: () => setRemoving(true),
    },
  ];
  return (
    <>
      <ServiceRowActions
        provider="teams"
        handle={handle}
        actions={actions}
        setButton={undefined}
      />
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
          void teams.run({
            kind: "write",
            write: {
              op: "disconnect",
              installKey: app.installKey,
              cancelSetup: false,
            },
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

import { useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import type { TeamsTeamChoice } from "@traycer/protocol/environment/connector-teams-app";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";
import { BotEditorOverlay } from "../bot-editor-overlay";
import { ChannelSubmenu } from "./channel-submenu";
import type { ConnectedTeamsApp } from "./teams-row";
import { TEAMS_ROW_COPY as COPY } from "./teams-row-copy";
import type { TeamsPanelKind, TeamsRowControl } from "./use-teams-row";

/**
 * The teams a person can tick: beside the row in a window, a sheet on a phone.
 * To add the bot, the ticks wait for Add. To change where it is, each one
 * applies at once.
 */
export function TeamsPanel(props: {
  readonly kind: TeamsPanelKind;
  readonly anchor: HTMLElement;
  readonly teams: TeamsRowControl;
  /** The bot in Teams. Null while it has no app there. */
  readonly app: ConnectedTeamsApp | null;
  /** The bot's name in Teams. */
  readonly name: string;
  readonly disabled: boolean;
}): ReactNode {
  const { kind, teams, app, name, disabled } = props;
  const phone = useBotEditorSheet();
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const installKey = app?.installKey ?? null;
  const change = (add: readonly string[], remove: readonly string[]) =>
    void teams.run({
      kind: "write",
      write: { op: "teams", installKey, add: [...add], remove: [...remove] },
    });
  const heading = kind === "add" ? COPY.addTo(name) : COPY.teamsWith(name);
  const title = (
    <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium">
      <span aria-hidden className="contents">
        <ConnectorMarkImage
          id="teams"
          className="size-4 shrink-0"
          fallback={null}
        />
      </span>
      <span className="min-w-0 wrap-anywhere">{heading}</span>
    </span>
  );
  const list = (
    <TeamList
      choices={teams.choices}
      disabled={disabled}
      stateOf={(teamId) =>
        kind === "add"
          ? {
              ticked: ticked.includes(teamId),
              adding: false,
              mentionsOnly: false,
            }
          : teamState(teamId, app, teams.pending)
      }
      onTick={(teamId, on) => {
        if (kind === "change") change(on ? [teamId] : [], on ? [] : [teamId]);
        else
          setTicked((current) =>
            on ? [...current, teamId] : current.filter((id) => id !== teamId),
          );
      }}
    />
  );
  const add =
    kind === "add" ? (
      <Button
        type="button"
        size={phone ? "touch" : "sm"}
        className="ml-auto"
        disabled={disabled || ticked.length === 0}
        onClick={() => change(ticked, [])}
      >
        {COPY.add}
      </Button>
    ) : null;
  if (!phone)
    return (
      <ChannelSubmenu
        anchor={props.anchor}
        name={heading}
        title={title}
        onClose={teams.closePanel}
        footer={add}
      >
        {list}
      </ChannelSubmenu>
    );
  return (
    <BotEditorOverlay title={title} onClose={teams.closePanel}>
      <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto">
        {list}
      </div>
      {add === null ? null : <div className="flex">{add}</div>}
    </BotEditorOverlay>
  );
}

interface TeamState {
  readonly ticked: boolean;
  readonly adding: boolean;
  readonly mentionsOnly: boolean;
}

/** Where a team stands once every tick that is on its way has landed. */
function teamState(
  teamId: string,
  app: ConnectedTeamsApp | null,
  pending: TeamsRowControl["pending"],
): TeamState {
  const wanted = pending.findLast(
    (write) =>
      write.op === "teams" &&
      (write.add.includes(teamId) || write.remove.includes(teamId)),
  );
  if (wanted?.op === "teams") {
    const adding = wanted.add.includes(teamId);
    return { ticked: adding, adding, mentionsOnly: false };
  }
  const team = app?.teams.find((entry) => entry.teamId === teamId);
  return {
    ticked: team?.state === "added" || team?.state === "adding",
    adding: team?.state === "adding",
    mentionsOnly: team?.state === "added" && !team.hearsAll,
  };
}

function TeamList(props: {
  readonly choices: TeamsRowControl["choices"];
  readonly disabled: boolean;
  readonly stateOf: (teamId: string) => TeamState;
  readonly onTick: (teamId: string, on: boolean) => void;
}): ReactNode {
  const { choices, stateOf } = props;
  const phone = useBotEditorSheet();
  const [search, setSearch] = useState("");
  if (choices.data === undefined)
    return choices.isError ? (
      <div className="flex items-center gap-2 text-ui-xs">
        <span role="alert" className="text-destructive">
          {COPY.teamsFailed}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={choices.isFetching}
          onClick={() => void choices.refetch()}
        >
          {COPY.retry}
        </Button>
      </div>
    ) : (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    );
  const { ofName, choices: all } = choices.data;
  const found = matchingTeams(all, search);
  return (
    <>
      <InputGroup>
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label={COPY.search}
          placeholder={COPY.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </InputGroup>
      {found.length === 0 ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {all.length === 0 ? COPY.inNoTeam(ofName) : COPY.noMatch(ofName)}
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col">
          {found.map(({ teamId, name }) => {
            const { ticked, adding, mentionsOnly } = stateOf(teamId);
            return (
              <li key={teamId}>
                <label
                  className={cn(
                    "flex min-w-0 items-center gap-2.5 text-ui-sm",
                    phone ? "min-h-11" : "min-h-7",
                  )}
                >
                  <Checkbox
                    checked={ticked}
                    disabled={props.disabled}
                    onCheckedChange={(on) => props.onTick(teamId, on === true)}
                  />
                  <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
                  <TeamNote adding={adding} mentionsOnly={mentionsOnly} />
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function TeamNote(props: {
  readonly adding: boolean;
  readonly mentionsOnly: boolean;
}): ReactNode {
  if (props.adding)
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
        <MutedAgentSpinner />
        {COPY.addingTeam}
      </span>
    );
  if (props.mentionsOnly)
    return (
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        {COPY.mentionsOnlyTeam}
      </span>
    );
  return null;
}

function matchingTeams(
  teams: readonly TeamsTeamChoice[],
  search: string,
): readonly TeamsTeamChoice[] {
  const wanted = search.trim().toLocaleLowerCase();
  return teams
    .filter(({ name }) => name.toLocaleLowerCase().includes(wanted))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

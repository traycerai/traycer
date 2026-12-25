import { useState, type ReactNode } from "react";
import type { ConnectorServiceAudienceQuery } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { ReadFailed } from "@/components/task-bots/bot-people/read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotServiceAudienceQuery,
  useBotServiceAudienceSave,
  type BotAudience,
} from "@/hooks/bot-connectors/use-bot-service-audience";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useWriteSlot } from "@/hooks/use-write-slot";

const CHOICE_LABELS: Readonly<Record<BotAudience["kind"], ChoiceLabels>> = {
  service: [
    ["anyone", "Anyone, the bot decides"],
    ["approved", "Only people you said yes to"],
  ],
  bot: [
    ["bot_access", BOT_CONNECTION_COPY.botAccess],
    ["environment", BOT_CONNECTION_COPY.environmentAccess],
    ["anyone", BOT_CONNECTION_COPY.anyoneAccess],
  ],
};
type ChoiceLabels = ReadonlyArray<
  readonly [choice: BotAudience["choice"], label: string]
>;

/** What the person may pick, the stored choice always among them. */
function choicesOf(audience: BotAudience, teamBot: boolean): ChoiceLabels {
  const all = CHOICE_LABELS[audience.kind];
  const offersAnyone =
    audience.kind === "service" ||
    audience.choice === "anyone" ||
    (teamBot && audience.takesAnyone);
  return offersAnyone ? all : all.filter(([choice]) => choice !== "anyone");
}

/**
 * Who can message the bot in one service, saved when picked. A refused read
 * (no edit access, no sandbox) draws nothing, its title with it.
 */
export function BotServiceAudience(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorServiceAudienceQuery["provider"];
}): ReactNode {
  const { bot, provider } = props;
  const read = useBotServiceAudienceQuery(bot, provider);
  const save = useBotServiceAudienceSave(bot, provider);
  // Holds the choice being saved, which is drawn until its save has settled.
  const slot = useWriteSlot<BotAudience["choice"]>();
  const phone = useBotEditorSheet();
  const [open, setOpen] = useState(false);
  const hostId = useMaybeEpicStore(
    (state) => state.chats.byId[bot.botChatId]?.hostId ?? null,
    null,
  );
  const teamBot = useHostOwnerTeamId(hostId) !== null;
  const audience = read.data;
  if (audience === undefined) {
    if (read.isError && isBotConnectorOutage(read.error))
      return (
        <ReadFailed
          text="Couldn’t load who can message."
          fetching={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      );
    return read.isLoading ? (
      <AgentSpinningDots
        className="my-3 self-start"
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    ) : null;
  }
  const saving = slot.holder;
  const choices = choicesOf(audience, teamBot);
  function pick(value: string): void {
    const choice = choices.find(([offered]) => offered === value)?.[0];
    if (audience === undefined || choice === undefined) return;
    const release = slot.take(choice);
    if (release === null) return;
    void save
      .mutateAsync({ choice, shown: audience })
      .catch(() => undefined)
      .finally(release);
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1 py-2.5">
      <h3 className="text-ui-sm text-foreground">
        {BOT_CONNECTION_COPY.audience}
      </h3>
      <div className="flex min-w-0 items-center gap-2">
        {saving === null ? null : (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
        )}
        <Select
          value={saving ?? audience.choice}
          open={open}
          onOpenChange={(next) => setOpen(next && saving === null)}
          onValueChange={pick}
        >
          <SelectTrigger
            size={phone ? "sm" : "xs"}
            aria-label={BOT_CONNECTION_COPY.audience}
            // Not `disabled`, which would drop the focus of whoever just picked.
            aria-disabled={saving !== null}
            aria-busy={saving !== null}
            className="min-w-0 pointer-coarse:min-h-11"
            // A closed list picks by a typed letter, which would save here
            // without the choices ever showing.
            onKeyDown={(event) => {
              if (
                event.key.length === 1 &&
                event.key !== " " &&
                !event.ctrlKey &&
                !event.metaKey
              )
                event.preventDefault();
            }}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {choices.map(([choice, label]) => (
              <SelectItem key={choice} value={choice}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {save.isError &&
      saving === null &&
      save.variables.choice !== audience.choice ? (
        <p role="alert" className="basis-full text-ui-xs text-destructive">
          Couldn’t save. Try again.
        </p>
      ) : null}
    </div>
  );
}

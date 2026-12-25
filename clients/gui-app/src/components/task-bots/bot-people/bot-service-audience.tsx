import type { ReactNode } from "react";
import type { ConnectorServiceAudienceQuery } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { ReadFailed } from "@/components/task-bots/bot-people/read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotServiceAudienceQuery,
  useBotServiceAudienceSave,
  type BotAudience,
} from "@/hooks/bot-connectors/use-bot-service-audience";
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
 * Who can message the bot in one service, saved when pressed. A refused read
 * (no edit access, no sandbox) draws nothing. Its rows reach the edges of
 * whatever holds it, which brings the frame and the title.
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
        className="mx-3.5 my-3 self-start"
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
    <div className="flex min-w-0 flex-col">
      <RadioGroup
        aria-label={BOT_CONNECTION_COPY.audience}
        aria-busy={saving !== null}
        value={saving ?? audience.choice}
        onValueChange={pick}
      >
        <div className="flex min-w-0 flex-col divide-y">
          {choices.map(([choice, label]) => (
            <label
              key={choice}
              className="flex min-w-0 items-center gap-2.5 px-3.5 py-3 text-ui-sm text-foreground"
            >
              <RadioGroupItem value={choice} />
              <span className="min-w-0 flex-1">{label}</span>
              {choice === saving ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                  tone="muted"
                />
              ) : null}
            </label>
          ))}
        </div>
      </RadioGroup>
      {save.isError &&
      saving === null &&
      save.variables.choice !== audience.choice ? (
        <p role="alert" className="px-3.5 pb-2.5 text-ui-xs text-destructive">
          Couldn’t save. Try again.
        </p>
      ) : null}
    </div>
  );
}

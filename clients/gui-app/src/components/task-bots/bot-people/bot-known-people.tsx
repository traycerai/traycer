import type { ReactNode } from "react";
import type { ConnectorBotPeopleQuery } from "@traycer/protocol/environment/connector-bot-people";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ReadFailed } from "@/components/task-bots/bot-people/read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotPeopleQuery,
  useBotPersonRemove,
  type BotPerson,
} from "@/hooks/bot-connectors/use-bot-people";
import { useWriteSlot } from "@/hooks/use-write-slot";

const ANSWER_LABELS: Readonly<Record<BotPerson["answer"], string>> = {
  yes: "Yes",
  yes_here: "Yes, this time",
  no: "No",
};

/** The answer and its day, with the year once that is not this one. */
function answerText({ answer, answeredAt }: BotPerson): string {
  const label = ANSWER_LABELS[answer];
  if (answeredAt === null) return label;
  const day = new Date(answeredAt);
  const thisYear = day.getFullYear() === new Date().getFullYear();
  return `${label}, ${day.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(thisYear ? {} : { year: "numeric" }),
  })}`;
}

function KnownPerson(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorBotPeopleQuery["provider"];
  readonly person: BotPerson;
  readonly locked: boolean;
}): ReactNode {
  const { bot, provider, person, locked } = props;
  const remove = useBotPersonRemove(bot, provider, person);
  const slot = useWriteSlot<"remove">();
  const removing = slot.holder !== null;
  const handle = person.username?.trim().replace(/^@/u, "") ?? "";
  const username = handle === "" ? null : `@${handle}`;
  const displayName = person.displayName?.trim() ?? "";
  const name =
    displayName === ""
      ? (username ?? `${connectorProviderLabel(provider)} account`)
      : displayName;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 py-2.5">
      <span className="min-w-0 flex-1 text-ui-sm wrap-anywhere text-foreground">
        <span className="font-semibold">{name}</span>{" "}
        <span className="text-ui-xs text-muted-foreground">
          {username === null || username === name ? null : `${username} · `}
          {answerText(person)}
        </span>
      </span>
      <Button
        type="button"
        size="default-touch"
        variant="outline"
        aria-label={`Remove ${name}`}
        disabled={locked}
        aria-disabled={removing}
        onClick={() => {
          const release = slot.take("remove");
          if (release === null) return;
          void remove
            .mutateAsync()
            .catch(() => undefined)
            .finally(release);
        }}
      >
        Remove
        {removing ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
      {remove.isError && !removing ? (
        <p role="alert" className="basis-full text-ui-xs text-destructive">
          Couldn’t remove {name}. Try again.
        </p>
      ) : null}
    </li>
  );
}

/**
 * Everyone the bot's team answered about in one service, each with Remove.
 * Draws nothing while there is nobody, and on a server without the list.
 */
export function BotKnownPeople(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorBotPeopleQuery["provider"];
  readonly locked: boolean;
}): ReactNode {
  const { bot, provider, locked } = props;
  const read = useBotPeopleQuery(bot, provider);
  const people = read.data;
  if (people === undefined) {
    return read.isError && isBotConnectorOutage(read.error) ? (
      <ReadFailed
        text="Couldn’t load the people you answered about."
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    ) : null;
  }
  if (people.length === 0) return null;
  // Jira's panel says "said yes to", which a list holding a No can't.
  const heading =
    provider === "jira" && people.every(({ answer }) => answer !== "no")
      ? "People you said yes to"
      : "People you answered about";
  return (
    <section
      aria-label={heading}
      className="flex min-w-0 flex-col border-t border-border/60"
    >
      <h3 className="pt-2.5 pb-1 text-ui-xs font-semibold text-muted-foreground">
        {heading}
      </h3>
      <ul className="flex min-w-0 flex-col divide-y divide-border">
        {people.map((person) => (
          <KnownPerson
            key={person.person}
            bot={bot}
            provider={provider}
            person={person}
            locked={locked}
          />
        ))}
      </ul>
    </section>
  );
}

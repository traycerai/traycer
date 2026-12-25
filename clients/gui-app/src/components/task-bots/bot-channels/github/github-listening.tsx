import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { Button } from "@/components/ui/button";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";
import { BotEditorOverlay } from "../../bot-editor-overlay";
import { ChannelSubmenu } from "../channel-submenu";
import { mentionText } from "../mention-model";
import {
  githubGoneLine,
  githubStoppedAccounts,
  type GithubBotName,
  type GithubBotStanding,
} from "./github-bot-row-model";
import {
  GithubRepositoriesMenu,
  type GithubChosenReach,
  type GithubMenuAccount,
} from "./github-repositories-menu";

const ROW = "flex min-w-0 items-center gap-3 px-3.5 py-2.5";

/** What the bot hears on GitHub, and from whom. */
export function GithubListening(props: {
  readonly bot: ConnectorBotKey;
  readonly standing: GithubBotStanding;
  readonly addresses: readonly string[];
  readonly accounts: readonly GithubMenuAccount[];
  readonly scopeKind: string;
  readonly locked: boolean;
  /** The last choice of repositories wasn't stored. */
  readonly refused: boolean;
  /** Null for a sheet, and while the row is being drawn. */
  readonly anchor: HTMLElement | null;
  readonly onReach: (reach: GithubChosenReach) => void;
  readonly onRename: (name: GithubBotName) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { bot, standing, addresses } = props;
  const { names, reach } = standing;
  const phone = useBotEditorSheet();
  const gone = githubGoneLine(reach);
  const named = addresses.length > 1;
  const title = (
    <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
      <span aria-hidden className="contents">
        <ConnectorMarkImage
          id="github"
          className="size-4"
          fallback={undefined}
        />
      </span>
      {COPY.listening}
    </span>
  );
  const body = (
    <div className={cn("flex min-w-0 flex-col", phone ? null : "-m-3")}>
      <h3 className="px-3.5 pt-2.5 pb-1 text-ui-xs font-semibold text-muted-foreground">
        {BOT_CONNECTION_COPY.audience}
      </h3>
      <BotServiceAudience bot={bot} provider="github" />
      <BotKnownPeople bot={bot} provider="github" />
      {named ? (
        <section
          aria-label={COPY.names}
          className="flex min-w-0 flex-col border-t pb-1"
        >
          <h3 className="px-3.5 pt-2.5 text-ui-xs font-semibold text-muted-foreground">
            {COPY.names}
          </h3>
          {names.map((name) => (
            <div key={name.installKey} className={ROW}>
              <TwoLines
                title={name.account}
                line={mentionText("github", name.name)}
                attention={false}
              />
              <Button
                type="button"
                variant="muted"
                size={phone ? "touch" : "sm"}
                aria-label={`${COPY.change} ${COPY.nameTitleIn(name.account)}`}
                disabled={props.locked}
                onClick={() => props.onRename(name)}
              >
                {COPY.change}
              </Button>
            </div>
          ))}
        </section>
      ) : null}
      {reach.kind === "removed" ? null : (
        <div className="flex min-w-0 flex-col border-t">
          <div className={ROW}>
            <TwoLines
              title={COPY.mentions}
              line={gone ?? (named ? null : (addresses.at(0) ?? null))}
              attention={gone !== null}
            />
            <GithubRepositoriesMenu
              bot={bot}
              accounts={props.accounts}
              scopeKind={props.scopeKind}
              reach={reach}
              disabled={props.locked}
              onChange={props.onReach}
            />
          </div>
          {props.refused ? (
            <p
              role="alert"
              className="px-3.5 pb-2.5 text-ui-xs text-destructive"
            >
              {COPY.saveFailed}
            </p>
          ) : null}
        </div>
      )}
      {githubStoppedAccounts(standing).map((account) => (
        <div key={account.linkId} className={cn(ROW, "border-t")}>
          <TwoLines title={account.name} line={account.line} attention />
        </div>
      ))}
    </div>
  );
  if (phone)
    return (
      <BotEditorOverlay title={title} onClose={props.onClose}>
        <div className="-mx-4 -mt-1 min-h-0 min-w-0 overflow-y-auto border-t">
          {body}
        </div>
      </BotEditorOverlay>
    );
  return props.anchor === null ? null : (
    <ChannelSubmenu
      anchor={props.anchor}
      name={COPY.listening}
      title={title}
      footer={null}
      onClose={props.onClose}
    >
      {body}
    </ChannelSubmenu>
  );
}

function TwoLines(props: {
  readonly title: string;
  readonly line: string | null;
  readonly attention: boolean;
}): ReactNode {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-ui-sm text-foreground">{props.title}</span>
      {props.line === null ? null : (
        <span
          className={cn(
            "text-ui-xs wrap-anywhere",
            props.attention
              ? "text-warning-foreground"
              : "text-muted-foreground",
          )}
        >
          {props.line}
        </span>
      )}
    </span>
  );
}

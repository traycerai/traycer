import { useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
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
import { focusOnMount } from "../listening/focus-on-mount";
import { mentionText } from "../mention-model";
import {
  githubGoneLine,
  githubStoppedAccounts,
  type GithubBotName,
  type GithubBotStanding,
} from "./github-bot-row-model";
import {
  GithubAllConversations,
  GithubConversations,
} from "./github-conversations";
import {
  GithubRepositoriesMenu,
  type GithubChosenReach,
  type GithubMenuAccount,
} from "./github-repositories-menu";
import { GithubTriggers } from "./github-triggers";
import type { GithubEventTriggers } from "./use-github-bot";

const ROW = "flex min-w-0 items-center gap-3 px-3.5 py-2.5";

interface MentionsProps {
  readonly bot: ConnectorBotKey;
  readonly accounts: readonly GithubMenuAccount[];
  readonly scopeKind: string;
  readonly locked: boolean;
  /** Why the last choice of repositories wasn't stored. */
  readonly refusal: string | null;
  readonly onReach: (reach: GithubChosenReach) => void;
}

/** What the bot hears on GitHub, and from whom. */
export function GithubListening(
  props: MentionsProps & {
    readonly standing: GithubBotStanding;
    readonly addresses: readonly string[];
    /** Null while they aren't read. */
    readonly triggers: GithubEventTriggers | null;
    /** Null for a sheet, and while the row is being drawn. */
    readonly anchor: HTMLElement | null;
    readonly onRename: (name: GithubBotName) => void;
    readonly onClose: () => void;
  },
): ReactNode {
  const { bot, standing, addresses } = props;
  const { names, reach } = standing;
  const phone = useBotEditorSheet();
  const [view, setView] = useState<"opened" | "all" | "returned">("opened");
  const all = view === "all";
  const named = addresses.length > 1;
  const title = (
    <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
      {all ? null : (
        <span aria-hidden className="contents">
          <ConnectorMarkImage
            id="github"
            className="size-4"
            fallback={undefined}
          />
        </span>
      )}
      {COPY.listening}
    </span>
  );
  const back = all ? (
    // A finger's target, without making the header taller.
    <span className={cn("flex shrink-0", phone ? "-my-2.5 -ml-3" : "-ml-1.5")}>
      <Button
        ref={focusOnMount}
        type="button"
        variant="ghost"
        size={phone ? "icon-sm-touch" : "icon-xs"}
        aria-label="Back"
        onClick={() => setView("returned")}
      >
        <ChevronLeft aria-hidden />
      </Button>
    </span>
  ) : null;
  const body = all ? (
    <div className={cn("flex min-w-0 flex-col", phone ? null : "-m-3")}>
      <GithubAllConversations bot={bot} locked={props.locked} />
    </div>
  ) : (
    // Without its first part the panel starts under the header's own line.
    <div
      className={cn(
        "flex min-w-0 flex-col has-[>:first-child>:last-child:empty]:*:nth-2:border-t-0",
        phone ? null : "-m-3",
      )}
    >
      <WhoCanMessage bot={bot} />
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
        <>
          <GithubMentions
            {...props}
            reach={reach}
            address={named ? null : (addresses.at(0) ?? null)}
          />
          <GithubTriggers
            bot={bot}
            triggers={props.triggers}
            locked={props.locked}
          />
          <GithubConversations
            bot={bot}
            locked={props.locked}
            returned={view === "returned"}
            onAll={() => setView("all")}
          />
        </>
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
      <BotEditorOverlay leading={back} title={title} onClose={props.onClose}>
        <div className="-mx-4 -mt-1 min-h-0 min-w-0 overflow-y-auto border-t">
          {body}
        </div>
      </BotEditorOverlay>
    );
  return props.anchor === null ? null : (
    <ChannelSubmenu
      anchor={props.anchor}
      name={COPY.listening}
      title={
        <span className="flex min-w-0 items-center gap-1">
          {back}
          {title}
        </span>
      }
      footer={null}
      tall
      onClose={props.onClose}
    >
      {body}
    </ChannelSubmenu>
  );
}

/**
 * Both parts draw nothing for someone who may not read them, and the title
 * goes with them.
 */
function WhoCanMessage({ bot }: { readonly bot: ConnectorBotKey }): ReactNode {
  return (
    <div className="flex min-w-0 flex-col has-[>:last-child:empty]:hidden">
      <h3 className="px-3.5 pt-2.5 pb-1 text-ui-xs font-semibold text-muted-foreground">
        {BOT_CONNECTION_COPY.audience}
      </h3>
      <div className="flex min-w-0 flex-col">
        <BotServiceAudience bot={bot} provider="github" />
        <BotKnownPeople bot={bot} provider="github" />
      </div>
    </div>
  );
}

/** Where the bot answers, and to what. */
function GithubMentions(
  props: MentionsProps & {
    readonly reach: GithubChosenReach;
    /** Null while each account has an address of its own. */
    readonly address: string | null;
  },
): ReactNode {
  const { reach, refusal } = props;
  const gone = githubGoneLine(reach);
  return (
    <div className="flex min-w-0 flex-col border-t">
      <div className={ROW}>
        <TwoLines
          title={COPY.mentions}
          line={gone ?? props.address}
          attention={gone !== null}
        />
        <GithubRepositoriesMenu
          bot={props.bot}
          accounts={props.accounts}
          scopeKind={props.scopeKind}
          reach={reach}
          disabled={props.locked}
          onChange={props.onReach}
        />
      </div>
      {refusal === null ? null : (
        <p role="alert" className="px-3.5 pb-2.5 text-ui-xs text-destructive">
          {refusal}
        </p>
      )}
    </div>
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

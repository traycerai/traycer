import type { ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import {
  githubPickedLabel,
  type GithubBotReach,
  type GithubBotRepository,
} from "./github-bot-row-model";

/** As many as one write may name. */
const MOST = 128;

/** A GitHub account whose repositories can be ticked. */
export interface GithubMenuAccount {
  readonly installKey: string;
  readonly account: string;
}

export type GithubChosenReach = Exclude<
  GithubBotReach,
  { readonly kind: "removed" }
>;

interface MenuProps {
  readonly bot: ConnectorBotKey;
  readonly accounts: readonly GithubMenuAccount[];
  /** What the service calls the kind of place its options list. */
  readonly scopeKind: string;
  readonly reach: GithubChosenReach;
  readonly disabled: boolean;
  readonly onChange: (reach: GithubChosenReach) => void;
}

function same(left: GithubBotRepository, right: GithubBotRepository): boolean {
  return (
    left.installKey === right.installKey && left.scopeKey === right.scopeKey
  );
}

/** Where the bot's name works: everywhere, or in the repositories ticked. */
export function GithubRepositoriesMenu(props: MenuProps): ReactNode {
  const { accounts, reach } = props;
  const phone = useBotEditorSheet();
  const everywhere = reach.kind === "everywhere";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={phone ? "touch" : "sm"}
          className="max-w-1/2 min-w-0 shrink-0"
          disabled={props.disabled}
        >
          <span className="min-w-0 truncate">
            {everywhere
              ? COPY.allRepositories
              : githubPickedLabel(reach.repositories).replace(
                  /^[^/]+\/([^/]+)$/,
                  "$1",
                )}
          </span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max max-w-80 min-w-56">
        <DropdownMenuItem
          aria-current={everywhere}
          onSelect={() => {
            if (!everywhere) props.onChange({ kind: "everywhere" });
          }}
        >
          <span className="min-w-0 flex-1">{COPY.allRepositories}</span>
          {everywhere ? <Check aria-hidden /> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {accounts.map((account) => (
          <AccountRepositories
            key={account.installKey}
            {...props}
            account={account}
            named={accounts.length > 1}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountRepositories(
  props: MenuProps & {
    readonly account: GithubMenuAccount;
    /** Its name stands over its repositories, among those of others. */
    readonly named: boolean;
  },
): ReactNode {
  const { bot, reach } = props;
  const { installKey, account } = props.account;
  const places = useBotTriggerScopeOptions({
    bot,
    provider: "github",
    installKey,
    scopeKind: props.scopeKind,
    enabled: true,
  });
  const picked = reach.kind === "picked" ? reach.repositories : [];
  return (
    <>
      {props.named ? (
        <DropdownMenuLabel className="wrap-anywhere">
          <span className="tracking-normal normal-case">{account}</span>
        </DropdownMenuLabel>
      ) : null}
      {listed(installKey, places, picked).map((repository) => {
        // A transfer keeps the repository id, so picking its new owner replaces the old pick.
        const previous = picked.find(
          (item) => item.scopeKey === repository.scopeKey,
        );
        const checked = previous?.installKey === installKey;
        return (
          <DropdownMenuCheckboxItem
            key={repository.scopeKey}
            indicator="box"
            checked={checked}
            // The last tick stays: without it the name would work nowhere.
            disabled={
              checked
                ? picked.length === 1
                : previous === undefined && picked.length >= MOST
            }
            // The menu stays open: several can be ticked in a row.
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() => {
              const others = picked.filter((item) => item !== previous);
              props.onChange({
                kind: "picked",
                repositories: checked ? others : [...others, repository],
              });
            }}
          >
            <span className="min-w-0 flex-1 truncate">{repository.label}</span>
            {repository.connected ? null : (
              <span className="shrink-0 text-ui-xs text-warning-foreground">
                {GITHUB_ACCOUNT_COPY.disconnected}
              </span>
            )}
          </DropdownMenuCheckboxItem>
        );
      })}
      <ListEnd places={places} />
    </>
  );
}

/** A ticked repository GitHub no longer gives stays, so it can be unticked. */
function listed(
  installKey: string,
  places: BotTriggerScopeOptions,
  picked: readonly GithubBotRepository[],
): readonly GithubBotRepository[] {
  const repositories = places.options
    .filter(({ key }) => key !== "all")
    .map(({ key, label }) => ({
      installKey,
      scopeKey: key,
      label,
      connected: true,
    }));
  return [
    ...repositories,
    ...picked
      .filter(
        (item) =>
          item.installKey === installKey &&
          !repositories.some((repository) => same(repository, item)),
      )
      .map((item) =>
        places.whole !== null &&
        !places.whole.some(({ key }) => key === item.scopeKey)
          ? { ...item, connected: false }
          : item,
      ),
  ];
}

function ListEnd({
  places,
}: {
  readonly places: BotTriggerScopeOptions;
}): ReactNode {
  const { retry } = places;
  if (places.status === "loading" || places.loadingMore)
    return (
      <div role="status" aria-label="Loading" className="px-1.5 py-1">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      </div>
    );
  if (retry !== null)
    return <EndItem label={GITHUB_ACCOUNT_COPY.tryAgain} onPress={retry} />;
  return places.hasMore ? (
    <EndItem label="Show more" onPress={() => void places.loadMore()} />
  ) : null;
}

function EndItem(props: {
  readonly label: string;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <DropdownMenuItem
      onSelect={(event) => {
        event.preventDefault();
        props.onPress();
      }}
    >
      {props.label}
    </DropdownMenuItem>
  );
}

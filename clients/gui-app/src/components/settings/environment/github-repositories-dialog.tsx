import type { ReactNode } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import {
  GITHUB_REPOSITORY_NAMES_MAX,
  type GithubRepositoryNames,
} from "@traycer/protocol/environment/github-accounts";
import {
  githubAccountName,
  githubRepositoryNamesShown,
} from "@traycer/protocol/environment/github-account-view";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { UseQueryResult } from "@tanstack/react-query";
import { ConnectorLine } from "./connector-list-row";
import {
  GithubDialog,
  GithubDialogAside,
  GithubRows,
  OnGithub,
} from "./github-dialog";

/** The names of a connected account's repositories. */
export function GithubRepositoriesDialog(props: {
  readonly account: GithubConnectorAccount;
  readonly names: UseQueryResult<GithubRepositoryNames>;
  /** Null for a person who can't change them. */
  readonly onChange: (() => void) | null;
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
}): ReactNode {
  const { account, onChange } = props;
  const { data, isFetching, refetch } = props.names;
  return (
    <GithubDialog
      title={COPY.repositoriesOf(githubAccountName(account.accountLogin))}
      size="question"
      returnFocusTo={props.returnFocusTo}
      onClose={props.onClose}
      footer={
        <>
          {onChange === null ? null : (
            <GithubDialogAside>
              <Button
                type="button"
                variant="outline"
                size="two-line"
                onClick={onChange}
              >
                <ChangeRepositoriesLabel
                  alsoIn={data?.alsoIn ?? account.alsoIn ?? []}
                />
                <OnGithub />
              </Button>
            </GithubDialogAside>
          )}
          <Button type="button" size="default-touch" onClick={props.onClose}>
            {COPY.done}
          </Button>
        </>
      }
    >
      {data === undefined ? (
        <UnreadNames reading={isFetching} onRetry={() => void refetch()} />
      ) : (
        <Names names={data} count={account.repositoryCount} />
      )}
    </GithubDialog>
  );
}

/** "Change repositories", and the other environments that changes. */
function ChangeRepositoriesLabel(props: {
  readonly alsoIn: readonly string[];
}): ReactNode {
  return (
    <span className="flex min-w-0 flex-col">
      {COPY.changeRepositories}
      {props.alsoIn.length === 0 ? null : (
        <span className="text-ui-xs font-normal whitespace-normal text-muted-foreground">
          {COPY.alsoChanges(props.alsoIn)}
        </span>
      )}
    </span>
  );
}

function UnreadNames(props: {
  readonly reading: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.reading) return <MutedAgentSpinner />;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <ConnectorLine tone="failed">{COPY.noAnswer}</ConnectorLine>
      <Button
        type="button"
        variant="outline"
        size="default-touch"
        onClick={props.onRetry}
      >
        {COPY.tryAgain}
      </Button>
    </div>
  );
}

function Names(props: {
  readonly names: GithubRepositoryNames;
  readonly count: number | null;
}): ReactNode {
  const { names, rest } = githubRepositoryNamesShown(
    props.names,
    props.count,
    GITHUB_REPOSITORY_NAMES_MAX,
  );
  if (names.length === 0) return null;
  return (
    <GithubRows label={null}>
      {names.map((name) => (
        <li key={name} className="wrap-anywhere">
          {name}
        </li>
      ))}
      {rest === null ? null : <li className="text-muted-foreground">{rest}</li>}
    </GithubRows>
  );
}

import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { OnGithub } from "@/components/settings/environment/github-dialog";
import { useOpenGithubPage } from "@/components/settings/environment/use-github-account-page";
import { Button } from "@/components/ui/button";
import { useGithubRepositoryReachQuery } from "@/hooks/environment/use-github-accounts";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { ProposalDismissButton } from "./connector-proposal-card";
import {
  proposalFindUnitId,
  proposedRepositoryTitle,
} from "./proposal-card-text";
import { REQUEST_PRIMARY_TARGET } from "./request-look";
import type { RenderProposalRequest } from "./request-shell";

export type ProposedRepository = NonNullable<
  ConnectorProposalStamp["repository"]
>;

interface RepositoryCardProps {
  readonly blockId: string;
  readonly repository: ProposedRepository;
  readonly renderRequest: RenderProposalRequest | undefined;
}

/** The card's Dismiss. Null where the person can't close it. */
interface CardDismiss {
  readonly disabled: boolean;
  readonly onDismiss: () => void;
}

/** The card once the repository is there. Every reader sees it so. */
export function AddedRepositoryCard(props: RepositoryCardProps): ReactNode {
  return (
    <RepositoryCard
      {...props}
      place={null}
      added
      action={null}
      dismiss={null}
    />
  );
}

/** The computer's answer to "bots reach the repository". False: not saved. */
export type TellReached = () => Promise<boolean>;

/** The card until the repository is there. */
export function AskedRepositoryCard(
  props: RepositoryCardProps & {
    readonly environmentId: string | null;
    /** Null while the account can't be read. */
    readonly account: GithubConnectorAccount | null;
    readonly connection: Pick<GithubConnection, "row" | "scope" | "waiting">;
    /** Null for who may not change connectors: they see the title alone. */
    readonly dismiss: CardDismiss | null;
    /** Null while the card's computer can't be told; the answer waits for it. */
    readonly tellReached: TellReached | null;
  },
): ReactNode {
  const { environmentId, account, connection, dismiss } = props;
  const openPage = useOpenGithubPage(connection);
  if (dismiss === null || environmentId === null || account === null)
    return (
      <RepositoryCard {...props} place={null} added={false} action={null} />
    );
  const { alsoIn, manageUrl } = account;
  return (
    <ReachedOrAsked
      {...props}
      environmentId={environmentId}
      place={
        alsoIn?.length
          ? `${COPY.cardPlace} · ${COPY.alsoChanges(alsoIn)}`
          : COPY.cardPlace
      }
      action={
        manageUrl === null
          ? null
          : { onPress: () => openPage(account, manageUrl) }
      }
    />
  );
}

function ReachedOrAsked(
  props: RepositoryCardProps & {
    readonly environmentId: string;
    readonly place: string;
    readonly action: { readonly onPress: () => void } | null;
    readonly dismiss: CardDismiss | null;
    readonly tellReached: TellReached | null;
  },
): ReactNode {
  const { data, dataUpdatedAt } = useGithubRepositoryReachQuery(
    props.environmentId,
    props.repository,
  );
  const reached = data?.reached === true;
  useTellReached(reached ? dataUpdatedAt : null, props.tellReached);
  return reached ? (
    <AddedRepositoryCard {...props} />
  ) : (
    <RepositoryCard {...props} added={false} />
  );
}

const TELL_AGAIN_AFTER_MS = [2_000, 10_000, 30_000];

/**
 * Tells the card's computer that bots reach the repository, until it has saved
 * that. After the last wait the next return to the app tries again: it brings a
 * later answer. `reachedAt`: when GitHub last said so, null while it doesn't.
 */
function useTellReached(
  reachedAt: number | null,
  tellReached: TellReached | null,
): void {
  const saved = useRef(false);
  const tell = useEffectEvent(
    async (): Promise<boolean> => tellReached !== null && (await tellReached()),
  );
  const canTell = tellReached !== null;
  useEffect(() => {
    if (reachedAt === null || !canTell) return;
    let left = false;
    let timer: number | undefined;
    const attempt = async (failures: number): Promise<void> => {
      if (saved.current) return;
      if (await tell()) {
        saved.current = true;
        return;
      }
      const wait = TELL_AGAIN_AFTER_MS.at(failures);
      if (left || wait === undefined) return;
      timer = window.setTimeout(() => void attempt(failures + 1), wait);
    };
    void attempt(0);
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, [reachedAt, canTell]);
}

function RepositoryCard(
  props: RepositoryCardProps & {
    readonly place: string | null;
    readonly added: boolean;
    readonly action: { readonly onPress: () => void } | null;
    readonly dismiss: CardDismiss | null;
  },
): ReactNode {
  const { renderRequest, place, added, action, dismiss } = props;
  const title = proposedRepositoryTitle(props.repository);
  const focused = renderRequest !== undefined;
  const buttons =
    action === null && dismiss === null ? null : (
      <>
        {action === null ? null : (
          <Button
            type="button"
            size="sm"
            className={focused ? REQUEST_PRIMARY_TARGET : undefined}
            onClick={action.onPress}
          >
            {COPY.changeRepositories}
            <OnGithub />
          </Button>
        )}
        {dismiss === null ? null : (
          <ProposalDismissButton focused={focused} {...dismiss} />
        )}
      </>
    );
  const heading = (
    <span className="flex min-w-0 flex-[1_1_12ch] flex-col">
      <span
        data-chat-find-unit={proposalFindUnitId(props.blockId)}
        className="font-medium wrap-anywhere"
      >
        {title}
      </span>
      {place === null ? null : (
        <span className="text-ui-xs text-muted-foreground wrap-anywhere">
          {place}
        </span>
      )}
    </span>
  );
  if (renderRequest !== undefined)
    return renderRequest({
      kind: "Connector",
      readOnly: buttons === null,
      subject: title,
      verdict: added ? COPY.cardDone : null,
      body: <div data-testid="connector-proposal">{heading}</div>,
      footer: buttons,
    });
  return (
    <div
      data-testid="connector-proposal"
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-wrap items-center gap-2.5 rounded-lg border border-input bg-card px-3 py-2.5 text-ui-sm"
    >
      <ConnectorMarkImage
        id="github"
        className="size-4 shrink-0"
        fallback={null}
      />
      {heading}
      {added ? (
        <span role="status">
          <ConnectorLine tone="done">{COPY.cardDone}</ConnectorLine>
        </span>
      ) : (
        buttons
      )}
    </div>
  );
}

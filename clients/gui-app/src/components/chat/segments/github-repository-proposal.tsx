import { CONNECTOR_ACTION, CONNECTOR_DISMISS } from "./request-look";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import { OnGithub } from "@/components/settings/environment/github-dialog";
import { useOpenGithubPage } from "@/components/settings/environment/use-github-account-page";
import { Button } from "@/components/ui/button";
import { useGithubRepositoryReachQuery } from "@/hooks/environment/use-github-accounts";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { ConnectorIdentity, ServiceCardFrame } from "./service-card";
import {
  proposalFindUnitId,
  proposedRepositoryTitle,
} from "./proposal-card-text";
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

  const buttons =
    action === null && dismiss === null ? null : (
      <>
        {dismiss === null ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={action === null ? CONNECTOR_ACTION : CONNECTOR_DISMISS}
            disabled={dismiss.disabled}
            onClick={dismiss.onDismiss}
          >
            Not now
          </Button>
        )}
        {action === null ? null : (
          <Button
            type="button"
            size="chip"
            className={CONNECTOR_ACTION}
            onClick={action.onPress}
          >
            {COPY.changeRepositories}
            <OnGithub />
          </Button>
        )}
      </>
    );
  const heading = (
    <ConnectorIdentity name="GitHub" catalogueId="github">
      <span
        data-chat-find-unit={proposalFindUnitId(props.blockId)}
        className="text-ui font-semibold wrap-anywhere"
      >
        {title}
      </span>
      {place === null ? null : (
        <span className="block text-ui-xs text-muted-foreground wrap-anywhere">
          {place}
        </span>
      )}
      {added ? (
        <span role="status">
          <ConnectorLine tone="done">{COPY.cardDone}</ConnectorLine>
        </span>
      ) : null}
    </ConnectorIdentity>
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
    <div data-testid="connector-proposal" data-mobile-shell-touch-scope="">
      <ServiceCardFrame
        label="Proposed connector"
        needsAnswer={buttons !== null}
        settled={added}
        actions={buttons}
        details={null}
      >
        {heading}
      </ServiceCardFrame>
    </div>
  );
}

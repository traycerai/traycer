import { useId, useState, type ReactNode } from "react";
import { ConnectorRevisionConflictError } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  GITHUB_ACCOUNT_COPY,
  GITHUB_CONNECT_COPY,
  githubUnlinkCost,
  type GithubPersonLink,
} from "@traycer/protocol/environment/connector-installs";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useGithubPersonLinkQuery,
  useGithubPersonUnlinkMutation,
} from "@/hooks/environment/use-github-person-link";
import { useWriteSlot } from "@/hooks/use-write-slot";

/** The person's own GitHub link; nothing while they have none. */
export function GithubPersonSection() {
  const viewerId = useCloudChatViewerId();
  return <ViewerGithubPerson key={viewerId} viewerId={viewerId} />;
}

function ViewerGithubPerson({ viewerId }: { readonly viewerId: string }) {
  const query = useGithubPersonLinkQuery(viewerId);
  if (query.data) return <LinkedGithub viewerId={viewerId} link={query.data} />;
  // A retry clears `isError` while it reads; `isFetched` stays.
  if (!query.isFetched || query.data === null) return null;
  return (
    <SectionFrame>
      <p role="alert" className="min-w-0 grow text-ui-sm">
        Couldn&apos;t load your GitHub account.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        {query.isFetching ? <MutedAgentSpinner /> : null}
        Try again
      </Button>
    </SectionFrame>
  );
}

/** Leaves with the link, so a refusal is not shown under a later one. */
function LinkedGithub({
  viewerId,
  link,
}: {
  readonly viewerId: string;
  readonly link: GithubPersonLink;
}) {
  const unlink = useGithubPersonUnlinkMutation(viewerId);
  const slot = useWriteSlot<"unlink">();
  const [asked, setAsked] = useState<{
    readonly version: string;
    readonly opener: HTMLElement;
  } | null>(null);
  // A question about a link that has changed since is not asked any more.
  if (asked !== null && asked.version !== link.version) setAsked(null);
  const busy = slot.holder !== null;
  function confirm(version: string) {
    const release = slot.take("unlink");
    if (release === null) return;
    setAsked(null);
    void unlink
      .mutateAsync(version)
      .catch(() => undefined)
      .finally(release);
  }
  return (
    <SectionFrame>
      <span className="min-w-0 grow wrap-anywhere text-ui-sm">
        {link.login === null ? GITHUB_ACCOUNT_COPY.account : `@${link.login}`}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={(event) =>
          setAsked({ version: link.version, opener: event.currentTarget })
        }
      >
        {busy ? <MutedAgentSpinner /> : null}
        {GITHUB_ACCOUNT_COPY.confirmUnlink}
      </Button>
      {unlink.isError ? (
        <p role="alert" className="w-full text-ui-xs text-muted-foreground">
          {unlink.error instanceof ConnectorRevisionConflictError
            ? GITHUB_CONNECT_COPY.changed
            : GITHUB_CONNECT_COPY.unlinkFailed}
        </p>
      ) : null}
      <ConfirmDestructiveDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        returnFocusTo={asked?.opener}
        title={
          link.login === null
            ? GITHUB_ACCOUNT_COPY.unlinkTitle
            : GITHUB_ACCOUNT_COPY.unlinkTitleFor(link.login)
        }
        description={githubUnlinkCost(link.environments)}
        actionLabel={GITHUB_ACCOUNT_COPY.confirmUnlink}
        isPending={busy}
        cascadeSummary={null}
        blockedReason={null}
        onConfirm={() => {
          if (asked !== null) confirm(asked.version);
        }}
      />
    </SectionFrame>
  );
}

function SectionFrame({ children }: { readonly children: ReactNode }) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-3 border-b border-border/60 px-5 py-4"
    >
      <h2 id={heading} className="text-ui font-medium">
        GitHub for bots and sandboxes
      </h2>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {children}
      </div>
    </section>
  );
}

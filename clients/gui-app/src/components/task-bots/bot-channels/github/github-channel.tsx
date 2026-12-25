import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotRemoveLine,
} from "@traycer/protocol/environment/connector-github-bot";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  GithubNameTakenError,
  useGithubBotRemove,
  useGithubBotRename,
  type GithubNameTarget,
} from "@/hooks/bot-connectors/use-github-bot-writes";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { ServiceRowButton } from "../service-row";
import {
  GithubBotRow,
  GithubRowExit,
  GithubStatusRow,
  type GithubGiveUpFailure,
} from "./github-bot-row";
import {
  githubBotAddresses,
  type GithubBotStanding,
  type GithubDrawnRow,
} from "./github-bot-row-model";
import { GithubListening } from "./github-listening";
import { GithubNameWindow } from "./github-name-window";
import type {
  GithubChosenReach,
  GithubMenuAccount,
} from "./github-repositories-menu";

/** A name to change, in one account or in all that share it. */
interface Renaming {
  readonly name: string;
  readonly targets: readonly GithubNameTarget[];
  /** The account, when each has a name of its own. */
  readonly account: string | null;
  /** What the window gives the focus back to. */
  readonly opener: HTMLElement | null;
}

/** GitHub's row in a bot's Channels, with its panel and its windows. */
export function GithubChannel(props: {
  readonly bot: ConnectorBotKey;
  readonly standing: GithubBotStanding;
  readonly view: GithubDrawnRow;
  /** The accounts the bot can answer in. */
  readonly accounts: readonly GithubMenuAccount[];
  readonly scopeKind: string;
  readonly canEdit: boolean;
  readonly canConnect: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: it can still be taken off GitHub. */
  readonly removalsOnly: boolean;
  /** The last choice of repositories wasn't stored. */
  readonly refused: boolean;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
  readonly onReach: (reach: GithubChosenReach) => void;
  /** The panel closed, and what it said about `refused` with it. */
  readonly onPanelClosed: () => void;
  readonly onRetry: () => void;
  readonly onConnect: () => void;
  /** Opens an account's page on GitHub. */
  readonly onPage: (linkId: string, url: string) => void;
  /** Null while something else of GitHub's is under way. */
  readonly onGiveUp: ((linkId: string) => void) | null;
  readonly notGivenUp: GithubGiveUpFailure | null;
}): ReactNode {
  const { bot, standing, locked, canEdit, removalsOnly } = props;
  const [listening, setListening] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [removing, setRemoving] = useState<{
    readonly opener: HTMLElement | null;
  } | null>(null);
  const remove = useGithubBotRemove(bot);
  const removeSlot = useWriteSlot<"remove">();
  const removingNow = removeSlot.holder !== null;
  const copy = useCopy();
  const { botName, triggers, names } = standing;
  const addresses = githubBotAddresses(standing);
  const first = names.at(0);
  const edits = canEdit && !removalsOnly;
  const closePanel = (): void => {
    setListening(false);
    props.onPanelClosed();
  };
  return (
    <>
      <GithubBotRow
        view={props.view}
        addresses={addresses}
        menu={
          edits
            ? {
                expanded: listening,
                disabled: locked,
                setAnchor,
                onPress: () =>
                  props.leave(() => {
                    if (listening) closePanel();
                    else setListening(true);
                  }),
              }
            : null
        }
        canEdit={canEdit}
        canConnect={props.canConnect}
        removalsOnly={removalsOnly}
        busy={removingNow || locked}
        notGivenUp={props.notGivenUp}
        acts={{
          copy,
          changeName:
            edits && addresses.length === 1 && first !== undefined
              ? (opener) =>
                  setRenaming({
                    name: first.name,
                    targets: names,
                    account: null,
                    opener,
                  })
              : null,
          remove: (opener) => setRemoving({ opener }),
          retry: props.onRetry,
          connect: props.onConnect,
          giveUp: props.onGiveUp,
          page: props.onPage,
        }}
      />
      {listening && edits ? (
        <GithubListening
          bot={bot}
          standing={standing}
          addresses={addresses}
          accounts={props.accounts}
          scopeKind={props.scopeKind}
          locked={locked}
          refused={props.refused}
          anchor={anchor}
          onReach={props.onReach}
          onRename={(name) => {
            closePanel();
            setRenaming({
              name: name.name,
              targets: [name],
              account: name.account,
              opener: anchor,
            });
          }}
          onClose={closePanel}
        />
      ) : null}
      {renaming === null ? null : (
        <GithubRename
          key={renaming.targets.map(({ installKey }) => installKey).join(",")}
          bot={bot}
          {...renaming}
          onClose={() =>
            setRenaming((current) => (current === renaming ? null : current))
          }
        />
      )}
      <ConfirmDestructiveDialog
        open={removing !== null}
        returnFocusTo={removing?.opener}
        onOpenChange={(open) => {
          if (open) return;
          setRemoving(null);
          if (remove.isError) remove.reset();
        }}
        title={COPY.removeTitle(botName)}
        description={githubBotRemoveLine(
          triggers === null ? null : triggers.on + triggers.paused,
          addresses,
        )}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={removingNow}
        blockedReason={null}
        onConfirm={() => {
          const release = removeSlot.take("remove");
          if (release === null) return;
          void remove
            .mutateAsync()
            .then(() => setRemoving(null))
            .catch(() => undefined)
            .finally(release);
        }}
      >
        {remove.isError ? (
          <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
            {COPY.removeFailed(botName)}
          </p>
        ) : null}
      </ConfirmDestructiveDialog>
    </>
  );
}

function useCopy(): (text: string) => void {
  return useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy. Try again."),
  }).copy;
}

function GithubRename(
  props: Renaming & {
    readonly bot: ConnectorBotKey;
    readonly onClose: () => void;
  },
): ReactNode {
  const { onClose, targets } = props;
  const rename = useGithubBotRename(props.bot);
  const slot = useWriteSlot<"rename">();
  const current = normalizeConnectorMentionName(props.name);
  return (
    <GithubNameWindow
      name={props.name}
      account={props.account}
      refusal={
        rename.isError ? refusalOf(rename.error, rename.variables.name) : null
      }
      pending={slot.holder !== null}
      returnFocusTo={props.opener}
      onEdit={() => {
        if (rename.isError) rename.reset();
      }}
      onSave={(raw) => {
        const name = normalizeConnectorMentionName(raw);
        if (name === "") return;
        if (name === current) {
          onClose();
          return;
        }
        const release = slot.take("rename");
        if (release === null) return;
        void rename
          .mutateAsync({ name, targets })
          .then(onClose)
          .catch(() => undefined)
          .finally(release);
      }}
      onClose={onClose}
    />
  );
}

function refusalOf(error: Error, name: string): string {
  return error instanceof GithubNameTakenError
    ? COPY.nameTaken(name, error.account)
    : COPY.saveFailed;
}

/** GitHub couldn't be added: the press that failed, once more or not at all. */
export function GithubAddFailedRow(props: {
  readonly disabled: boolean;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <GithubStatusRow
      status={{ tone: "attention", text: COPY.addFailed }}
      menu={null}
      notice={null}
      button={
        <ServiceRowButton
          quiet={false}
          disabled={props.disabled}
          onClick={props.onRetry}
        >
          {GITHUB_ACCOUNT_COPY.tryAgain}
        </ServiceRowButton>
      }
    >
      <GithubRowExit
        label={CONNECTOR_LIST_COPY.dismiss}
        disabled={false}
        onPress={props.onDismiss}
      />
    </GithubStatusRow>
  );
}

/** For someone who may not change connectors: who can, and what to ask. */
export function GithubAskRow(props: {
  readonly line: string;
  readonly request: string;
  readonly onDismiss: () => void;
}): ReactNode {
  const copy = useCopy();
  return (
    <GithubStatusRow
      status={{ tone: "plain", text: props.line }}
      menu={null}
      notice={null}
      button={
        <ServiceRowButton quiet={false} onClick={() => copy(props.request)}>
          {COPY.copyRequest}
        </ServiceRowButton>
      }
    >
      <GithubRowExit
        label={CONNECTOR_LIST_COPY.dismiss}
        disabled={false}
        onPress={props.onDismiss}
      />
    </GithubStatusRow>
  );
}

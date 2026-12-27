import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  GITHUB_BOT_COPY as COPY,
  githubBotRemoveLine,
} from "@traycer/protocol/environment/connector-github-bot";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  useBotServiceName,
  type BotServiceName,
} from "@/hooks/bot-connectors/use-bot-service-name";
import {
  GithubNameTakenError,
  useGithubBotRemove,
  useGithubUnread,
  useGithubBotRename,
  type GithubNameTarget,
} from "@/hooks/bot-connectors/use-github-bot-writes";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { GithubDirectConnect } from "@/stores/settings/github-accounts-store";
import type { ChannelRowMenu } from "../channel-row";
import { ServiceRowButton } from "../service-row";
import { ServiceNameDialog } from "../service-name-window";
import { GithubBotRow, GithubRowExit, GithubStatusRow } from "./github-bot-row";
import {
  githubBotAddresses,
  rowOpens,
  type GithubBotStanding,
  type GithubDrawnRow,
} from "./github-bot-row-model";
import { GithubListening } from "./github-listening";
import { GithubNameWindow } from "./github-name-window";
import { GithubTripRow } from "./github-trip-row";
import type {
  GithubChosenReach,
  GithubMenuAccount,
} from "./github-repositories-menu";
import type { GithubEventTriggers } from "./use-github-bot";
import type { GithubTrip, GithubTrips } from "./use-github-trip";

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
  /** Null while they aren't read. */
  readonly triggers: GithubEventTriggers | null;
  /** The accounts the bot can answer in. */
  readonly accounts: readonly GithubMenuAccount[];
  readonly scopeKind: string;
  readonly canEdit: boolean;
  /** Whether they can see what it hears, also without `canEdit`. */
  readonly opens: boolean;
  readonly canConnect: boolean;
  /** Something else about the bot is being saved. */
  readonly locked: boolean;
  /** Its computer is gone: it can still be taken off GitHub. */
  readonly removalsOnly: boolean;
  /** Why the last choice of repositories wasn't stored. */
  readonly refusal: string | null;
  /** Runs `then` once the panel that is open lets go. */
  readonly leave: (then: () => void) => void;
  readonly onReach: (reach: GithubChosenReach) => void;
  /** The panel closed, and what it said about `refusal` with it. */
  readonly onPanelClosed: () => void;
  readonly onRetry: () => void;
  readonly trips: GithubTrips;
  /** The connecting to tell about here. Null while there is none. */
  readonly trip: GithubTrip | null;
  /** Does what an account's own button says. */
  readonly onConnect: (linkId: string, action: GithubAccountAction) => void;
  /** Connects an account, as the tile does. Null while it can't be done here. */
  readonly onAdd: (() => void) | null;
  readonly onReconnect: () => void;
  /** Takes an account that couldn't be connected further. */
  readonly onGoOn: (
    connect: GithubDirectConnect,
    action: GithubAccountAction,
  ) => void;
}): ReactNode {
  const { bot, standing, locked, canEdit, removalsOnly, trip, trips } = props;
  const [listening, setListening] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [removing, setRemoving] = useState<{
    readonly opener: HTMLElement | null;
  } | null>(null);
  const copy = useCopy();
  const edits = canEdit && !removalsOnly;
  const busy = removing !== null || locked;
  const rename = useGithubNameChoice({
    bot,
    standing,
    edits,
    disabled: busy,
    onConnect: props.onReconnect,
  });
  const { addresses } = rename;
  const closePanel = (): void => {
    setListening(false);
    props.onPanelClosed();
  };
  const menu: ChannelRowMenu | null = props.opens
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
    : null;
  return (
    <>
      {trip === null ? (
        <GithubBotRow
          view={
            rename.pending
              ? {
                  ...props.view,
                  status: {
                    tone: "waiting",
                    renaming: true,
                    text: "Renaming in GitHub…",
                  },
                }
              : props.view
          }
          addresses={addresses}
          bot={bot}
          menu={menu}
          canEdit={canEdit}
          canConnect={props.canConnect}
          removalsOnly={removalsOnly}
          busy={busy}
          connecting={trips.busy}
          failure={trips.failure}
          acts={{
            copy,
            changeName: rename.shared,
            remove: (opener) => setRemoving({ opener }),
            retry: props.onRetry,
            connect: props.onConnect,
            giveUp: trips.giveUp,
            page: trips.open,
          }}
        />
      ) : (
        <GithubTripRow
          trip={trip}
          trips={trips}
          locked={locked}
          environment={standing.environment}
          onAdd={props.onAdd}
          onGoOn={props.onGoOn}
          menu={rowOpens(props.view) ? menu : null}
        />
      )}
      {listening && props.opens ? (
        <GithubListening
          bot={bot}
          standing={standing}
          addresses={addresses}
          triggers={props.triggers}
          accounts={props.accounts}
          scopeKind={props.scopeKind}
          locked={locked || !canEdit}
          refusal={props.refusal}
          anchor={anchor}
          onReach={props.onReach}
          onRename={(name) => {
            closePanel();
            rename.open({
              name: name.name,
              targets: [name],
              account: name.account,
              opener: anchor,
            });
          }}
          onClose={closePanel}
        />
      ) : null}
      {rename.dialog}
      {removing ? (
        <GithubRemoveQuestion
          bot={bot}
          opener={removing.opener}
          botName={standing.botName}
          addresses={addresses}
          triggers={
            standing.triggers === null
              ? null
              : standing.triggers.on + standing.triggers.paused
          }
          close={() => setRemoving(null)}
        />
      ) : null}
    </>
  );
}

export function GithubRemoveQuestion({
  bot,
  opener,
  addresses,
  botName,
  triggers,
  close,
}: {
  readonly bot: ConnectorBotKey;
  readonly opener: HTMLElement | null;
  readonly addresses: readonly string[];
  readonly botName: string;
  readonly triggers: number | null;
  readonly close: () => void;
}): ReactNode {
  const remove = useGithubBotRemove(bot);
  const unread = useGithubUnread(bot);
  const removeSlot = useWriteSlot<"remove">();
  const removingNow = removeSlot.holder !== null;
  return (
    <ConfirmDestructiveDialog
      open
      returnFocusTo={opener}
      onOpenChange={(open) => {
        if (open) return;
        close();
        if (remove.isError) remove.reset();
      }}
      title={COPY.removeTitle(botName)}
      description={githubBotRemoveLine(triggers, addresses)}
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={removingNow}
      blockedReason={null}
      onConfirm={() => {
        const release = removeSlot.take("remove");
        if (release === null) return;
        void remove
          .mutateAsync()
          .then(() => close())
          .catch(() => {
            if (unread()) toast.error(COPY.removeFailed(botName));
          })
          .finally(release);
      }}
    >
      {remove.isError ? (
        <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
          {COPY.removeFailed(botName)}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

function useCopy(): (text: string) => void {
  return useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy. Try again."),
  }).copy;
}

function useGithubNameChoice(args: {
  readonly bot: ConnectorBotKey;
  readonly standing: GithubBotStanding;
  readonly edits: boolean;
  readonly disabled: boolean;
  readonly onConnect: () => void;
}) {
  const { bot, standing, edits, disabled, onConnect } = args;
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const edit = useBotServiceName(
    bot,
    "github",
    edits && renaming
      ? renaming.targets.map(({ installKey }) => installKey)
      : [],
    disabled,
  );
  if (!edits && renaming !== null) setRenaming(null);

  const { names } = standing;
  const first = names.at(0);
  const addresses = githubBotAddresses(standing);
  return {
    addresses,
    shared:
      edits && addresses.length === 1 && first !== undefined
        ? (opener: HTMLElement | null) =>
            setRenaming({
              name: first.name,
              targets: names,
              account: null,
              opener,
            })
        : null,
    pending: edit.save.isPending,
    open: setRenaming,
    dialog:
      renaming === null || !edits ? null : (
        <GithubNameChoice
          key={edit.key}
          edit={edit}
          disabled={disabled}
          onConnect={onConnect}
          bot={bot}
          {...renaming}
          onClose={() =>
            setRenaming((current) => (current === renaming ? null : current))
          }
        />
      ),
  };
}

interface RenameProps extends Renaming {
  readonly bot: ConnectorBotKey;
  readonly onClose: () => void;
}

/** Only a server that explicitly lacks the route uses the old mention editor. */
function GithubNameChoice(
  props: RenameProps & {
    readonly edit: BotServiceName;
    readonly disabled: boolean;
    readonly onConnect: () => void;
  },
): ReactNode {
  const { query } = props.edit;
  if (
    !query.isFetchedAfterMount ||
    query.data === undefined ||
    (query.isError && query.data === null)
  )
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
      >
        <DialogContent
          returnFocusTo={props.opener}
          aria-describedby={undefined}
        >
          <DialogTitle>Name in GitHub</DialogTitle>
          {query.isError ? (
            <>
              <p role="alert">Couldn't load the name.</p>
              <Button
                type="button"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            </>
          ) : (
            <p role="status">Loading…</p>
          )}
        </DialogContent>
      </Dialog>
    );
  if (query.data === null) return <GithubRename {...props} />;
  return (
    <ServiceNameDialog
      provider="github"
      edit={props.edit}
      initial={query.data}
      opener={props.opener}
      disabled={props.disabled}
      onClose={props.onClose}
      onConnect={props.onConnect}
    />
  );
}

function GithubRename(props: RenameProps): ReactNode {
  const { onClose, targets } = props;
  const rename = useGithubBotRename(props.bot);
  const unread = useGithubUnread(props.bot);
  const edited = useRef(false);
  const reportLost = useEffectEvent(() => {
    if (edited.current && unread()) toast.error(COPY.saveFailed);
  });
  useEffect(() => () => reportLost(), []);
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
        edited.current = true;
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
        edited.current = false;
        void rename
          .mutateAsync({ name, targets })
          .then(onClose)
          .catch(() => {
            if (unread()) toast.error(COPY.saveFailed);
          })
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
      form={null}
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
      form={null}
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

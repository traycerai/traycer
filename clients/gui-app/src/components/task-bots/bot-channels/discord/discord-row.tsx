import { useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, X } from "lucide-react";
import {
  AttemptWaysOn,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import { CopyDiscordAdminMessage } from "@/components/settings/environment/discord-admin-message";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordAdminLinkCreate } from "@traycer/protocol/environment/connector-discord-pages";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { ChannelRowMenu } from "../channel-row";
import { BotListeningPanel } from "../listening/bot-listening-panel";
import { useBotListening } from "../listening/use-bot-listening";
import {
  ServiceRow,
  ServiceRowActions,
  type ServiceRowAction,
} from "../service-row";
import { useServiceNameEditor } from "../service-name-dialog";
import { useCodeEntry } from "../use-slack-row";
import {
  DISCORD_NAME_LIMIT,
  type DiscordPress,
  type DiscordRowState,
} from "./discord-row-model";

export interface DiscordRow {
  readonly id: string;
  readonly state: DiscordRowState;
  readonly skipChatLine: boolean;
  /** The bot's name in that server. */
  readonly name: string;
  readonly server: string | null;
  readonly serverId: string | null;
  readonly installKey: string | null;
  /** What it can hear there. Null while it hears nothing there. */
  readonly hears: {
    readonly installKey: string;
    readonly mentionsOnly: boolean;
    /** The first of the bot's servers. */
    readonly first: boolean;
  } | null;
  /** The wait to write to the server's admin about, while one must approve. */
  readonly asksAdmin: DiscordAdminLinkCreate | null;
  /** A press is on its way, so no other may start. */
  readonly busy: boolean;
  readonly press: (press: DiscordPress) => void;
  /** Gives the bot another name in the server than its own. */
  readonly addAs: (name: string) => void;
  /** Resolves once it is over: whether what was to end has ended. */
  readonly leave: () => Promise<boolean>;
  /** `menu` gets focus back once a server is picked. */
  readonly anotherServer: (menu: HTMLElement | null) => void;
  readonly remove: () => Promise<unknown>;
}

interface DiscordRowProps {
  readonly row: DiscordRow;
  /** The bot's name in Traycer, which stays its own whatever a server calls it. */
  readonly botName: string;
  /** The window holds every control. */
  readonly locked: boolean;
  /** Holds what works on after the bot's sandbox is gone: ✕ and Remove. */
  readonly removeLocked: boolean;
}

/** One of a bot's Discord servers among its channels, and what opens from it. */
export function DiscordChannel(
  props: DiscordRowProps & {
    readonly bot: ConnectorBotKey;
    readonly disabled: boolean;
    /** Closes the editor's other panels, then runs `then`. */
    readonly leaveOthers: (then: () => void) => void;
  },
): ReactNode {
  const { bot, disabled, leaveOthers, ...shown } = props;
  const { hears } = shown.row;
  const listening = useBotListening({
    bot,
    provider: "discord",
    installKey: hears?.installKey ?? null,
    mentionsOnly: hears?.mentionsOnly === true,
    first: hears?.first === true,
    connected:
      hears !== null ||
      (shown.row.state.menu && shown.row.state.status.tone === "waiting"),
    pauseOnly: hears === null,
    teams: null,
    disabled,
    locked: shown.locked,
    leaveOthers,
  });
  return (
    <>
      <DiscordServiceRow
        {...shown}
        bot={bot}
        menu={listening.menu}
        pause={listening.pause}
      />
      {listening.panel === null ? null : (
        <BotListeningPanel {...listening.panel} />
      )}
    </>
  );
}

function DiscordServiceRow(
  props: DiscordRowProps & {
    readonly bot: ConnectorBotKey;
    /** Opens what the bot listens to there. */
    readonly menu: ChannelRowMenu | null;
    readonly pause: ServicePause | null;
  },
): ReactNode {
  const { row } = props;
  const { state } = row;
  const editor = useServiceNameEditor({
    bot: props.bot,
    provider: "discord",
    installKey: state.menu ? (row.hears?.installKey ?? null) : null,
    disabled: props.locked || row.busy,
    onConnect: () => row.press("add"),
  });
  const phone = useBotEditorSheet();
  const code = useCodeEntry(state.attempt);
  const buttons = <DiscordRowButtons {...props} onEnterCode={code.open} />;
  // A short button keeps its place beside the status on a phone, too.
  const opens = state.button?.press === "open";
  const beside = !phone || opens;
  return (
    <ServiceRow
      provider="discord"
      installKey={row.installKey}
      status={
        editor.pending ??
        (phone && state.status.tone === "plain" && opens && row.server !== null
          ? { ...state.status, text: row.server }
          : state.status)
      }
      connection={row.server}
      pause={props.pause}
      menu={props.menu}
      below={
        <DiscordRowBelow
          {...props}
          code={code.view}
          onBack={code.close}
          buttons={beside || code.asked ? null : buttons}
        />
      }
    >
      <div className="flex items-center gap-1.5 empty:hidden">
        {!code.asked ? (
          <>
            {beside ? buttons : null}
            <DiscordRowEnd {...props} rename={editor.actions} />
            {editor.dialog}
          </>
        ) : null}
      </div>
    </ServiceRow>
  );
}

/** What can be done about the row's line, as words. */
function DiscordRowButtons(
  props: DiscordRowProps & { readonly onEnterCode: (() => void) | null },
): ReactNode {
  const { row } = props;
  const { attempt, button } = row.state;
  if (attempt !== null)
    return (
      <AttemptWaysOn
        look="row"
        view={attempt}
        onEnterCode={props.onEnterCode}
        onCopyRequest={null}
        onCancel={() => void row.leave()}
        locked={props.locked}
        cancelLocked={props.removeLocked}
      />
    );
  if (row.asksAdmin !== null)
    return <CopyDiscordAdminMessage waiting={row.asksAdmin} />;
  return button === null || button.below ? null : (
    <DiscordRowButton {...props} button={button} />
  );
}

function DiscordRowButton(
  props: DiscordRowProps & {
    readonly button: NonNullable<DiscordRowState["button"]>;
  },
): ReactNode {
  const { button, row } = props;
  const phone = useBotEditorSheet();
  const opens = button.press === "open";
  return (
    <Button
      type="button"
      variant={button.next ? "default" : "outline"}
      size={phone ? "touch" : "sm"}
      aria-label={button.label}
      disabled={!opens && (props.locked || row.busy)}
      onClick={() => row.press(button.press)}
    >
      {phone && opens ? "Open" : button.label}
      {button.external ? <ArrowUpRight aria-hidden /> : null}
    </Button>
  );
}

function DiscordRowBelow(
  props: DiscordRowProps & {
    readonly code: ReturnView | null;
    readonly onBack: (() => void) | null;
    readonly buttons: ReactNode;
  },
): ReactNode {
  const { row } = props;
  const { button, note, suggestedName } = row.state;
  if (props.code !== null)
    return (
      <>
        {props.buttons === null ? null : (
          <div className="mb-2">{props.buttons}</div>
        )}
        <ReturnCodeEntry
          look="row"
          view={props.code}
          name="Discord"
          onBack={props.onBack}
          locked={props.locked}
        />
      </>
    );
  if (suggestedName !== null)
    return (
      <NameInDiscord
        key={suggestedName}
        suggested={suggestedName}
        action={row.state.renames ? "Rename" : "Add"}
        locked={props.locked || row.busy}
        onAdd={row.addAs}
      />
    );
  const shown =
    button?.below === true ? (
      <DiscordRowButton {...props} button={button} />
    ) : (
      props.buttons
    );
  return (
    <>
      {note === null ? null : (
        <p className="text-ui-xs text-muted-foreground">{note}</p>
      )}
      {shown === null ? null : (
        <div className="flex flex-wrap gap-2 empty:hidden">{shown}</div>
      )}
    </>
  );
}

/** Another name for a bot whose own a server already has. */
function NameInDiscord(props: {
  readonly suggested: string;
  readonly action: "Add" | "Rename";
  readonly locked: boolean;
  readonly onAdd: (name: string) => void;
}): ReactNode {
  const id = useId();
  const [name, setName] = useState(props.suggested);
  const typed = name.trim();
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed !== "" && !props.locked) props.onAdd(typed);
      }}
    >
      <label htmlFor={id} className="text-ui-xs font-medium">
        Name in Discord
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          className="flex-1 basis-36 max-sm:basis-full"
          value={name}
          maxLength={DISCORD_NAME_LIMIT}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={props.locked || typed === ""}>
          {props.action}
        </Button>
      </div>
    </form>
  );
}

/** The row's "⋯" and ✕. */
function DiscordRowEnd(
  props: DiscordRowProps & {
    readonly rename: readonly ServiceRowAction[];
  },
): ReactNode {
  const { botName, removeLocked, row } = props;
  const { menu, leaves } = row.state;
  const phone = useBotEditorSheet();
  const [asking, setAsking] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const menuButton = (): HTMLElement | null =>
    end.current?.querySelector("button") ?? null;
  if (!menu && !leaves) return null;
  return (
    <div ref={end} className="-mr-1.5 -ml-1 flex items-center">
      {menu ? (
        <ServiceRowActions
          installKey={row.installKey}
          provider="discord"
          handle={
            row.server === null
              ? `@${row.name}`
              : `@${row.name} · ${row.server}`
          }
          setButton={undefined}
          actions={[
            {
              icon: null,
              label: "Add to another server",
              external: false,
              destructive: false,
              disabled: props.locked || row.busy,
              onSelect: () => row.anotherServer(menuButton()),
            },
            ...props.rename,
            {
              icon: null,
              label: "Remove from Discord",
              external: false,
              destructive: true,
              asksRemoval: true,
              disabled: removeLocked || row.busy,
              onSelect: () => setAsking(true),
            },
          ]}
        />
      ) : null}
      {leaves ? (
        <Button
          type="button"
          variant="muted"
          size={phone ? "icon-sm-touch" : "icon"}
          aria-label="Cancel"
          disabled={removeLocked || row.busy}
          onClick={() => void row.leave()}
        >
          <X aria-hidden />
        </Button>
      ) : null}
      <ConfirmDestructiveDialog
        open={menu ? asking : false}
        onOpenChange={setAsking}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          menuButton()?.focus();
        }}
        title={`Remove ${botName} from Discord?`}
        description={`It stops answering in ${row.server ?? "Discord"}. Its messages there stay. Where people wrote its name, Discord shows @unknown-role.`}
        cascadeSummary={null}
        blockedReason={removeLocked ? "" : null}
        actionLabel="Remove"
        isPending={row.busy}
        onConfirm={() => void row.remove().then(() => setAsking(false))}
      />
    </div>
  );
}

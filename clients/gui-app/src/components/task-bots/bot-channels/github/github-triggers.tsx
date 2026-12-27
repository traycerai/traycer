import { useState, type ReactNode } from "react";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ignoreTypedLetter } from "@/components/task-bots/ignore-typed-letter";
import {
  ALL_SCOPE,
  canPauseBinding,
  isMention,
  serviceLabels,
  serviceOf,
  shownLabel,
  unnamedPlace,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  allPlacesLabel,
  placeKind,
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  useBotTriggerScopeOptions,
  useNextPages,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  useTriggerChanges,
  type TriggerChanges,
} from "@/hooks/bot-triggers/use-trigger-changes";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { ReceiverLine } from "../listening/listening-row";
import type { GithubEventTriggers } from "./use-github-bot";

/** The events on GitHub that start the bot, each with a way to pause it. */
export function GithubTriggers(props: {
  readonly bot: ConnectorBotKey;
  /** Null while they aren't read. */
  readonly triggers: GithubEventTriggers | null;
  /** They show, and cannot be changed. */
  readonly locked: boolean;
}): ReactNode {
  const { bot, triggers, locked } = props;
  const changes = useTriggerChanges(bot);
  if (triggers === null || triggers.bindings.length === 0) return null;
  const { accounts, bindings, supportsPause } = triggers;
  return (
    <ul
      aria-label="Triggers"
      className="flex min-w-0 flex-col divide-y divide-border/60 border-t px-3.5"
    >
      {bindings.map((binding) => {
        const account = serviceOf(accounts, binding);
        return account === undefined ? null : (
          <GithubTriggerRow
            key={binding.id}
            bot={bot}
            binding={binding}
            account={account}
            alone={accounts.length === 1}
            pausable={
              supportsPause ? canPauseBinding(account, binding.triggers) : false
            }
            changes={changes}
            locked={locked}
          />
        );
      })}
    </ul>
  );
}

function GithubTriggerRow(props: {
  readonly bot: ConnectorBotKey;
  readonly binding: ConnectorBindingDetails;
  readonly account: BotTriggerServiceAdvertisement;
  /** No other account is connected, so a place needn't say whose it is. */
  readonly alone: boolean;
  readonly pausable: boolean;
  readonly changes: TriggerChanges;
  readonly locked: boolean;
}): ReactNode {
  const { bot, binding, account, changes } = props;
  const events = binding.triggers
    .filter(({ kind }) => !isMention(account.descriptor, kind))
    .map(({ kind }) =>
      shownLabel(
        account.descriptor.triggers.find((def) => def.kind === kind)?.label ??
          "",
        kind,
      ),
    )
    .join(", ");
  const { place, gone } = useTriggerPlace(bot, binding, account, props);
  const repository =
    props.alone && binding.scopeKey !== ALL_SCOPE
      ? place.slice(place.indexOf("/") + 1)
      : place;
  // This choice's own: `changes.failed` also names what failed in Triggers.
  const [failed, setFailed] = useState(false);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-ui-sm wrap-anywhere text-foreground">
          {gone ? events : `${repository} · ${events}`}
        </div>
        {gone ? (
          <div className="mt-0.5 text-ui-xs wrap-anywhere text-warning-foreground">
            {COPY.notConnected(place)}
          </div>
        ) : (
          <ReceiverLine
            bot={bot}
            provider="github"
            receiverChatId={binding.receiverChatId ?? null}
            beside={null}
            cut="never"
          />
        )}
      </div>
      {props.pausable ? (
        <RunningSelect
          name={`${events}, ${place}`}
          binding={binding}
          changes={changes}
          locked={props.locked}
          onFailed={setFailed}
        />
      ) : null}
      {failed ? (
        <p role="alert" className="basis-full text-ui-xs text-destructive">
          {COPY.saveFailed}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Where a trigger listens, and whether GitHub no longer lists it for Traycer,
 * which is said only once the account's whole list was read.
 */
function useTriggerPlace(
  bot: ConnectorBotKey,
  binding: ConnectorBindingDetails,
  account: BotTriggerServiceAdvertisement,
  row: { readonly alone: boolean; readonly locked: boolean },
): { readonly place: string; readonly gone: boolean } {
  const { installKey, scopeKey } = binding;
  const everywhere = scopeKey === ALL_SCOPE;
  // The list is refused to someone who may not change the trigger.
  const read = !everywhere && !row.locked;
  const list = useBotTriggerScopeOptions({
    bot,
    provider: "github",
    installKey,
    scopeKind: placeKind(account.descriptor),
    enabled: read,
  });
  const listed = list.options.find(({ key }) => key === scopeKey);
  const stored = shownLabel(binding.scopeName ?? "", "");
  useNextPages(list, read && listed === undefined);
  if (everywhere) {
    const name = serviceLabels(account).account;
    return {
      place:
        row.alone || name === ""
          ? allPlacesLabel(account.descriptor)
          : COPY.allIn(name),
      gone: false,
    };
  }
  return {
    place: shownLabel(
      listed?.label ?? stored,
      unnamedPlace("github", scopeKey),
    ),
    gone: list.whole?.every(({ key }) => key !== scopeKey) ?? false,
  };
}

const RUNNING = { on: COPY.triggerOn, paused: COPY.triggerPaused } as const;
type Running = keyof typeof RUNNING;

/** Whether one trigger runs, saved when picked. */
function RunningSelect(props: {
  readonly name: string;
  readonly binding: ConnectorBindingDetails;
  readonly changes: TriggerChanges;
  readonly locked: boolean;
  /** Whether the last pick couldn't be saved. */
  readonly onFailed: (failed: boolean) => void;
}): ReactNode {
  const { binding, changes, onFailed } = props;
  const phone = useBotEditorSheet();
  // Holds the choice being saved, which is drawn until its save has settled.
  const slot = useWriteSlot<Running>();
  const saving = slot.holder !== null || changes.pending.has(binding.id);
  const running = slot.holder ?? (binding.paused ? "paused" : "on");
  function pick(value: string): void {
    const picked = value === "paused" ? "paused" : "on";
    if (saving || picked === running) return;
    const release = slot.take(picked);
    if (release === null) return;
    onFailed(false);
    void changes
      .applyTriggerChange({
        op: picked === "paused" ? "pause" : "resume",
        bindingIds: [binding.id],
      })
      .then((answer) => onFailed(answer?.saved === false))
      .finally(release);
  }
  return (
    <Select value={running} disabled={props.locked} onValueChange={pick}>
      <SelectTrigger
        size={phone ? "sm" : "xs"}
        aria-label={props.name}
        // Not `disabled`, which would drop the focus of whoever just picked.
        aria-disabled={saving}
        onKeyDown={ignoreTypedLetter}
        className="shrink-0 pointer-coarse:min-h-11"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value="on">{RUNNING.on}</SelectItem>
        <SelectItem value="paused">{RUNNING.paused}</SelectItem>
      </SelectContent>
    </Select>
  );
}

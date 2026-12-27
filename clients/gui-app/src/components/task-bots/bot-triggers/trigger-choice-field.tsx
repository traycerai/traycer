import { useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import {
  PickManyList,
  type PickManyOption,
  type PickManyRead,
} from "@/components/task-bots/bot-triggers/pick-many-list";
import { Button } from "@/components/ui/button";
import type {
  FixedChoices,
  ListedChoices,
} from "@/hooks/bot-triggers/trigger-form-services";
import type {
  BotTriggerScopeOption,
  BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  choiceLabel,
  choicesAtPlace,
  entriesToday,
  projectsNote,
  useListedChoices,
} from "@/hooks/bot-triggers/use-listed-choices";
import {
  sumLevels,
  useTriggerCounts,
  type TriggerCountSource,
} from "@/hooks/bot-triggers/use-trigger-counts";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";

type ChoiceFieldProps = {
  readonly label: string;
  /** What is stored; null while the filter leaves nothing out. */
  readonly stored: readonly string[] | null;
  readonly disabled: boolean;
  readonly testId: string;
  readonly onStored: (stored: readonly string[] | null) => void;
};

/** A filter whose choices never change, with last week's number of each. */
export function FixedChoiceField(
  props: ChoiceFieldProps & {
    readonly choices: FixedChoices;
    /** Null where the service doesn't count by these choices. */
    readonly counts: TriggerCountSource | null;
    readonly scopeKey: string | null;
  },
) {
  const { choices, counts, scopeKey, stored } = props;
  const [opened, setOpened] = useState(false);
  const levels = useTriggerCounts({
    source: counts,
    want: "levels",
    scopeKeys: opened && scopeKey !== null ? [scopeKey] : [],
  });
  const placeCounts = scopeKey === null ? undefined : levels.get(scopeKey);
  // A stored value this app doesn't know stays, so that no edit drops it.
  const unknown = (stored ?? []).filter(
    (value) => !choices.items.some((choice) => choice.value === value),
  );
  const options = [
    ...choices.items,
    ...unknown.map((value) => ({ value, label: value })),
  ].map(({ value, label }): PickManyOption => ({
    value,
    label,
    detail: sumLevels(placeCounts, [value]),
    note: null,
    fix: null,
  }));
  return (
    <ChoiceRow label={props.label} labelled>
      <PickManyList
        label={props.label}
        summary={stored === null ? choices.all : tickedLabels(options, stored)}
        any={null}
        offersAny={false}
        emptiable={false}
        search={null}
        options={options}
        values={stored}
        read={null}
        disabled={props.disabled}
        testId={props.testId}
        onOpen={() => setOpened(true)}
        onValues={props.onStored}
      />
    </ChoiceRow>
  );
}

/** A filter whose choices the service lists. */
export function ListedChoiceField(
  props: ChoiceFieldProps & {
    readonly choices: ListedChoices;
    /** The ids the server keeps behind the stored names. */
    readonly storedIds: readonly string[];
    readonly source: TriggerCountSource;
    /** Where the trigger listens; null while no place is chosen. */
    readonly scopeKey: string | null;
  },
) {
  const { choices, stored } = props;
  const openLink = useOpenLink();
  const { unsent } = choices;
  const list = useListedChoices(
    props.source,
    choices.scopeKind,
    true,
    unsent !== null,
  );
  const kept = useKeptChoices(choices, stored);
  const { manageUrl } = list;
  const read = listRead(list, choices.plural);
  const fix =
    unsent === null || manageUrl === null
      ? null
      : {
          label: unsent.fix,
          open: () => void openLink(manageUrl, "account", null),
        };
  const { near, shown, entries } = choicesAtPlace({
    choices,
    stored: kept,
    storedIds: props.storedIds,
    whole: list.whole,
    scopeKey: props.scopeKey,
  });
  const options = [
    ...(shown ?? []).map((option, _index, all): PickManyOption => {
      const blocked = unsent !== null && option.sendsToTraycer === false;
      const behind = entries.filter((entry) => entry.option === option);
      // A ticked entry goes before one kept after it was unticked.
      const entry =
        behind.find((item) => stored?.includes(item.stored) === true) ??
        behind.at(0);
      const notes = [
        projectsNote(props.source.provider, choices, option, all),
        blocked ? unsent.note : null,
      ].filter((note) => note !== null);
      return {
        value: entry?.stored ?? choices.store(option),
        label: choiceLabel(choices, option),
        detail: null,
        note: notes.length === 0 ? null : notes.join(" · "),
        fix: blocked ? fix : null,
      };
    }),
    ...entries
      .filter((entry) => entry.option === null)
      .map((entry): PickManyOption => ({
        value: entry.stored,
        label:
          entry.label ??
          (entry.gone ? choices.gone : choices.unnamed(entry.stored)),
        detail: null,
        note: entry.gone && entry.label !== null ? choices.gone : null,
        fix: null,
      })),
  ];
  // As a place does, one stored without its name waits for the list to name it.
  const unread =
    read.status === "loading" &&
    entries.some(
      (entry) =>
        entry.option === null &&
        entry.label === null &&
        stored?.includes(entry.stored) === true,
    )
      ? read.text
      : null;
  const none = noneSends(choices, near);
  const refused = isRefused(list);
  const known =
    read.status === "ready" || (unsent !== null && shown !== null && !refused);
  return (
    <ChoiceRow label={props.label} labelled={choices.afterEvent === null}>
      <PickManyList
        label={props.label}
        summary={
          stored === null
            ? anySummary(choices, near, none)
            : pickedSummary(choices, stored, options, unread)
        }
        any={choices.any}
        offersAny={!none}
        emptiable={choices.choose !== null}
        search={choices.searchable ? `Search ${choices.plural}` : null}
        // A list that is read again without being asked to stays while it is,
        // and after an outage. Without one, only what was ticked is known.
        options={
          known ? options : tickedOptions(options, refused ? stored : kept)
        }
        values={stored}
        read={read}
        disabled={props.disabled}
        testId={props.testId}
        onOpen={null}
        onValues={(values) =>
          props.onStored(
            values === null ? null : entriesToday(choices, entries, values),
          )
        }
      />
      {stored === null && none && fix !== null ? (
        <Button
          type="button"
          variant="link"
          size="inline"
          className="col-start-2 justify-self-start pointer-coarse:min-h-11"
          onClick={fix.open}
        >
          {fix.label}
          <ExternalLink aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </ChoiceRow>
  );
}

/**
 * A filter under its event: what it is called, then its control. The name is
 * left out where the event's own name already says it.
 */
function ChoiceRow(props: {
  readonly label: string;
  readonly labelled: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid items-center gap-x-3 gap-y-1 pl-6",
        props.labelled
          ? "grid-cols-[auto_minmax(0,1fr)]"
          : "grid-cols-[minmax(0,1fr)]",
      )}
    >
      {props.labelled ? (
        <span className="min-w-9 text-ui-sm text-muted-foreground">
          {props.label}
        </span>
      ) : null}
      {props.children}
    </div>
  );
}

/** Keep an unticked entry until the form closes. A name backed by ids gives way to its new names on edit. */
function useKeptChoices(
  choices: ListedChoices,
  stored: readonly string[] | null,
): readonly string[] {
  const [seen, setSeen] = useState(stored ?? []);
  if (choices.idsIn !== undefined) return stored ?? [];
  const added = (stored ?? []).filter((entry) => !seen.includes(entry));
  if (added.length === 0) return seen;
  const all = [...seen, ...added];
  setSeen(all);
  return all;
}

/** What the control says while the filter holds a list, also an emptied one. */
function pickedSummary(
  { choose }: ListedChoices,
  stored: readonly string[],
  options: readonly PickManyOption[],
  unread: string | null,
): string {
  if (stored.length === 0 && choose !== null) return choose;
  return unread ?? tickedLabels(options, stored);
}

function tickedLabels(
  options: readonly PickManyOption[],
  stored: readonly string[],
): string {
  return options
    .filter(({ value }) => stored.includes(value))
    .map(({ label }) => label)
    .join(", ");
}

function tickedOptions(
  options: readonly PickManyOption[],
  ticked: readonly string[] | null,
): readonly PickManyOption[] {
  return options.filter(({ value }) => ticked?.includes(value) === true);
}

/** The server answered that the list isn't there to pick from, unlike an outage. */
function isRefused({ status, retry }: BotTriggerScopeOptions): boolean {
  return status !== "ready" && status !== "loading" && retry === null;
}

/** Whether the list was read and nothing in it can start the bot. */
function noneSends(
  { unsent }: ListedChoices,
  near: readonly BotTriggerScopeOption[] | null,
): boolean {
  return (
    unsent !== null &&
    near !== null &&
    near.every((option) => option.sendsToTraycer === false)
  );
}

/** "Any rule", and how many of them can start the bot when not all can. */
function anySummary(
  { any, unsent }: ListedChoices,
  near: readonly BotTriggerScopeOption[] | null,
  none: boolean,
): string {
  if (unsent === null || near === null) return any;
  if (none) return unsent.none;
  // One choice the service says nothing about leaves the number unknown.
  if (near.some((option) => option.sendsToTraycer === undefined)) return any;
  const sending = near.filter((option) => option.sendsToTraycer).length;
  return sending === near.length
    ? any
    : `${any} · ${sending} of ${near.length}`;
}

function listRead(list: BotTriggerScopeOptions, plural: string): PickManyRead {
  if (list.moreFailed && !list.refreshing)
    return {
      status: "failed",
      text: `Couldn't load ${plural}`,
      retry: () => void list.loadMore(),
    };
  if (
    list.status === "loading" ||
    list.status === "closed" ||
    list.refreshing ||
    list.hasMore
  )
    return { status: "loading", text: `Loading ${plural}` };
  if (list.status === "ready")
    return { status: "ready", refresh: list.refresh };
  return {
    status: "failed",
    text: `Couldn't load ${plural}`,
    retry: list.retry,
  };
}

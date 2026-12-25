import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard";
import {
  factoryWidgetTitle,
  groupLabel,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  counted,
  listed,
  quoted,
} from "@/lib/factory-dashboard/dashboard-words";
import { ownValue } from "@/lib/own-value";

/** One thing a change does to a chart, as part of a sentence. */
export interface WidgetChangePhrase {
  readonly kind: "narrower" | "other";
  readonly text: string;
}

const COLUMN_NAMES: Readonly<Record<string, string>> = {
  agent: "agent",
  revisions: "revisions",
  openDefects: "open defects",
  delivered: "delivered",
  revised: "revised",
  turns: "turns",
  tokens: "tokens",
  costByDay: "cost per day",
  cost: "cost",
  costPerDelivery: "cost per delivery",
};

const GROUP_NAMES: Readonly<Record<string, string>> = {
  harness: "provider",
  model: "model",
  origin: "sender",
  kind: "kind",
};

const SORT_NAMES: Readonly<Record<string, string>> = {
  ...COLUMN_NAMES,
  attention: "who needs you",
  updated: "last update",
  charge: "charge",
  awake: "time awake",
};

const VISUALIZATION_NAMES: Readonly<
  Record<FactoryWidgetV2["visualization"], string>
> = {
  stat: "one figure",
  timeseries: "a chart by day",
  bars: "bars",
  share: "shares",
  table: "a table",
};

/**
 * What changed between two versions of a chart, each as a clause that names
 * the chart: "drops tokens and cost per day from “By agent”". Empty when only
 * its place did.
 */
export function widgetChangePhrases(
  before: FactoryWidgetV2,
  after: FactoryWidgetV2,
): readonly WidgetChangePhrase[] {
  const name = quoted(factoryWidgetTitle(before, "all"));
  const other = (texts: readonly string[]): readonly WidgetChangePhrase[] =>
    texts.map((text) => ({ kind: "other", text }));
  const title = factoryWidgetTitle(after, "all");
  // A chart with no title of its own is named for what it shows, which the
  // other clauses already say.
  const renamed =
    before.title !== after.title && title !== factoryWidgetTitle(before, "all");
  return [
    ...other(renamed ? [`renames ${name} to ${quoted(title)}`] : []),
    ...other(queryPhrases(before, after, name)),
    ...spanPhrases(before, after, name),
  ];
}

function spanPhrases(
  before: FactoryWidgetV2,
  after: FactoryWidgetV2,
  name: string,
): readonly WidgetChangePhrase[] {
  if (after.layout.span === before.layout.span) return [];
  return after.layout.span < before.layout.span
    ? [{ kind: "narrower", text: `makes ${name} narrower` }]
    : [{ kind: "other", text: `makes ${name} wider` }];
}

function queryPhrases(
  before: FactoryWidgetV2,
  after: FactoryWidgetV2,
  name: string,
): readonly string[] {
  if (before.source !== after.source) return [`replaces what ${name} shows`];
  const was = queryFields(before);
  const is = queryFields(after);
  const said = new Set<string>();
  const say = (
    key: string,
    phrases: () => readonly string[],
  ): readonly string[] => {
    said.add(key);
    return sameValue(was[key], is[key]) ? [] : phrases();
  };
  const redrawn = before.visualization !== after.visualization;
  // How a figure is drawn decides its bucket.
  if (redrawn) said.add("bucket");
  // The one line about sandboxes opens their list.
  const lists =
    !redrawn &&
    (after.visualization === "table" || after.source === "sandboxes");
  const phrases = [
    ...(redrawn
      ? [`shows ${name} as ${VISUALIZATION_NAMES[after.visualization]}`]
      : []),
    ...say("columns", () =>
      lists ? columnPhrases(was.columns, is.columns, name) : [],
    ),
    ...say("sortBy", () =>
      lists ? [`sorts ${name} by ${nameIn(SORT_NAMES, is.sortBy)}`] : [],
    ),
    ...say("limit", () =>
      lists
        ? [
            `lists up to ${counted(Number(is.limit), "row")} in ${name}, not ${String(was.limit)}`,
          ]
        : [],
    ),
    ...say("groupBy", () => [
      is.groupBy === null
        ? `no longer splits ${name} by ${nameIn(GROUP_NAMES, was.groupBy)}`
        : `splits ${name} by ${nameIn(GROUP_NAMES, is.groupBy)}`,
    ]),
    ...say("kinds", () => [
      Array.isArray(is.kinds)
        ? `counts only ${kindNames(is.kinds)} in ${name}`
        : `counts every kind of work in ${name}`,
    ]),
  ];
  const rest = Object.keys({ ...was, ...is }).some(
    (key) => !said.has(key) && !sameValue(was[key], is[key]),
  );
  return rest ? [...phrases, `changes what ${name} counts`] : phrases;
}

/** A query's fields side by side, a work query's filters among them. */
function queryFields(
  widget: FactoryWidgetV2,
): Readonly<Record<string, unknown>> {
  if (widget.source !== "work") return { ...widget.query };
  const { filters, ...query } = widget.query;
  return { ...query, ...filters };
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function kindNames(kinds: readonly unknown[]): string {
  return listed(
    kinds.map((kind) => groupLabel("kind", String(kind)).toLowerCase()),
  );
}

function columnPhrases(
  was: unknown,
  is: unknown,
  name: string,
): readonly string[] {
  const before = columnList(was);
  const after = columnList(is);
  const names = (columns: readonly string[]): string =>
    listed(columns.map((column) => nameIn(COLUMN_NAMES, column)));
  const dropped = before.filter((column) => !after.includes(column));
  const added = after.filter((column) => !before.includes(column));
  if (dropped.length === 0 && added.length === 0)
    return [`reorders the columns of ${name}`];
  return [
    ...(added.length === 0 ? [] : [`adds ${names(added)} to ${name}`]),
    ...(dropped.length === 0 ? [] : [`drops ${names(dropped)} from ${name}`]),
  ];
}

function columnList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function nameIn(names: Readonly<Record<string, string>>, key: unknown): string {
  return ownValue(names, String(key)) ?? String(key);
}

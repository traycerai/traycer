import { useState, type ReactNode } from "react";
import { differenceInMonths } from "date-fns";
import { Check, ListFilter, X } from "lucide-react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { scopedPersistKey } from "@/lib/persist";
import { cn } from "@/lib/utils";

import {
  matchingBots,
  type Age,
  type Unit,
  type BotFilter,
} from "./bot-activity";
const choices: readonly BotFilter[] = [
  null,
  { amount: 2, unit: "days" },
  { amount: 1, unit: "weeks" },
  { amount: 1, unit: "months" },
  { amount: 3, unit: "months" },
];

function duration(n: number, unit: string): string {
  return String(n) + " " + (n === 1 ? unit.slice(0, -1) : unit);
}

function since(filter: Age): string {
  return duration(filter.amount, filter.unit) + " ago";
}

function elapsed(now: number, last: number): string {
  const minutes = Math.floor((now - last) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return duration(minutes, "minutes") + " ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return duration(hours, "hours") + " ago";
  const days = Math.floor(hours / 24);
  if (days < 7) return duration(days, "days") + " ago";
  const months = differenceInMonths(now, last);
  if (months < 2) return duration(Math.floor(days / 7), "weeks") + " ago";
  return duration(months, "months") + " ago";
}

export function BotTime({
  bot,
  now,
}: {
  readonly bot: ConnectorUsageBot;
  readonly now: number;
}): ReactNode {
  if (!bot.activity) return null;
  const { lastAt } = bot.activity;
  return (
    <span className="text-ui-xs text-muted-foreground">
      {lastAt === null ? (
        "Never active"
      ) : (
        <time dateTime={lastAt}>Active {elapsed(now, Date.parse(lastAt))}</time>
      )}
    </span>
  );
}

function valid(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0 && n <= 9999;
}

function remembered(key: string | null): Age {
  try {
    const [text, unit] =
      (key ? localStorage.getItem(key) : null)?.split(":") ?? [];
    const amount = Number(text);
    if (
      valid(amount) &&
      (unit === "days" || unit === "weeks" || unit === "months")
    )
      return { amount, unit };
  } catch {
    // The menu still works without persistent storage.
  }
  return { amount: 10, unit: "days" };
}

function focusAmount(node: HTMLInputElement | null) {
  node?.focus();
  node?.select();
}

export function BotActivityFilter(props: {
  readonly userId: string | null;
  readonly bots: readonly ConnectorUsageBot[];
  readonly now: number;
  readonly value: BotFilter;
  readonly onChange: (filter: BotFilter) => void;
}): ReactNode {
  const { value, onChange, userId, bots, now } = props;
  const key =
    userId === null ? null : scopedPersistKey("bot-inactivity", userId);
  const [custom, setCustom] = useState(false);
  const [initial] = useState(() => remembered(key));
  const [draft, setDraft] = useState(String(initial.amount));
  const [unit, setUnit] = useState<Unit>(initial.unit);
  function apply(text: string, next: Unit) {
    setDraft(text);
    setUnit(next);
    const amount = Number(text);
    if (!valid(amount)) return;
    onChange({ amount, unit: next });
    try {
      if (key) localStorage.setItem(key, String(amount) + ":" + next);
    } catch {
      // Keep the current choice in this window.
    }
  }
  const count = (filter: BotFilter) => matchingBots(bots, now, filter).length;
  return (
    <>
      {value ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => onChange(null)}
          aria-label="Clear last active filter"
        >
          Last active over {since(value)}
          <X data-icon="inline-end" aria-hidden />
        </Button>
      ) : null}
      <DropdownMenu
        onOpenChange={(open) => {
          if (!open) setCustom(false);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline">
            <ListFilter aria-hidden />
            Filter
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Last active</DropdownMenuLabel>
          {choices.map((choice) => {
            const label = choice ? "Over " + since(choice) : "Any time";
            const checked =
              choice?.amount === value?.amount && choice?.unit === value?.unit;
            return (
              <DropdownMenuItem key={label} onSelect={() => onChange(choice)}>
                <Check aria-hidden className={cn(!checked && "invisible")} />
                {label}
                <span className="ml-auto pl-4 text-muted-foreground tabular-nums">
                  {count(choice)}
                </span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          {custom ? (
            <div
              role="group"
              className="flex items-center gap-1.5 px-2 py-1 text-ui-sm"
            >
              Over
              <Input
                aria-label="Number"
                onKeyDown={(event) => {
                  if (event.key !== "Escape") event.stopPropagation();
                }}
                type="number"
                min={1}
                max={9999}
                className="w-16"
                value={draft}
                ref={focusAmount}
                onChange={(event) => apply(event.currentTarget.value, unit)}
              />
              <select
                aria-label="Unit"
                onKeyDown={(event) => {
                  if (event.key !== "Escape") event.stopPropagation();
                }}
                className="rounded-md border bg-popover px-1 py-1"
                value={unit}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  if (next === "days" || next === "weeks" || next === "months")
                    apply(draft, next);
                }}
              >
                <option value="days">days</option>
                <option value="weeks">weeks</option>
                <option value="months">months</option>
              </select>
              ago
              <span className="ml-auto text-muted-foreground tabular-nums">
                {valid(Number(draft)) ? count(value) : null}
              </span>
            </div>
          ) : (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                setCustom(true);
                apply(
                  valid(Number(draft)) ? draft : String(remembered(key).amount),
                  unit,
                );
              }}
            >
              Custom…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

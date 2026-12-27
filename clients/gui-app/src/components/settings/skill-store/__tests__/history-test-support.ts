import { screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import { z } from "zod";
import {
  said,
  type LogLine,
  type Owner,
  type SkillStoreShell,
} from "./skill-store-test-support";

export type Happened = Extract<
  LogLine,
  { readonly about: "skill" }
>["happened"];

const ACME: Owner = { kind: "team", name: "Acme" };

/** What one press did to one skill of the store; a skill's id is its name. */
export function skillLine(name: string, happened: Happened): LogLine {
  return { about: "skill", skillId: name, name, owner: ACME, happened };
}

/**
 * Puts before every answer of `log` two presses of kinds this build does not
 * know: a line about something new, and something new done to a skill. Call it
 * before the page is mounted, which binds the shell.
 */
export function addNewerPresses(shell: SkillStoreShell): void {
  const answer = shell.request;
  const press = (id: string, line: object) => ({
    id,
    at: Date.now(),
    by: { person: "Ada", avatarUrl: null, bot: null },
    lines: [line],
  });
  shell.request = async (route, body) => {
    const result = await answer(route, body);
    if (route !== "log" || result.kind !== "answered" || result.text === null)
      return result;
    const log = z
      .looseObject({ entries: z.array(z.unknown()) })
      .parse(JSON.parse(result.text));
    const entries = [
      press("newer-line", { about: "something_newer", name: "newer" }),
      press("newer-deed", {
        about: "skill",
        skillId: "newer",
        name: "newer",
        owner: ACME,
        happened: { kind: "something_newer" },
      }),
      ...log.entries,
    ];
    return { ...result, text: JSON.stringify({ ...log, entries }) };
  };
}

/** An edit of a skill's text, from version `before` to `version`. */
export function textEdit(before: string, version: string): Happened {
  return {
    kind: "changed",
    before,
    version,
    what: "text",
    places: null,
    restored: false,
  };
}

type Deleted = Extract<Happened, { readonly kind: "deleted" }>;

/** A deletion, and what a restore of it can do now. */
export function deletion(before: string, undo: Deleted["undo"]): Deleted {
  return {
    kind: "deleted",
    before,
    version: `${before}-gone`,
    askedBy: null,
    undo,
  };
}

export function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
}

export async function openHistory(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole("tab", { name: /^History/ }));
  return screen.findByRole("table", { name: "History" });
}

/** What a screen reader says of part of a row: its pictures are hidden from it. */
function spoken(element: HTMLElement): string {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) throw new Error("not an element");
  copy
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((node) => node.remove());
  return said(copy).trim();
}

/** The table's rows under its heads, headings among them. */
function underHeads(table: HTMLElement): HTMLElement[] {
  return within(table).getAllByRole("row").slice(1);
}

/** A row's name, what happened, who and when. A heading has one cell. */
export function partsOf(row: HTMLElement): HTMLElement[] {
  return within(row).getAllByRole("cell");
}

function isHeading(row: HTMLElement): boolean {
  return partsOf(row).length === 1;
}

/** The rows that tell what happened, without the headings over them. */
export function rowsOf(table: HTMLElement): HTMLElement[] {
  return underHeads(table).filter((row) => !isHeading(row));
}

/** Each heading's words with its count, as "Today 3", and each row's name, top to bottom. */
export function outlineOf(table: HTMLElement): string[] {
  return underHeads(table).map((row) =>
    isHeading(row)
      ? [...within(row).getByRole("button").children]
          .map((part) => part.textContent)
          .filter((words) => words !== "")
          .join(" ")
      : readRow(row).name,
  );
}

export function happenedIn(table: HTMLElement): string[] {
  return rowsOf(table).map((each) => readRow(each).happened);
}

export function readRow(row: HTMLElement) {
  const [name, happened, who, when] = partsOf(row).map(spoken);
  return { name, happened, who, when };
}

export function rowSaying(table: HTMLElement, happened: string): HTMLElement {
  const row = rowsOf(table).find((each) => readRow(each).happened === happened);
  if (row === undefined) throw new Error(`no row saying ${happened}`);
  return row;
}

/** What opens a row; null for one that opens nothing. */
export function openerOf(row: HTMLElement): HTMLElement | null {
  return within(partsOf(row)[0]).queryByRole("button");
}

/** Presses the row, on what happened: anywhere on it opens it. */
export async function openRow(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await user.click(partsOf(row)[1]);
  return screen.findByRole("dialog");
}

export async function closeDialog(user: UserEvent, dialog: HTMLElement) {
  await user.click(within(dialog).getAllByRole("button", { name: "Close" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

export async function groupHistoryBy(
  user: UserEvent,
  choice: "Day" | "Skill" | "Who" | "None",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

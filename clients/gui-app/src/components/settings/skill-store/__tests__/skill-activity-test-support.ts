import { screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  SkillStoreShell,
  said,
  type ShellCall,
} from "./skill-store-test-support";

function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

function postedSeen(shell: SkillStoreShell, environmentId: string): boolean {
  return shell
    .callsTo("seen")
    .some((call) => environmentOf(call) === environmentId);
}

export function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
}

/**
 * The 30 days keep everything. After seen is posted, the bell's read is empty
 * and the rows are no longer new.
 */
export function answerActivity(
  shell: SkillStoreShell,
  answer: {
    readonly readAt: number;
    readonly seenUpTo: number | null;
    readonly skills: readonly unknown[];
    readonly pullRequests: readonly unknown[];
    readonly laterSaves?: readonly unknown[];
    readonly decisions?: readonly unknown[];
  },
): void {
  shell.activityAnswer = (environmentId, since) => {
    const seen = postedSeen(shell, environmentId);
    if (since.kind === "seen" && seen) {
      return { readAt: answer.readAt, seenUpTo: answer.readAt, skills: [] };
    }
    return { ...answer, seenUpTo: seen ? answer.readAt : answer.seenUpTo };
  };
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

/** A row's name, what happened, who, when and what brings the skill back. A heading has one cell. */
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

/** What says that the person has not seen a row yet. */
function newMark(row: HTMLElement): HTMLElement | null {
  return within(partsOf(row)[0]).queryByText("New", { selector: ".sr-only" });
}

export function readRow(row: HTMLElement) {
  const [name, happened, who, when] = partsOf(row).map(spoken);
  return {
    name: newMark(row) === null ? name : name.replace(/^New\s*/, ""),
    happened,
    who,
    when,
  };
}

/** The names of the rows marked as new, top to bottom. */
export function newIn(table: HTMLElement): string[] {
  return rowsOf(table)
    .filter((row) => newMark(row) !== null)
    .map((row) => readRow(row).name);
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

import { screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import {
  SkillStoreShell,
  said,
  type ShellCall,
} from "./skill-store-test-support";

export const NEW_WORDS = "New since you last looked";

function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

export function postedSeen(
  shell: SkillStoreShell,
  environmentId: string,
): boolean {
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
 * The period keeps everything. After seen is posted, the bell's read is empty
 * and the rows are no longer new.
 */
export function answerPeriod(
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

export async function openActivity(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
  return screen.findByRole("table", { name: "Activity" });
}

/** What a screen reader says of a cell: its pictures are hidden from it. */
function spoken(element: HTMLElement): string {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) throw new Error("not an element");
  copy
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((node) => node.remove());
  return said(copy).trim();
}

/** The rows under the heads. */
export function rowsOf(table: HTMLElement): HTMLElement[] {
  return within(table).getAllByRole("row").slice(1);
}

export function happenedIn(table: HTMLElement): string[] {
  return rowsOf(table).map((each) => readRow(each).happened);
}

export function readRow(row: HTMLElement) {
  const [name, happened, who, when] = within(row)
    .getAllByRole("cell")
    .map(spoken);
  return {
    name: name.replace(NEW_WORDS, ""),
    happened,
    who,
    when,
    isNew: name.includes(NEW_WORDS),
  };
}

export function rowSaying(table: HTMLElement, happened: string): HTMLElement {
  const row = rowsOf(table).find((each) => readRow(each).happened === happened);
  if (row === undefined) throw new Error(`no row saying ${happened}`);
  return row;
}

export async function viewRow(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(row).getByRole("button", { name: "View" }));
  return screen.findByRole("dialog");
}

export async function closeDialog(user: UserEvent, dialog: HTMLElement) {
  await user.click(within(dialog).getAllByRole("button", { name: "Close" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

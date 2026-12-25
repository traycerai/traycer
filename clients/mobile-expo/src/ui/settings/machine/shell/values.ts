import {
  configurationShellValueSchema,
  configurationVariableValueSchema,
} from "@/hooks/environment/team/configuration-item-values";
import { configurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import type { Environment } from "../../environments";
import type { ConfigurationItem, ItemAddress, Items, ItemValue } from "./items";
import type { Written } from "./sheet";

export function mayEdit({ role }: Environment): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

export interface Shell {
  readonly path: string;
  readonly args: readonly string[];
}

export const noShell: Shell = { path: "", args: [] };

export function variableValue(value: unknown): string | null {
  const parsed = configurationVariableValueSchema.safeParse(value);
  return parsed.success ? parsed.data.value : "";
}

/** A host may store a shell with no arguments of its own. */
const looseShellSchema = configurationShellValueSchema.partial({ args: true });

export function shellValue(value: unknown): Shell {
  const parsed = looseShellSchema.safeParse(value);
  return parsed.success
    ? { path: parsed.data.path, args: parsed.data.args ?? [] }
    : noShell;
}

export function shellWords({ path, args }: Shell): string {
  const program = path.trim();
  return program.length === 0 ? "No shell set" : [program, ...args].join(" ");
}

/** The last part of a shell's path: "zsh" for "/bin/zsh". */
export function programName(path: string): string {
  const trimmed = path.trim();
  return trimmed.split(/[\\/]/).at(-1) || trimmed;
}

export function sameShell(left: Shell, right: Shell): boolean {
  return (
    left.path === right.path &&
    left.args.length === right.args.length &&
    left.args.every((arg, index) => arg === right.args[index])
  );
}

export function changedBy(name: string | null): string {
  return `Changed by ${name ?? "another member"} a moment ago`;
}

export const NO_ACCESS = "You no longer have access to change these settings.";

/**
 * The writes of one open editor. Each goes against the revision the person last
 * saw: the one the editor opened on, then the one a refusal named.
 */
export function itemWriter(items: Items, item: ConfigurationItem | null) {
  let revision = item?.revision ?? null;
  return async (address: ItemAddress, value: ItemValue | null): Written => {
    try {
      const answer = await items.write({ address, value, revision });
      if (answer.outcome === "conflict")
        revision = answer.current?.revision ?? null;
      const issue = configurationWriteIssue(answer);
      if (issue === null) return null;
      return issue.kind === "conflict" ? changedBy(issue.changedBy) : NO_ACCESS;
    } catch (error) {
      const failed =
        value === null
          ? "Couldn't remove these settings."
          : "Couldn't save these settings.";
      return failedWriteLine(error, failed, failed);
    }
  };
}

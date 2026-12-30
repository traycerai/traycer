import type { NavigateOptions } from "@tanstack/react-router";
import {
  readTaskAddress,
  taskAddressPath,
} from "@traycer-clients/shared/task-address";
import type { EpicViewTab } from "@/stores/epics/canvas/types";

export const LANDING_ROUTE: NavigateOptions = { to: "/" };

/**
 * Pathname portion of an href - everything before `?` or `#`. Pure string work
 * (no `URL`), so a relative href like `/task/a/b?focus=x#h` parses without a
 * base. The single shared stripper for history/liveness/overlay code.
 */
export function hrefPathname(href: string): string {
  const boundary = href.search(/[?#]/);
  return boundary === -1 ? href : href.slice(0, boundary);
}

/**
 * Whether `href` is `/bot` or under it: saved history and old links can name
 * it, but the router has no such route.
 */
export function isRetiredRouteHref(href: string): boolean {
  const pathname = hrefPathname(href);
  return pathname === "/bot" || pathname.startsWith("/bot/");
}

export function draftRoute(draftId: string): NavigateOptions {
  return {
    to: "/draft/$draftId",
    params: { draftId },
  };
}

export function draftPathname(draftId: string): string {
  return `/draft/${draftId}`;
}

export function readDraftIdFromPath(pathname: string): string | null {
  const match = /^\/draft\/([^/]+)\/?$/.exec(pathname);
  if (match === null || match[1] === "new") return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

const DEFAULT_EPIC_SEARCH = {
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusAgentPublicId: undefined,
  focusThreadId: undefined,
  migrationSource: undefined,
} as const;

export function epicTabRoute(
  tab: Pick<EpicViewTab, "epicId" | "tabId">,
): NavigateOptions {
  return {
    to: "/task/$epicId/$tabId",
    params: { epicId: tab.epicId, tabId: tab.tabId },
    search: DEFAULT_EPIC_SEARCH,
  };
}

type EpicPathInput = Pick<EpicViewTab, "tabId" | "epicId">;

export function epicPathname(input: EpicPathInput): string {
  return taskAddressPath(input.epicId, input.tabId);
}

interface ParsedEpicTabHref {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * The task and tab `href` names, or `null` for any other address. An address
 * with no tab id answers the task id in its place: no tab has that id, so it
 * reads as a tab this window does not know, and the task opens in its own.
 */
export function parseEpicTabHref(href: string): ParsedEpicTabHref | null {
  const address = readTaskAddress(hrefPathname(href));
  return address === null
    ? null
    : { epicId: address.epicId, tabId: address.tabId ?? address.epicId };
}

export function readActiveEpicIdFromPath(pathname: string): string | null {
  return parseEpicTabHref(pathname)?.epicId ?? null;
}

export function readActiveEpicTabIdFromPath(pathname: string): string | null {
  return parseEpicTabHref(pathname)?.tabId ?? null;
}

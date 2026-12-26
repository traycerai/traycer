import { registrableDomainForUrl } from "@traycer/protocol/host/browser/registrable-domain";

/** How long after the person's last input a page, or its site, is in use. */
export const PERSON_USE_MS = 60_000;

/** The sites the person gave input to a page of, by browser partition. */
const lastInputAt = new Map<string, Map<string, number>>();

/**
 * The person gave input to the page at `url` in `partition`. The page's own
 * site counts, never one of content it embeds.
 */
export function noteSiteUsed(partition: string, url: string): void {
  const site = registrableDomainForUrl(url);
  if (site === null) return;
  const sites = lastInputAt.get(partition) ?? new Map<string, number>();
  sites.set(site, performance.now());
  lastInputAt.set(partition, sites);
}

/**
 * Forgets every noted use. For a wake: `performance.now()` stands still while
 * the computer sleeps on Linux, so a use from before would still count.
 */
export function forgetSiteUses(): void {
  lastInputAt.clear();
}

/** Whether the person has just used `site`, a registrable domain, there. */
export function isSiteJustUsed(partition: string, site: string): boolean {
  const at = lastInputAt.get(partition)?.get(site);
  return at !== undefined && performance.now() - at < PERSON_USE_MS;
}

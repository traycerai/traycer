import type { Page } from "@playwright/test";

export interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}

/**
 * Artifact files come from an address no network answers: `ask` gets each one
 * from the fixture in the page.
 */
export async function serveArtifactFiles(
  page: Page,
  ask: (url: string) => Promise<ServedFile | undefined>,
): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await ask(route.request().url());
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
}

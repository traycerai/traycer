/** How often an open page asks whether the website has changed. */
const CHECK_EVERY_MS = 30 * 60_000;
/** More requests than a page sends for files: a browser lists only 250. */
const LISTED_REQUESTS = 3_000;

type FileNames = Readonly<Record<string, string>>;

interface Page {
  /** What loads the app. */
  readonly start: string | null;
  /** The file that stands for each lasting name now (`scripts/import-map.ts`). */
  readonly files: FileNames;
}

/**
 * Fetches what a newer release changed of the files this page has used, while
 * the person works, so their next visit finds them in the browser. Asks
 * nothing of the page they are on: that one stays as it is.
 */
export function keepNextReleaseReady(): void {
  const running = readPage(document);
  if (running === null) return;
  performance.setResourceTimingBufferSize(LISTED_REQUESTS);
  const fetched = new Set<string>();
  const check = async (): Promise<void> => {
    if (savesData()) return;
    // The server answers with a few bytes while the page is the same.
    const answer = await fetch("/", { cache: "no-cache", priority: "low" });
    if (!answer.ok) return;
    const next = readPage(
      new DOMParser().parseFromString(await answer.text(), "text/html"),
    );
    if (next === null) return;
    const used = new Set(
      performance
        .getEntriesByType("resource")
        .map((entry) => new URL(entry.name).pathname),
    );
    for (const file of changedFiles(running, next, used)) {
      if (fetched.has(file)) continue;
      const body = await fetch(file, { priority: "low" });
      // The next check asks for it again.
      if (!body.ok) return;
      // The browser keeps a file once all of it has arrived.
      await body.blob();
      fetched.add(file);
    }
  };
  setInterval(() => {
    // No connection, or half a release: the next check asks again.
    void check().catch(() => undefined);
  }, CHECK_EVERY_MS);
}

function changedFiles(
  running: Page,
  next: Page,
  used: ReadonlySet<string>,
): ReadonlyArray<string> {
  const files = Object.entries(running.files).flatMap(([name, file]) => {
    const newer = next.files[name];
    return newer === undefined || newer === file || !used.has(file)
      ? []
      : [newer];
  });
  return next.start === null || next.start === running.start
    ? files
    : [next.start, ...files];
}

function readPage(page: Document): Page | null {
  const map = page.querySelector('script[type="importmap"]')?.textContent;
  if (!map) return null;
  const { imports }: { readonly imports: FileNames } = JSON.parse(map);
  const start = page.querySelector('script[type="module"][src]');
  return { start: start?.getAttribute("src") ?? null, files: imports };
}

/** The person asked the browser to download less. */
function savesData(): boolean {
  const connection: unknown = Reflect.get(navigator, "connection");
  return (
    typeof connection === "object" &&
    connection !== null &&
    Reflect.get(connection, "saveData") === true
  );
}

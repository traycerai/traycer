import type { SubmoduleChangeset } from "@traycer/protocol/host/git-schemas";
import type { GitSnapshot } from "./git-status";
import type { Root } from "./roots";

export interface SampleText {
  readonly content: string | null;
  readonly truncated: boolean;
  readonly error: string | null;
}
export interface SamplePatch {
  readonly patch: string;
  readonly truncatedAfter: number | null;
}
export interface SampleMedia {
  readonly mediaType: string;
  readonly encoding: "base64" | "text";
  readonly data: string;
  readonly width: number | null;
  readonly height: number | null;
}

/** The second folder of the task, which never answers. */
export const stressUnreadable: Root = {
  path: "/work/design-kit",
  name: "design-kit",
  branch: null,
  isGitRepo: false,
  isPrimary: false,
  state: "ready",
};

const numbered = (count: number, line: (at: number) => string) =>
  Array.from({ length: count }, (_, index) => line(index + 1));

/** About 2,000 lines. "needle" is on every 250th, for Find. */
const catalog = numbered(2_000, (at) =>
  at % 250 === 0
    ? `export const needle${at} = { id: ${at}, label: "needle ${at}" };`
    : `export const item${at} = { id: ${at}, label: "Item ${at}" };`,
);
const log = numbered(
  400,
  (at) => `2026-01-01T00:00:00Z export row=${at} status=ok`,
);

const logo =
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">\n  <rect width="96" height="96" rx="20" fill="#1f6f54"/>\n  <circle cx="48" cy="48" r="22" fill="#fff"/>\n</svg>\n';

const banner = {
  old: "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAR0lEQVR42mN49voXVqQRdQIrorV6hlEHjTpo1EEjzkEDZTEu9aMOGnXQqINGnoNGS+pRB406aNRBo+2h0apj1EGjDhrhDgIAZxE/tcKEp4AAAAAASUVORK5CYII=",
  new: "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAR0lEQVR42mN4+PU1ViTSE4UV0Vo9w6iDRh006qAR56CBshiX+lEHjTpo1EEjz0GjJfWog0YdNOqg0fbQaNUx6qBRB41wBwEAI78xpnZx3IcAAAAASUVORK5CYII=",
};
const receipt =
  "JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFI+PgplbmRvYmoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PgplbmRvYmoKMyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDIgMCBSL01lZGlhQm94WzAgMCAyMDAgMTQwXS9Db250ZW50cyA0IDAgUi9SZXNvdXJjZXM8PC9Gb250PDwvRjEgNSAwIFI+Pj4+Pj4KZW5kb2JqCjQgMCBvYmoKPDwvTGVuZ3RoIDQ0Pj5zdHJlYW0KQlQgL0YxIDE4IFRmIDI0IDkwIFRkIChTYW1wbGUgcmVjZWlwdCkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8L1R5cGUvRm9udC9TdWJ0eXBlL1R5cGUxL0Jhc2VGb250L0hlbHZldGljYT4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1NCAwMDAwMCBuIAowMDAwMDAwMTA1IDAwMDAwIG4gCjAwMDAwMDAyMTcgMDAwMDAgbiAKMDAwMDAwMDMwOCAwMDAwMCBuIAp0cmFpbGVyCjw8L1NpemUgNi9Sb290IDEgMCBSPj4Kc3RhcnR4cmVmCjM3MQolJUVPRgo=";

export function stressMedia(
  path: string,
  side: "old" | "new",
): SampleMedia | null {
  switch (path) {
    case "art/banner.png":
      return {
        mediaType: "image/png",
        encoding: "base64",
        data: banner[side],
        width: 48,
        height: 32,
      };
    case "art/logo.svg":
      return {
        mediaType: "image/svg+xml",
        encoding: "text",
        data: logo,
        width: 96,
        height: 96,
      };
    case "docs/receipt.pdf":
      return {
        mediaType: "application/pdf",
        encoding: "base64",
        data: receipt,
        width: null,
        height: null,
      };
    default:
      return null;
  }
}

const whole = (content: string): SampleText => ({
  content,
  truncated: false,
  error: null,
});
const unread = (error: string): SampleText => ({
  content: null,
  truncated: false,
  error,
});

/** Beyond the files of the plain sample. */
export const stressTexts: ReadonlyMap<string, SampleText> = new Map([
  ["src/catalog.ts", whole(catalog.join("\n"))],
  [
    "data/export.log",
    { content: log.join("\n"), truncated: true, error: null },
  ],
  ["data/catalog.bin", unread("This file is binary.")],
  ["art/banner.png", unread("This file is binary.")],
  ["art/logo.svg", whole(logo)],
  ["art/missing.png", unread("This file could not be found.")],
  ["docs/receipt.pdf", unread("This file is binary.")],
  [".env.local", whole("API_URL=https://api.example.com\n")],
  ["dist/bundle.js", whole("export default {};\n")],
]);
export const stressIgnored: ReadonlySet<string> = new Set([
  ".env.local",
  "dist/",
  "dist/bundle.js",
]);

type Change = GitSnapshot["files"][number];
function change(
  path: string,
  stage: Change["stage"],
  status: Change["status"],
  over: Partial<Change>,
): Change {
  return {
    path,
    previousPath: null,
    status,
    stage,
    isBinary: false,
    insertions: 1,
    deletions: 1,
    sizeBytes: 640,
    stagedOid: null,
    worktreeOid: null,
    gitlink: null,
    ...over,
  };
}

const paymentSdk: SubmoduleChangeset = {
  repoRoot: "/work/storefront/vendor/pay-sdk",
  parentPath: "vendor/pay-sdk",
  branch: "retries",
  repoState: { kind: "clean" },
  files: [change("lib/charge.ts", "unstaged", "modified", {})],
  pointer: {
    kind: "normal",
    recordedPinSha: "2222222",
    submoduleHeadSha: "3333333",
    diverged: false,
    commitChanged: true,
    modifiedContent: true,
    untrackedContent: false,
  },
  availability: { state: "ok" },
};

export const stressStatus: GitSnapshot = {
  branch: "checkout",
  headSha: "0000000",
  repoMode: "normal",
  repoState: { kind: "merge", headRef: "checkout", mergeHeads: ["1111111"] },
  submodules: [paymentSdk],
  files: [
    change("src/checkout/totals.ts", "conflicted", "conflicted", {
      insertions: 4,
      deletions: 0,
    }),
    change("src/checkout/Payment.tsx", "staged", "modified", {}),
    change("src/format/money.ts", "staged", "renamed", {
      previousPath: "src/money.ts",
    }),
    change("src/checkout/Address.tsx", "unstaged", "modified", {}),
    change("src/catalog.ts", "unstaged", "modified", {}),
    change("art/banner.png", "unstaged", "modified", {
      isBinary: true,
      insertions: 0,
      deletions: 0,
      sizeBytes: 128,
    }),
    change("data/export.log", "unstaged", "modified", {
      insertions: 120,
      deletions: 0,
    }),
    change("src/legacy/cart.ts", "unstaged", "deleted", {
      insertions: 0,
      deletions: 3,
    }),
    change("notes/todo.md", "untracked", "untracked", {
      insertions: 3,
      deletions: 0,
    }),
  ],
};

function patch(path: string, header: string, lines: readonly string[]) {
  return `--- a/${path}\n+++ b/${path}\n${header}\n${lines.join("\n")}\n`;
}

/** The line of `src/catalog.ts` that changed, with unchanged lines around it. */
const CHANGED = 1_000;
const around = (from: number, to: number) =>
  catalog.slice(from - 1, to).map((line) => ` ${line}`);

const patches: ReadonlyMap<string, string> = new Map([
  [
    "src/catalog.ts",
    patch("src/catalog.ts", `@@ -${CHANGED - 3},7 +${CHANGED - 3},7 @@`, [
      ...around(CHANGED - 3, CHANGED - 1),
      `-export const item${CHANGED} = { id: ${CHANGED}, label: "Old" };`,
      `+${catalog[CHANGED - 1]}`,
      ...around(CHANGED + 1, CHANGED + 3),
    ]),
  ],
  [
    "src/checkout/totals.ts",
    patch("src/checkout/totals.ts", "@@ -1,2 +1,6 @@", [
      " export function total(items) {",
      "+<<<<<<< HEAD",
      "+  return sum(items) + shipping(items);",
      "+=======",
      "+>>>>>>> gift-cards",
      "   return sum(items);",
    ]),
  ],
  [
    "src/checkout/Payment.tsx",
    patch("src/checkout/Payment.tsx", "@@ -1,3 +1,3 @@", [
      " export function Payment() {",
      '-  return <Button title="Pay" />;',
      '+  return <Button title="Pay now" />;',
      " }",
    ]),
  ],
  [
    "src/format/money.ts",
    patch("src/format/money.ts", "@@ -1,3 +1,3 @@", [
      " export function money(cents) {",
      "-  return `${cents / 100}`;",
      "+  return (cents / 100).toFixed(2);",
      " }",
    ]),
  ],
  [
    "src/legacy/cart.ts",
    patch("src/legacy/cart.ts", "@@ -1,3 +0,0 @@", [
      "-export function cart() {",
      "-  return [];",
      "-}",
    ]),
  ],
  [
    "notes/todo.md",
    patch("notes/todo.md", "@@ -0,0 +1,3 @@", [
      "+# To do",
      "+- Saved addresses",
      "+- Gift cards",
    ]),
  ],
  [
    "lib/charge.ts",
    patch("lib/charge.ts", "@@ -1,3 +1,3 @@", [
      " export async function charge(order) {",
      "-  return send(order);",
      "+  return retry(() => send(order));",
      " }",
    ]),
  ],
]);

const logAdded = log.slice(0, 120).map((line) => `+${line}`);

export function stressPatch(path: string, full: boolean): SamplePatch | null {
  if (path === "data/export.log") {
    const shown = full ? logAdded : logAdded.slice(0, 20);
    return {
      patch: patch(path, `@@ -0,0 +1,${shown.length} @@`, shown),
      truncatedAfter: full ? null : 1_024,
    };
  }
  const found = patches.get(path);
  return found === undefined ? null : { patch: found, truncatedAfter: null };
}

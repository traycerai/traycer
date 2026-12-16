import type { WorkItemRef } from "@traycer/protocol/host/factory-dashboard";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { workLabelDisplay } from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * A work item's result or a change's reference as the dashboard shows it.
 * `href` is set only where the reference names a web page unambiguously: an
 * http(s) URL, or a GitHub pull request, issue or commit named in the
 * github.com form. Everything else is text, since an agent writes these
 * fields and a guessed address could open the wrong page.
 */
interface WorkRefView {
  readonly text: string;
  readonly href: string | null;
  /** How the link opens: GitHub pages follow the GitHub link setting. */
  readonly linkKind: "github" | "markdown";
}

const GITHUB_OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const GITHUB_REPO = "[A-Za-z0-9._-]{1,100}";
/** `owner/repo#123`, the github.com form; another host is prefixed and left as text. */
const GITHUB_NUMBERED = new RegExp(
  `^(${GITHUB_OWNER})/(${GITHUB_REPO})#([1-9][0-9]{0,9})$`,
);
const GITHUB_REPO_ONLY = new RegExp(`^(${GITHUB_OWNER})/(${GITHUB_REPO})$`);
const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

const GITHUB_LABEL_PATHS = new Map([
  ["github.pr", "pull"],
  ["github.issue", "issues"],
]);

function textOnly(text: string): WorkRefView {
  return { text, href: null, linkKind: "markdown" };
}

function githubHref(...segments: readonly string[]): string {
  return `https://github.com/${segments.map(encodeURIComponent).join("/")}`;
}

function urlRefView(url: string): WorkRefView {
  const parsed = parseHttpUrl(url);
  if (parsed === null) return textOnly(url);
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  return {
    text: `${parsed.host}${path}`,
    href: parsed.href,
    linkKind: parsed.hostname === "github.com" ? "github" : "markdown",
  };
}

function labelRefView(
  label: Extract<WorkItemRef, { type: "label" }>["label"],
): WorkRefView {
  const text = workLabelDisplay(label);
  const path = GITHUB_LABEL_PATHS.get(label.key);
  if (path === undefined) return textOnly(text);
  const match = GITHUB_NUMBERED.exec(label.value);
  if (match === null) return textOnly(text);
  const [, owner = "", repo = "", number = ""] = match;
  return {
    text,
    href: githubHref(owner, repo, path, number),
    linkKind: "github",
  };
}

function commitRefView(repo: string, sha: string): WorkRefView {
  const text = `${repo}@${sha.slice(0, 7)}`;
  const match = GITHUB_REPO_ONLY.exec(repo);
  if (match === null || !COMMIT_SHA.test(sha)) return textOnly(text);
  const [, owner = "", name = ""] = match;
  return {
    text,
    href: githubHref(owner, name, "commit", sha),
    linkKind: "github",
  };
}

export function workRefView(ref: WorkItemRef): WorkRefView {
  switch (ref.type) {
    case "url":
      return urlRefView(ref.url);
    case "label":
      return labelRefView(ref.label);
    case "commit":
      return commitRefView(ref.repo, ref.sha);
    case "artifact":
      return textOnly(ref.path);
    case "message":
      return textOnly("A message");
  }
}

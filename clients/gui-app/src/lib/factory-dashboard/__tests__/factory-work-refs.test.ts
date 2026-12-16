import { describe, expect, it } from "vitest";
import type { WorkItemRef } from "@traycer/protocol/host/factory-dashboard";
import { workRefView } from "@/lib/factory-dashboard/factory-work-refs";

function label(key: string, value: string): WorkItemRef {
  return { type: "label", label: { key, value } };
}

describe("workRefView", () => {
  it("links an http(s) url, naming a GitHub page for the GitHub link setting", () => {
    expect(
      workRefView({ type: "url", url: "https://github.com/o/r/pull/1" }),
    ).toEqual({
      text: "github.com/o/r/pull/1",
      href: "https://github.com/o/r/pull/1",
      linkKind: "github",
    });
    expect(workRefView({ type: "url", url: "https://example.com/" })).toEqual({
      text: "example.com",
      href: "https://example.com/",
      linkKind: "markdown",
    });
  });

  it("leaves a url that is not http(s) as text", () => {
    expect(workRefView({ type: "url", url: "javascript:alert(1)" })).toEqual({
      text: "javascript:alert(1)",
      href: null,
      linkKind: "markdown",
    });
  });

  it("links a GitHub pull request or issue named owner/repo#number", () => {
    expect(workRefView(label("github.pr", "owner/repo#12"))).toMatchObject({
      text: "PR #12",
      href: "https://github.com/owner/repo/pull/12",
      linkKind: "github",
    });
    expect(workRefView(label("github.issue", "owner/repo#12"))).toMatchObject({
      text: "Issue #12",
      href: "https://github.com/owner/repo/issues/12",
    });
  });

  it("leaves a reference on another GitHub host as text", () => {
    expect(
      workRefView(label("github.pr", "ghe.example.com/owner/repo#12")).href,
    ).toBeNull();
  });

  it("links a commit of owner/repo with a hex sha and names its short sha", () => {
    expect(
      workRefView({ type: "commit", repo: "owner/repo", sha: "abcdef1234567" }),
    ).toEqual({
      text: "owner/repo@abcdef1",
      href: "https://github.com/owner/repo/commit/abcdef1234567",
      linkKind: "github",
    });
  });

  it("leaves a commit on another host, or with a sha that is not hex, as text", () => {
    expect(
      workRefView({
        type: "commit",
        repo: "ghe.example.com/owner/repo",
        sha: "abcdef1234567",
      }).href,
    ).toBeNull();
    expect(
      workRefView({ type: "commit", repo: "owner/repo", sha: "zzzzzzzz" }).href,
    ).toBeNull();
  });

  it("shows an artifact by its path and a message as a message", () => {
    expect(workRefView({ type: "artifact", path: "docs/plan.md" })).toEqual({
      text: "docs/plan.md",
      href: null,
      linkKind: "markdown",
    });
    expect(workRefView({ type: "message", messageId: "m1" }).text).toBe(
      "A message",
    );
  });
});

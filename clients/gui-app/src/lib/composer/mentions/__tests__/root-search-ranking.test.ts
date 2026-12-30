import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { MentionMenuEntry, MentionProviderId } from "../providers";
import {
  rankRootSearchEntries,
  type RootSearchCandidate,
} from "../root-search-ranking";

function entry(fields: {
  id: string;
  label: string;
  detail?: string;
  description?: string;
}): MentionMenuEntry {
  return {
    id: fields.id,
    labelPrefix: null,
    label: fields.label,
    detail: fields.detail ?? "",
    description: fields.description ?? "",
    searchText: null,
    disabledReason: null,
    icon: createElement("span"),
    action: { kind: "back" },
    updatedAt: null,
    archived: false,
    dormant: false,
    preview: null,
  };
}

function candidate(
  providerId: MentionProviderId,
  fields: {
    id: string;
    label: string;
    detail?: string;
    description?: string;
    path?: string;
    pickedAt?: number;
  },
): RootSearchCandidate {
  return {
    entry: entry(fields),
    providerId,
    path: fields.path ?? null,
    pickedAt: fields.pickedAt ?? null,
    serverRank: null,
  };
}

/** A PR/issue row: identity in `labelPrefix`, title in `label`. */
function githubCandidate(fields: {
  id: string;
  labelPrefix: string;
  label: string;
  description?: string;
  searchText?: string;
}): RootSearchCandidate {
  return {
    entry: {
      ...entry({
        id: fields.id,
        label: fields.label,
        description: fields.description,
      }),
      labelPrefix: fields.labelPrefix,
      searchText: fields.searchText ?? null,
      disabledReason: null,
    },
    providerId: "pull-requests",
    path: null,
    pickedAt: null,
    serverRank: null,
  };
}

function rankedLabels(
  candidates: ReadonlyArray<RootSearchCandidate>,
  query: string,
): string[] {
  return rankRootSearchEntries(candidates, query).entries.map(
    (item) => item.label,
  );
}

describe("rankRootSearchEntries", () => {
  it("returns candidates unchanged for an empty query", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "zeta.ts" }),
      candidate("artifacts", { id: "a1", label: "Auth spec" }),
    ];
    expect(rankedLabels(candidates, "  ")).toEqual(["zeta.ts", "Auth spec"]);
  });

  it("ranks a strong artifact title above weaker file-path hits regardless of provider order", () => {
    const candidates = [
      candidate("files", {
        id: "f1",
        label: "authorization-helpers.test.ts",
        detail: "src/deep/nested",
      }),
      candidate("files", {
        id: "f2",
        label: "oauth-thing.ts",
        detail: "src",
      }),
      candidate("artifacts", { id: "a1", label: "Auth plan" }),
    ];
    const labels = rankedLabels(candidates, "auth plan");
    expect(labels[0]).toBe("Auth plan");
  });

  it("breaks an equal-quality tie in favor of curated entries via the provider boost", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "auth" }),
      candidate("artifacts", { id: "a1", label: "auth" }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual(["auth", "auth"]);
    expect(
      rankRootSearchEntries(candidates, "auth").entries.map((item) => item.id),
    ).toEqual(["a1", "f1"]);
  });

  it("ranks a label-prefix hit above a shorter label-substring hit with a better fuse score", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "oauth.ts" }),
      candidate("files", { id: "f2", label: "authorization-helpers.test.ts" }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual([
      "authorization-helpers.test.ts",
      "oauth.ts",
    ]);
  });

  it("does not let the provider boost push a label-substring hit above a label-prefix hit", () => {
    const candidates = [
      candidate("artifacts", { id: "a1", label: "oauth rollout plan" }),
      candidate("files", { id: "f1", label: "auth-helpers.ts" }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual([
      "auth-helpers.ts",
      "oauth rollout plan",
    ]);
  });

  it("keeps unmatched rows appended after all tiered rows", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "zz-unrelated.bin" }),
      candidate("files", { id: "f2", label: "oauth.ts" }),
      candidate("artifacts", { id: "a1", label: "Auth spec" }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual([
      "Auth spec",
      "oauth.ts",
      "zz-unrelated.bin",
    ]);
  });

  it("appends source-matched rows the client cannot re-match instead of dropping them", () => {
    const candidates = [
      candidate("files", {
        id: "f1",
        label: "zz-unrelated.bin",
        detail: "vendor",
      }),
      candidate("artifacts", { id: "a1", label: "Auth spec" }),
    ];
    const labels = rankedLabels(candidates, "auth");
    expect(labels).toEqual(["Auth spec", "zz-unrelated.bin"]);
  });

  it("reports how many rows actually matched, not counting appended rows", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "zz-unrelated.bin" }),
      candidate("artifacts", { id: "a1", label: "Auth spec" }),
    ];
    const ranked = rankRootSearchEntries(candidates, "auth");
    expect(ranked.entries).toHaveLength(2);
    expect(ranked.matchedCount).toBe(1);
  });

  it("reports zero matches when only appended rows remain", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "zz-unrelated.bin" }),
    ];
    const ranked = rankRootSearchEntries(candidates, "qqqq");
    expect(ranked.entries).toHaveLength(1);
    expect(ranked.matchedCount).toBe(0);
  });

  it("reports no match count for an empty query", () => {
    const candidates = [candidate("files", { id: "f1", label: "zeta.ts" })];
    expect(rankRootSearchEntries(candidates, "  ").matchedCount).toBeNull();
  });

  it("keeps original order among appended unmatched rows", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "first.bin" }),
      candidate("folders", { id: "d1", label: "second-dir" }),
      candidate("artifacts", { id: "a1", label: "Auth spec" }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual([
      "Auth spec",
      "first.bin",
      "second-dir",
    ]);
  });

  // A PR/issue row carries its identity in `labelPrefix` and its TITLE in
  // `label`, because the two truncate differently. Tiering on `label` alone
  // put the row a query names exactly in the bottom tier.
  it("ranks an exact GitHub reference above a title that merely contains it", () => {
    const candidates = [
      candidate("artifacts", { id: "a1", label: "#4917 postmortem draft" }),
      githubCandidate({
        id: "pr1",
        labelPrefix: "#4917",
        label: "Stop the busy-loop",
      }),
    ];

    expect(rankedLabels(candidates, "#4917")[0]).toBe("Stop the busy-loop");
  });

  it("still ranks a GitHub row by its title when the query is a title", () => {
    // The control. The fix must not buy the reference case by demoting the
    // title case - which is what tiering on `labelPrefix + label` joined
    // together would have done, since that no longer STARTS with the title.
    const candidates = [
      candidate("artifacts", { id: "a1", label: "Notes about stopping" }),
      githubCandidate({
        id: "pr1",
        labelPrefix: "#4917",
        label: "Stop the busy-loop",
      }),
    ];

    expect(rankedLabels(candidates, "stop")[0]).toBe("Stop the busy-loop");
  });

  // The repository-qualified reference form. `labelPrefix` is only `#123`, so
  // the identity a qualified query names lives in `description` - tiering
  // without it put the exact row in the bottom tier, below any row whose label
  // merely starts with those characters.
  it("ranks a repository-qualified reference above a label that starts with it", () => {
    const candidates = [
      candidate("artifacts", {
        id: "a1",
        label: "acme/widgets#123 postmortem",
      }),
      githubCandidate({
        id: "pr1",
        labelPrefix: "#123",
        label: "Stop the busy-loop",
        description: "acme/widgets#123",
      }),
    ];

    expect(rankedLabels(candidates, "acme/widgets#123")[0]).toBe(
      "Stop the busy-loop",
    );
  });

  it("still ranks a GitHub row by its title when the query is a title", () => {
    // The control, repeated for the description path: adding a third tiering
    // field must not let an unrelated description outrank a real title match.
    const candidates = [
      candidate("artifacts", { id: "a1", label: "Notes about stopping" }),
      githubCandidate({
        id: "pr1",
        labelPrefix: "#123",
        label: "Stop the busy-loop",
        description: "acme/widgets#123",
      }),
    ];

    expect(rankedLabels(candidates, "stop")[0]).toBe("Stop the busy-loop");
  });
});

describe("path rows", () => {
  it("ranks a folder whose name exactly matches above files inside it that also start with the query", () => {
    const withPath: RootSearchCandidate[] = [
      candidate("files", {
        id: "f1",
        label: "composer-content.ts",
        detail: "src/lib/composer",
        description: "src/lib/composer",
        path: "src/lib/composer/composer-content.ts",
      }),
      candidate("files", {
        id: "f2",
        label: "composer-clipboard.ts",
        detail: "src/lib/composer",
        description: "src/lib/composer",
        path: "src/lib/composer/composer-clipboard.ts",
      }),
      candidate("folders", {
        id: "d1",
        label: "composer",
        detail: "src/lib",
        description: "src/lib",
        path: "src/lib/composer/",
      }),
    ];
    expect(rankedLabels(withPath, "compos")[0]).toBe("composer");

    // CONTROL: the same rows in the pre-fix shape - no `path`, so ranking
    // falls back to `detail`/`description` (the dirname, counted twice).
    // Proves the fixture actually discriminates between the two ranking
    // strategies rather than the folder winning either way.
    const withoutPath: RootSearchCandidate[] = withPath.map((entry) => ({
      ...entry,
      path: null,
    }));
    expect(rankedLabels(withoutPath, "compos")[0]).not.toBe("composer");
  });

  it("matches a query spanning a path boundary on the full path, and the shorter path wins the tie", () => {
    const candidates: RootSearchCandidate[] = [
      candidate("files", {
        id: "f1",
        label: "types.ts",
        detail: "src/lib/composer",
        path: "src/lib/composer/types.ts",
      }),
      candidate("folders", {
        id: "d1",
        label: "composer",
        detail: "src/lib",
        path: "src/lib/composer/",
      }),
    ];
    const ranked = rankRootSearchEntries(candidates, "lib/comp");
    expect(ranked.matchedCount).toBe(2);
    expect(ranked.entries[0].label).toBe("composer");
  });

  it("never lets provider order decide a tie - a recent pick wins over a stranger", () => {
    const candidates: RootSearchCandidate[] = [
      candidate("files", {
        id: "f1",
        label: "auth.ts",
        path: "src/lib/auth.ts",
      }),
      candidate("folders", {
        id: "d1",
        label: "auth.ts",
        path: "src/lib/auth.ts",
        pickedAt: 1000,
      }),
    ];
    expect(
      rankRootSearchEntries(candidates, "auth").entries.map((item) => item.id),
    ).toEqual(["d1", "f1"]);
  });

  it("never lets provider order decide a tie - falls back to the shorter-path rule", () => {
    const candidates: RootSearchCandidate[] = [
      candidate("files", {
        id: "f1",
        label: "auth.ts",
        path: "src/lib/composer/mentions/auth.ts",
      }),
      candidate("folders", {
        id: "d1",
        label: "auth.ts",
        path: "src/lib/auth.ts",
      }),
    ];
    expect(
      rankRootSearchEntries(candidates, "auth").entries.map((item) => item.id),
    ).toEqual(["d1", "f1"]);
  });

  it("nudges recency but never crosses tiers - a picked substring hit stays below a fresh prefix hit", () => {
    const candidates: RootSearchCandidate[] = [
      candidate("files", {
        id: "f-prefix",
        label: "auth-helpers.ts",
        path: "src/auth-helpers.ts",
      }),
      candidate("files", {
        id: "f-substring",
        label: "oauth.ts",
        path: "src/oauth.ts",
        pickedAt: 1,
      }),
    ];
    expect(rankedLabels(candidates, "auth")).toEqual([
      "auth-helpers.ts",
      "oauth.ts",
    ]);
  });

  it("reorders inside a tier by recency", () => {
    const candidates: RootSearchCandidate[] = [
      candidate("files", {
        id: "a",
        label: "auth-a.ts",
        path: "src/auth-a.ts",
      }),
      candidate("files", {
        id: "b",
        label: "auth-b.ts",
        path: "src/auth-b.ts",
        pickedAt: 5,
      }),
    ];
    expect(
      rankRootSearchEntries(candidates, "auth").entries.map((item) => item.id),
    ).toEqual(["b", "a"]);
  });
});

describe("bots beside files and folders", () => {
  it("lists every bot whose name contains the query above them, and no bot that only resembles it", () => {
    const candidates = [
      candidate("folders", { id: "d1", label: "debug", path: "src/debug" }),
      candidate("files", { id: "f1", label: "debug.ts", path: "src/debug.ts" }),
      candidate("bots", { id: "b1", label: "Debug Agent Routing Failure" }),
      candidate("bots", { id: "b2", label: "Help debug the relay" }),
      candidate("bots", { id: "b3", label: "Deb ugly" }),
    ];

    const labels = rankedLabels(candidates, "debug");
    expect(labels.slice(0, 4)).toEqual([
      "Debug Agent Routing Failure",
      "Help debug the relay",
      "debug",
      "debug.ts",
    ]);
    expect(labels.at(-1)).toBe("Deb ugly");
  });

  it("lists a bot above them when its name holds the query's words apart", () => {
    const candidates = [
      candidate("files", {
        id: "f1",
        label: "debug routing.md",
        path: "docs/debug routing.md",
      }),
      candidate("bots", { id: "b1", label: "Debug Agent Routing Failure" }),
    ];

    expect(rankedLabels(candidates, "debug routing")).toEqual([
      "Debug Agent Routing Failure",
      "debug routing.md",
    ]);
  });

  it("lists and counts a bot whose words the fuzzy pass misses, leaving the other rows in order", () => {
    const candidates = [
      candidate("files", {
        id: "f1",
        label: "migrate-webhooks-queue.ts",
        path: "src/migrate-webhooks-queue.ts",
      }),
      candidate("threads", { id: "t1", label: "migrate webhooks queue notes" }),
      candidate("bots", {
        id: "b1",
        label: "Migrate billing webhooks to queue",
      }),
      candidate("bots", { id: "b2", label: "Unrelated" }),
    ];
    const without = rankRootSearchEntries(
      candidates.filter(({ entry: { id } }) => id !== "b1"),
      "migrate webhooks queue",
    );
    const ranked = rankRootSearchEntries(candidates, "migrate webhooks queue");

    const ids = ranked.entries.map(({ id }) => id);
    expect(ids.indexOf("b1")).toBeLessThan(ids.indexOf("f1"));
    expect(ids.filter((id) => id !== "b1")).toEqual(
      without.entries.map(({ id }) => id),
    );
    expect(ranked.matchedCount).toBe((without.matchedCount ?? 0) + 1);
  });

  it("lists a bot above them when its words are typed in another order", () => {
    const candidates = [
      candidate("files", {
        id: "f1",
        label: "debug routing.md",
        path: "docs/debug routing.md",
      }),
      candidate("bots", { id: "b1", label: "Routing Failure Debug Agent" }),
    ];

    expect(rankedLabels(candidates, "debug routing")).toEqual([
      "Routing Failure Debug Agent",
      "debug routing.md",
    ]);
  });
});

describe("search-only text", () => {
  it("counts a row matched only through its search-only text", () => {
    // The author's login lives in no rendered segment, so before
    // `entry.searchText` joined the Fuse keys this row was appended without
    // counting - and `matchedCount: 0` let the settled zero-match dismissal
    // close the picker over a row it was showing.
    const ranked = rankRootSearchEntries(
      [
        githubCandidate({
          id: "pr1",
          labelPrefix: "#4917",
          label: "Stop the busy-loop",
          searchText: "octocat",
        }),
      ],
      "octocat",
    );

    expect(ranked.matchedCount).toBe(1);
    expect(ranked.entries).toHaveLength(1);
  });

  it("appends without counting when no field carries the match", () => {
    // The control: the same row minus its search-only text stays VISIBLE
    // (unmatched rows are appended, never dropped) but does not gate the
    // dismissal - the distinction `matchedCount` exists to draw.
    const ranked = rankRootSearchEntries(
      [
        githubCandidate({
          id: "pr1",
          labelPrefix: "#4917",
          label: "Stop the busy-loop",
        }),
      ],
      "octocat",
    );

    expect(ranked.matchedCount).toBe(0);
    expect(ranked.entries).toHaveLength(1);
  });
});

describe("server-ranked rows", () => {
  function serverRanked(
    fields: { id: string; label: string },
    serverRank: number,
  ): RootSearchCandidate {
    return { ...candidate("artifacts", fields), serverRank };
  }

  it("counts a row its source matched but the fuzzy pass cannot see, ahead of the appended rows", () => {
    const candidates = [
      candidate("files", { id: "f1", label: "zz-unrelated.bin" }),
      serverRanked({ id: "a1", label: "Unrelated title" }, 0),
    ];
    const ranked = rankRootSearchEntries(candidates, "auth");

    expect(ranked.matchedCount).toBe(1);
    expect(ranked.entries.map((row) => row.label)).toEqual([
      "Unrelated title",
      "zz-unrelated.bin",
    ]);
  });

  it("keeps the source's order among them inside the slots they hold", () => {
    const candidates = [
      serverRanked({ id: "a1", label: "xx authentic" }, 0),
      candidate("files", { id: "f1", label: "auth guide" }),
      serverRanked({ id: "a2", label: "Auth" }, 1),
    ];

    expect(rankedLabels(candidates, "auth")).toEqual([
      "xx authentic",
      "auth guide",
      "Auth",
    ]);
  });
});

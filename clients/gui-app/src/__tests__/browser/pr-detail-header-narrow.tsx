import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PrDetailCore,
  PrSourceNotice,
} from "@traycer/protocol/host/pr-schemas";
import { PrDetailHeader } from "@/components/epic-canvas/pr/pr-detail-header";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * Real-layout fixture for `PrDetailHeader` inside `PrDetailBody`'s `px-6`
 * shell: verifies the header wraps its utility cluster onto a second line at a
 * narrow split-pane width (270px) without crushing `<h1>`, and keeps both on a
 * single row at a wide pane width (800px). Driven by
 * `browser-tests/pr-detail-header-narrow.spec.ts`.
 */

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH_PARAM = Number(PARAMS.get("width") ?? "270");
const PANE_WIDTH =
  Number.isFinite(WIDTH_PARAM) && WIDTH_PARAM > 0 ? WIDTH_PARAM : 270;
const SHOW_NOTICE = PARAMS.get("notice") === "1";
const STALE_DATE = PARAMS.get("stale") === "1";

const RECENT_OBSERVED_AT = Date.now() - 2 * 60_000;
// A timestamp from a prior year formats with month, day, and year
// (e.g. "Updated Sep 28, 2025"), pushing the utility cluster past the 222px
// inner width of a 270px pane when paired with the pause notice.
const STALE_OBSERVED_AT = Date.UTC(2025, 8, 28, 12, 0, 0);
const OBSERVED_AT = STALE_DATE ? STALE_OBSERVED_AT : RECENT_OBSERVED_AT;

const RATE_LIMITED_NOTICE: PrSourceNotice = {
  kind: "rate-limited",
  retryAt: null,
};

const CORE: PrDetailCore = {
  observedAt: OBSERVED_AT,
  githubHost: "github.com",
  base: { owner: "acme", repo: "widgets", prNumber: 428 },
  prUrl: "https://github.com/acme/widgets/pull/428",
  state: "open",
  isDraft: false,
  title: "Fix narrow PR header wrapping on split panes",
  body: "Keeps the pull request title readable when a tile narrows.",
  author: { login: "octocat", avatarUrl: null },
  baseRefName: "main",
  headRefName: "fix/pr-header-narrow-wrap",
  headRefOid: "abc123",
  additions: 12,
  deletions: 4,
  checksRollup: { success: 1, failure: 0, pending: 0, total: 1 },
  reviewDecision: null,
  reviewRequests: [],
  commentCount: 0,
  updatedAt: OBSERVED_AT,
  mergedAt: null,
  repoIdentifier: { owner: "acme", repo: "widgets" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

export function PrDetailHeaderNarrowFixture(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <div
          data-testid="pr-detail-pane"
          className="min-h-safe-svh bg-canvas text-foreground"
          style={{ width: PANE_WIDTH }}
        >
          <div
            className="@container flex h-full min-h-0 flex-col overflow-y-auto"
            data-testid="pr-detail-body"
          >
            <div
              className="mx-auto flex w-full min-w-0 shrink-0 max-w-3xl gap-8 px-6"
              data-testid="pr-detail-shell"
            >
              <div
                className="flex min-w-0 flex-1 flex-col gap-5"
                data-testid="pr-detail-column"
              >
                <div
                  className="sticky top-0 z-20 -mx-1 flex min-w-0 flex-col gap-3 bg-canvas px-1 pt-8 pb-3"
                  data-testid="pr-detail-sticky-bar"
                >
                  <PrDetailHeader
                    core={CORE}
                    epicId="epic-1"
                    notLive={false}
                    observedAt={OBSERVED_AT}
                    notice={SHOW_NOTICE ? RATE_LIMITED_NOTICE : null}
                    refreshing={false}
                    onRefresh={() => undefined}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing root");
createRoot(root).render(<PrDetailHeaderNarrowFixture />);

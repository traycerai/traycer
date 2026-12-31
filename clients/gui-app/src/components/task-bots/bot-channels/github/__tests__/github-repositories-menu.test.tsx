import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import type { BotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";
import { GithubRepositoriesMenu } from "../github-repositories-menu";
import { BOT } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { ACME, installKeyOf } from "./github-channel-test-support";

const places = vi.hoisted((): { current: BotTriggerScopeOptions } => ({
  current: {
    status: "ready",
    options: [{ key: "repo:2", label: "acme/other" }],
    whole: null,
    retry: null,
    hasMore: true,
    nextPage: null,
    loadingMore: false,
    moreFailed: false,
    loadMore: () => Promise.resolve(),
    manageUrl: null,
    refresh: () => undefined,
    refreshing: false,
  },
}));

vi.mock("@/hooks/bot-triggers/use-bot-connector-options", () => ({
  useBotTriggerScopeOptions: () => places.current,
}));
vi.mock("@/hooks/ui/use-bot-editor-sheet", () => ({
  useBotEditorSheet: () => false,
}));

afterEach(cleanup);

describe("GithubRepositoriesMenu", () => {
  it("keeps a picked repository provisional until the complete list excludes it", async () => {
    const user = userEvent.setup();
    const reach = {
      kind: "picked" as const,
      repositories: [
        {
          installKey: installKeyOf(ACME),
          scopeKey: "repo:3",
          label: "acme/web",
          connected: true,
        },
      ],
    };
    const menu = () => (
      <GithubRepositoriesMenu
        bot={BOT}
        accounts={[{ installKey: installKeyOf(ACME), account: "acme" }]}
        scopeKind="repository"
        reach={reach}
        disabled={false}
        onChange={vi.fn()}
      />
    );
    const view = render(menu());
    await user.click(screen.getByRole("button", { name: /acme\/web/ }));
    expect(await screen.findByText("acme/other")).toBeTruthy();
    expect(screen.queryByText("Not connected")).toBeNull();

    places.current = {
      ...places.current,
      hasMore: false,
      whole: places.current.options,
    };
    view.rerender(menu());

    expect(screen.getByText("Not connected")).toBeTruthy();
  });
});

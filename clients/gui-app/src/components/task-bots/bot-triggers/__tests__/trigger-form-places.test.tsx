/**
 * The place list of a trigger's form and the numbers beside its events. Over a
 * fake connector client (`bot-triggers-test-support.tsx`).
 */
import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BASE,
  choosePlace,
  createServer,
  deferred,
  endTriggersTest,
  mount,
  only,
  openEdit,
  openPlaces,
  openService,
  placeControl,
  saveButton,
  single,
  startTriggersTest,
  type OptionsPage,
  type Server,
  type ServerState,
} from "./bot-triggers-test-support";
import {
  PROJECTS,
  SENTRY_FORM,
  closeMenu,
  openFilter,
  sentryRow,
} from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const SENTRY_ONLY = { ...BASE, services: [SENTRY_FORM] };

function row(scopeKey: string) {
  return sentryRow(scopeKey, [{ kind: "issue.created", parameters: {} }]);
}

function laterPageReads(server: Server) {
  return only(server, "options.list").filter(
    (request) => request.query.cursor !== undefined,
  );
}

/** Projects numbered from 1, listed in pages of `size`. */
function projectPages(count: number, size: number) {
  const pages: Record<string, OptionsPage> = {};
  for (let start = 0; start < count; start += size) {
    const end = Math.min(start + size, count);
    pages[start === 0 ? "root" : String(start)] = {
      options: Array.from({ length: end - start }, (_, index) => ({
        key: `project:${start + index + 1}`,
        label: `Team project ${start + index + 1}`,
      })),
      nextCursor: end < count ? String(end) : null,
    };
  }
  return pages;
}

const failLaterPages: NonNullable<ServerState["intercept"]> = (request) =>
  request.op === "options.list" && request.query.cursor !== undefined
    ? Promise.resolve({ kind: "unavailable" })
    : null;

describe("the places of a project list", () => {
  it("stops at a later page that fails, and doesn't ask again by itself", async () => {
    const server = createServer({
      options: PROJECTS,
      optionsCursor: "next",
      intercept: failLaterPages,
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openService("Sentry");

    await openPlaces(user, "sentry");
    expect(await screen.findByText("Couldn't load projects")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await user.type(screen.getByPlaceholderText("Search projects"), "Inb");

    expect(screen.getByText("Couldn't load projects")).toBeTruthy();
    expect(laterPageReads(server)).toHaveLength(1);
  });

  it("reads again on Enter at Try again, without picking the place under the cursor", async () => {
    const server = createServer({
      options: PROJECTS,
      optionsCursor: "next",
      intercept: failLaterPages,
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openService("Sentry");
    await openPlaces(user, "sentry");
    const retry = await screen.findByRole("button", { name: "Try again" });
    await user.hover(screen.getByRole("option", { name: "Web" }));
    act(() => {
      retry.focus();
    });

    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(laterPageReads(server)).toHaveLength(2);
    });
    expect(screen.getByRole("option", { name: "Web" })).toBeTruthy();
    expect(placeControl("sentry").textContent).toBe("All projects");
  });

  it("looks for a saved place on the later pages and names it once found", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [row("project:789")],
      options: PROJECTS,
      optionsCursor: "next",
      laterOptions: [{ key: "project:789", label: "Billing" }],
      optionsHolds: [later.promise, later.promise],
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "1 project");

    await waitFor(() => {
      expect(placeControl("sentry").textContent).toBe("Loading projects");
    });
    later.resolve();

    await waitFor(() => {
      expect(placeControl("sentry").textContent).toBe("Billing");
    });
  });

  it("names a saved place that is many pages into a long list", async () => {
    const server = createServer({
      bindings: [row("project:70")],
      optionsPages: projectPages(70, 10),
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "1 project");

    await waitFor(() => {
      expect(placeControl("sentry").textContent).toBe("Team project 70");
    });
  });

  it("calls a saved place by its number only after the last page", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [row("project:789")],
      options: PROJECTS,
      optionsCursor: "next",
      laterOptions: [{ key: "project:900", label: "Billing" }],
      optionsHolds: [later.promise, later.promise],
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "1 project");

    await waitFor(() => {
      expect(laterPageReads(server)).toHaveLength(2);
    });
    expect(placeControl("sentry").textContent).toBe("Loading projects");
    later.resolve();

    await waitFor(() => {
      expect(placeControl("sentry").textContent).toBe("Project 789");
    });
  });
});

type CountsRequest = Extract<
  BotConnectorSettingsRequest,
  { op: "counts.list" }
>;

/** Counts 12 a place and 5 a level; `held` keeps the answers it picks back. */
function answerCounts(
  held: (request: CountsRequest) => boolean,
): NonNullable<ServerState["intercept"]> {
  const never = new Promise<never>(() => undefined);
  return (request) => {
    if (request.op !== "counts.list") return null;
    if (held(request)) return never;
    return Promise.resolve({
      kind: "ok",
      answer: {
        op: "counts.list",
        counts: request.query.scopeKeys.map((scopeKey) => ({
          scopeKey,
          week: 12,
          byLevel: { fatal: 5, error: 5, warning: 5, info: 5, debug: 5 },
          open: null,
        })),
      },
    });
  };
}

describe("last week's number beside an event", () => {
  it("is gone as soon as the place changes, while the new one is counted", async () => {
    const server = createServer({
      bindings: [row("project:123")],
      options: PROJECTS,
      intercept: answerCounts((request) =>
        request.query.scopeKeys.includes("project:456"),
      ),
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");
    await screen.findByText("12 last week");

    await choosePlace(user, "sentry", "Web");

    expect(screen.queryByText(/last week$/)).toBeNull();
  });

  it("is gone as soon as the ticked levels change, while the new one is counted", async () => {
    const server = createServer({
      bindings: [row("project:123")],
      options: PROJECTS,
      intercept: answerCounts((request) => request.query.want === "levels"),
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");
    await screen.findByText("12 last week");

    await openFilter(user, "Level");
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Fatal" }));
    closeMenu();

    expect(screen.queryByText(/last week$/)).toBeNull();
  });

  it("holds back neither the form nor Save while it isn't answered", async () => {
    const server = createServer({
      options: PROJECTS,
      intercept: answerCounts(() => true),
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openService("Sentry");

    await choosePlace(user, "sentry", "Web");
    await user.click(screen.getByRole("checkbox", { name: "Issue resolved" }));
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.create")).binding.scopeKey).toBe(
      "project:456",
    );
    expect(only(server, "counts.list").length).toBeGreaterThan(0);
  });
});

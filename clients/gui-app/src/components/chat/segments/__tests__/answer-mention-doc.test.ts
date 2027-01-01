import { describe, expect, it, onTestFinished } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  answerMentionDoc,
  drawnAnswerText,
  NO_TASK_TITLES,
} from "@/components/chat/segments/answer-mention-doc";
import {
  coordinatorKey,
  epicScope,
  owner,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { acquireBrowserSessionsCoordinator } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";

const TAB = "a5577cd2-68cb-4859-97a1-06aab4979128";

describe("answerMentionDoc", () => {
  it.each([
    ["@epic:task-1", "task"],
    ["@chat:task-1/chat-1", "agent"],
    ["@terminal:task-1/term-1", "terminal"],
    ["@bot:task-1", "bot"],
    [`@browser-tab:${TAB}`, "tab"],
    ["@html:task-1/page-1", "artifact"],
    ["@github-pr:acme/app#12", "app#12"],
    ["@github-issue:ghe.acme.com/acme/app#7", "app#7"],
    ["@git:branch:feat/chips", "feat/chips"],
    ["@git:commit:abc1234", "abc1234"],
    ["@git:working-tree", "uncommitted changes"],
    ["@src/app.ts", "app.ts"],
    ["@/repo/src/", "src"],
  ])(
    "reads %s as a chip, last in a line or before a full stop",
    (token, name) => {
      const text = `see ${token}.\nthen ${token}`;
      const doc = answerMentionDoc(text, NO_TASK_TITLES);
      expect(
        doc?.content?.map((line) => line.content?.map((node) => node.type)),
      ).toEqual([
        ["text", "mention", "text"],
        ["text", "mention"],
      ]);
      expect(
        doc === null ? "" : extractPlainTextFromComposerJSONContent(doc),
      ).toBe(text);
      expect(drawnAnswerText(text)).toBe(`see ${name}.\nthen ${name}`);
    },
  );

  it("leaves other @ words as text", () => {
    const text =
      "ask @priya about @scope/pkg and @/lib/utils, mail a@b.com or @ me";
    expect(answerMentionDoc(text, NO_TASK_TITLES)).toBeNull();
    expect(drawnAnswerText(text)).toBe(text);
  });

  it.each([
    ["@epic:task-1's owner", "@epic:task-1"],
    ["@epic:task-1—done", "@epic:task-1"],
    ["@chat:task-1/chat-1’s plan", "@chat:task-1/chat-1"],
    ["@git:branch:feat/chips's tip", "@git:branch:feat/chips"],
  ])("ends the reference in %s where its text starts", (text, token) => {
    const [mention, ...rest] =
      answerMentionDoc(text, NO_TASK_TITLES)?.content?.[0].content ?? [];
    expect(mention.attrs?.path).toBe(token.slice(1));
    expect(rest.map((node) => node.text).join("")).toBe(
      text.slice(token.length),
    );
  });

  it("names an open browser tab by its title", () => {
    const client = new FakeStreamClient(true);
    onTestFinished(
      acquireBrowserSessionsCoordinator({
        key: coordinatorKey(epicScope("epic-1"), {}),
        consumerId: Symbol("consumer"),
        scope: epicScope("epic-1"),
        owner: owner({}),
        runtime: {
          browserView: null,
          userId: "user-1",
          localHostId: null,
          presentation: null,
          navigateNested: () => null,
          openTransport: () => ({
            wsStreamClient: client,
            close: () => undefined,
          }),
        },
        createIfMissing: true,
      }),
    );
    client.sessions[0].emit(
      {
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions: [
          sessionInfo({
            sessionId: "session-9",
            tabs: [tabInfo({ tabId: TAB, title: "Cloudflare dashboard" })],
          }),
        ],
      },
      null,
    );

    const doc = answerMentionDoc(`@browser-tab:${TAB}`, NO_TASK_TITLES);
    expect(doc?.content?.[0].content?.[0].attrs).toMatchObject({
      label: "Cloudflare dashboard",
      sessionId: "session-9",
      tabId: TAB,
    });
  });

  it("names a task by a looked-up title", () => {
    const doc = answerMentionDoc(
      "@epic:task-1",
      new Map([["task-1", "Billing cleanup"]]),
    );
    expect(doc?.content?.[0].content?.[0].attrs?.label).toBe("Billing cleanup");
  });
});

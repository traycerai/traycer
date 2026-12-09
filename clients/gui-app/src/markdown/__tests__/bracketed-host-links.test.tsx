import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { cleanup, render, screen } from "@testing-library/react";
import type { Root } from "hast";
import { afterEach, expect, it } from "vitest";
import { TraycerMarkdown } from "@/markdown";
import { rehypeBracketedHostLinks } from "@/markdown/plugins/rehype-bracketed-host-links";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.example/sign-in",
  authnBaseUrl: "https://auth.example",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

function renderMarkdown(markdown: string) {
  return render(
    <RunnerHostContext.Provider value={runnerHost}>
      <TraycerMarkdown
        className={null}
        proseSize="normal"
        components={null}
        remarkPlugins={null}
        rehypePlugins={null}
        quotable={false}
        isStreaming={false}
      >
        {markdown}
      </TraycerMarkdown>
    </RunnerHostContext.Provider>,
    { wrapper: WithTestQueryClient },
  );
}

afterEach(() => {
  cleanup();
});

it("links a bare URL whose host is a bracketed IPv6 address, leaving the sentence's full stop", () => {
  const view = renderMarkdown(
    "Vite is ready at http://[::]:5173/. Python serves http://[::1]:8000/docs?a=1 too",
  );

  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["http://[::]:5173/", "http://[::1]:8000/docs?a=1"]);
  expect(view.container.textContent).toBe(
    "Vite is ready at http://[::]:5173/. Python serves http://[::1]:8000/docs?a=1 too",
  );
});

it("leaves a bracketed host no browser can open as plain text", () => {
  const text =
    "Not addresses: http://[:]/, http://[1:2:3]/ and http://[fe80::1%25en0]/";
  const view = renderMarkdown(text);

  expect(screen.queryAllByRole("link")).toEqual([]);
  expect(view.container.textContent).toBe(text);
});

it("keeps a bracketed URL in code as written, and a written link as one working link", () => {
  renderMarkdown(
    "Run `curl http://[::]:5173/`, open <http://[::1]:8000/> or [the docs](http://[2001:db8::1]/docs)",
  );

  expect(screen.getByText("curl http://[::]:5173/").tagName).toBe("CODE");
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["http://[::1]:8000/", "http://[2001:db8::1]/docs"]);
});

it("leaves the sentence a `)` the URL did not open, and keeps one it did", () => {
  const text =
    "(see http://[::1]/wiki/a(b)), then (http://[::1]:8000/x)? and http://[::1]/y).";
  const view = renderMarkdown(text);

  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual([
    "http://[::1]/wiki/a(b)",
    "http://[::1]:8000/x",
    "http://[::1]/y",
  ]);
  expect(view.container.textContent).toBe(text);
});

it("trims a long run of trailing `)` in time linear in its length", () => {
  const tree: Root = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        properties: {},
        children: [
          { type: "text", value: `http://[::1]/${")".repeat(32_000)}` },
        ],
      },
    ],
  };

  const startedAt = performance.now();
  rehypeBracketedHostLinks()(tree);
  const elapsedMs = performance.now() - startedAt;

  expect(tree.children).toEqual([
    {
      type: "element",
      tagName: "p",
      properties: {},
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "http://[::1]/" },
          children: [{ type: "text", value: "http://[::1]/" }],
        },
        { type: "text", value: ")".repeat(32_000) },
      ],
    },
  ]);
  expect(elapsedMs).toBeLessThan(50);
});

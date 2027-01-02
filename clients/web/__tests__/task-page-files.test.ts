// @vitest-environment node
import { expect, it } from "vitest";
import { filesBeyondApp } from "../scripts/task-page-files";

function chunk(fileName: string, imports: string[], moduleIds: string[]) {
  return { fileName, imports, moduleIds };
}

it("lists what a task needs and the app has not asked for, once each", () => {
  const files = filesBeyondApp({
    chunks: [
      chunk("app.js", ["shared.js"], ["/app.tsx"]),
      chunk("shared.js", [], ["/shared.ts"]),
      chunk("surface.js", ["editor.js", "shared.js"], ["/surface.tsx"]),
      chunk("chats.js", ["editor.js", "rows.js"], ["/chats.tsx"]),
      chunk("editor.js", ["text.js"], ["/editor.ts"]),
      chunk("text.js", ["editor.js"], ["/text.ts"]),
      chunk("rows.js", [], ["/rows.ts"]),
      chunk("settings.js", [], ["/settings.tsx"]),
    ],
    app: "/app.tsx",
    taskPage: ["/surface.tsx", "/chats.tsx"],
  });

  expect(files.toSorted()).toEqual([
    "chats.js",
    "editor.js",
    "rows.js",
    "surface.js",
    "text.js",
  ]);
});

it("stops the build when a part of the task page is in no file", () => {
  expect(() =>
    filesBeyondApp({
      chunks: [chunk("app.js", [], ["/app.tsx"])],
      app: "/app.tsx",
      taskPage: ["/surface.tsx"],
    }),
  ).toThrow("No built file holds /surface.tsx");
});

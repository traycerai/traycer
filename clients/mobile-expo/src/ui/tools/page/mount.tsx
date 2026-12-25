import { type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { linkTo, paint } from "./host";
import type { SharedCommand, SharedEvent } from "./types";

const { post } = linkTo<SharedCommand, SharedEvent<unknown>>();

function Ready() {
  useEffect(() => post({ type: "ready" }), []);
  return null;
}

/** Draws the page and tells the app it can talk to it. */
export function mountPage(page: ReactNode): void {
  paint(window.appPage.look);
  const mount = document.getElementById("page");
  if (mount === null) throw new Error("The page has no root.");
  createRoot(mount, {
    onUncaughtError: (error) =>
      post({
        type: "failed",
        message: error instanceof Error ? error.message : String(error),
      }),
  }).render(
    <>
      {page}
      <Ready />
    </>,
  );
}

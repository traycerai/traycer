import { START_FILES_ID } from "../shared/start-files";

/**
 * Fetches and compiles the files a window starts with; each runs only when it
 * is imported. The page keeps their links in a `<template>`, where they fetch
 * nothing: compiled beside the page's own script they would hold back that
 * script and the window's first paint. The dev server's page has none.
 */
export function fetchStartFiles(page: Document): void {
  const links = page.getElementById(START_FILES_ID);
  if (links instanceof HTMLTemplateElement) page.head.append(links.content);
}

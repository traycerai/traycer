// Until a page reports a title, use the artifact title for the entry page.
// Else use the filename in words, falling back to the path if empty.
export function readablePageName(
  path: string,
  entryPath: string,
  artifactTitle: string,
): string {
  if (path === entryPath) return artifactTitle;
  const fileName = path.split("/").at(-1) ?? path;
  const words = fileName
    .replace(/\.html?$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return words === "" ? path : words.charAt(0).toUpperCase() + words.slice(1);
}

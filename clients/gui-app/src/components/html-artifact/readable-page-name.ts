/**
 * What to call a page that has no title of its own, or has not reported it
 * yet: its file's name in words, and the artifact's name for its first page.
 */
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

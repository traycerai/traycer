import type { WorkspaceFileListDirectoryListing } from "@/lib/workspace/workspace-file-list-tree";
import { labStress } from "../lab-stress";
import type { GitSnapshot } from "./git-status";
import type { Root } from "./roots";
import { foldersHolding } from "./rows";
import {
  stressIgnored,
  stressMedia,
  stressPatch,
  stressStatus,
  stressTexts,
  stressUnreadable,
  type SampleMedia,
  type SamplePatch,
  type SampleText,
} from "./sample-cases";

const sampleRoot: Root = {
  path: "/work/storefront",
  name: "storefront",
  branch: "checkout",
  isGitRepo: true,
  isPrimary: true,
  state: "ready",
};
export const sampleRoots: readonly Root[] = labStress
  ? [sampleRoot, stressUnreadable]
  : [sampleRoot];

const plainFiles: ReadonlyMap<string, string> = new Map([
  [
    "README.md",
    "# Storefront\n\nUse the guest checkout or a saved address.\n\n## Mobile checks\n- Keep the total visible.\n- Show the payment button above the keyboard.",
  ],
  [
    "src/checkout/Address.tsx",
    "export function Address({ street, unit }) {\n  return <Text>{street} {unit}</Text>;\n}",
  ],
  [
    "src/checkout/Payment.tsx",
    'export function Payment() {\n  return <Button title="Pay now" />;\n}',
  ],
  [
    "src/search.ts",
    "export function search(items, query) {\n  return items.filter(item => item.includes(query));\n}",
  ],
]);

export function sampleText(path: string): SampleText {
  return (
    (labStress ? stressTexts.get(path) : undefined) ?? {
      content: plainFiles.get(path) ?? null,
      truncated: false,
      error: null,
    }
  );
}

const paths = [...plainFiles.keys(), ...(labStress ? stressTexts.keys() : [])];
const listings: ReadonlyMap<string, WorkspaceFileListDirectoryListing> =
  new Map(
    ["", ...foldersHolding(paths)].map((folder) => {
      const names = new Set(
        paths
          .filter((path) => path.startsWith(folder))
          .map((path) => {
            const rest = path.slice(folder.length);
            const slash = rest.indexOf("/");
            return slash === -1 ? rest : rest.slice(0, slash + 1);
          }),
      );
      return [
        folder,
        {
          truncated: false,
          entries: [...names].map((name) => ({
            path: folder + name,
            name: name.replace(/\/$/, ""),
            kind: name.endsWith("/")
              ? ("directory" as const)
              : ("file" as const),
            ignored: labStress && stressIgnored.has(folder + name),
          })),
        },
      ];
    }),
  );
const noListings: ReadonlyMap<string, WorkspaceFileListDirectoryListing> =
  new Map();

export function sampleTree(rootPath: string): {
  readonly listings: ReadonlyMap<string, WorkspaceFileListDirectoryListing>;
  readonly error: string | null;
} {
  return rootPath === sampleRoot.path
    ? { listings, error: null }
    : { listings: noListings, error: "This folder couldn’t be read." };
}

const plainPatch =
  "--- a/src/checkout/Address.tsx\n+++ b/src/checkout/Address.tsx\n@@ -1,3 +1,3 @@\n export function Address({ street, unit }) {\n-  return <Text>{street}</Text>;\n+  return <Text>{street} {unit}</Text>;\n }\n";

export function samplePatch(path: string, full: boolean): SamplePatch {
  return (
    (labStress ? stressPatch(path, full) : null) ?? {
      patch: plainPatch,
      truncatedAfter: null,
    }
  );
}

/** A picture or document of the sample. Null where there is none. */
export function sampleMedia(
  path: string,
  side: "old" | "new",
): SampleMedia | null {
  return labStress ? stressMedia(path, side) : null;
}

const plainStatus: GitSnapshot = {
  branch: "checkout",
  headSha: "0000000",
  repoMode: "normal",
  repoState: { kind: "clean" },
  submodules: [],
  files: [
    {
      path: "src/checkout/Address.tsx",
      previousPath: null,
      status: "modified",
      stage: "unstaged",
      isBinary: false,
      insertions: 1,
      deletions: 1,
      sizeBytes: 90,
      stagedOid: null,
      worktreeOid: null,
      gitlink: null,
    },
  ],
};
export const sampleStatus = labStress ? stressStatus : plainStatus;

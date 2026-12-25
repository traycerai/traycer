import type { UseQueryResult } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  SKILL_ENTRY_FILE,
  splitSkillFrontmatter,
} from "@/components/settings/panels/provider-skill-markdown";
import {
  NO_PREVIEW,
  READ_SKILL_FAILED,
} from "@/components/settings/skill-store/skill-dialog-words";
import {
  skillFolderListing,
  type SkillFolderListing,
} from "@/components/settings/skill-store/skill-files";
import {
  useSkillFileTextQuery,
  useTraycerSkillFileTextQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type { SkillVersionFile } from "@/lib/skill-store/skill-store-answers";
import { useAppearance } from "../../appearance";
import { Markdown } from "../../chat/Markdown";
import {
  CodeView,
  displayText,
  MONO,
  useHighlight,
} from "../../resources/files/CodeView";
import {
  Group,
  Heading,
  Note,
  Page,
  Row,
  useGrouped,
} from "../../settings/controls";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { ReadFailed, Spinner } from "./status";

/** Where a file's text is read from. Traycer's skills have no versions. */
export type FileSource =
  | {
      readonly kind: "store";
      readonly skillId: string;
      readonly version: string;
    }
  | { readonly kind: "traycer" };

/** The files of a skill: `SKILL.md` as it reads, the others a tap away. */
export function SkillFiles({
  source,
  files,
}: {
  source: FileSource;
  files: readonly SkillVersionFile[];
}) {
  const pages = useSkillPages();
  const entry = files.find((file) => file.path === SKILL_ENTRY_FILE);
  const others = useMemo(
    () =>
      paths(
        skillFolderListing(
          files.filter((file) => file.path !== SKILL_ENTRY_FILE),
        ),
      ),
    [files],
  );
  return (
    <>
      {others.length > 0 && (
        <Group title="Files">
          {others.map((file) => (
            <Row
              key={file.path}
              label={file.path}
              symbol="doc.text"
              onPress={() =>
                pages.push(
                  file.path.slice(file.path.lastIndexOf("/") + 1),
                  <SkillFile source={source} file={file} />,
                )
              }
            />
          ))}
        </Group>
      )}
      {entry !== undefined && (
        <View>
          <Heading>{SKILL_ENTRY_FILE}</Heading>
          <FileText source={source} file={entry}>
            {(text) => <EntryText text={text} />}
          </FileText>
        </View>
      )}
    </>
  );
}

/** Every file in the order a file system lists them: a folder's own first. */
function paths<T>(listing: SkillFolderListing<T>): readonly T[] {
  return [
    ...listing.files.map(({ file }) => file),
    ...listing.folders.flatMap((folder) => paths(folder.listing)),
  ];
}

/** One file on a page of its own. */
export function SkillFile({
  source,
  file,
}: {
  source: FileSource;
  file: SkillVersionFile;
}) {
  const markdown = file.path.toLowerCase().endsWith(".md");
  return (
    <FileText source={source} file={file}>
      {(text, reread) =>
        !markdown ? (
          <PlainFile path={file.path} text={text} reread={reread} />
        ) : (
          <Page>
            {file.path === SKILL_ENTRY_FILE ? (
              <EntryText text={text} />
            ) : (
              <Paper>
                <Markdown text={text} size="document" selectable />
              </Paper>
            )}
          </Page>
        )
      }
    </FileText>
  );
}

function FileText({
  source,
  file,
  children,
}: {
  source: FileSource;
  file: SkillVersionFile;
  children: (text: string, reread: () => void) => ReactNode;
}) {
  return source.kind === "traycer" ? (
    <TraycerText file={file}>{children}</TraycerText>
  ) : (
    <StoreText {...source} file={file}>
      {children}
    </StoreText>
  );
}

type WithText = {
  file: SkillVersionFile;
  children: (text: string, reread: () => void) => ReactNode;
};

function StoreText({
  skillId,
  version,
  file,
  children,
}: WithText & { skillId: string; version: string }) {
  const { environmentId } = useSkillEnvironment();
  const text = useSkillFileTextQuery(environmentId, skillId, {
    version,
    sha256: file.sha256,
  });
  return <ReadText text={text}>{children}</ReadText>;
}

function TraycerText({ file, children }: WithText) {
  const { environmentId } = useSkillEnvironment();
  const text = useTraycerSkillFileTextQuery(environmentId, file.sha256);
  return <ReadText text={text}>{children}</ReadText>;
}

function ReadText({
  text,
  children,
}: Pick<WithText, "children"> & { text: UseQueryResult<string | null> }) {
  const reread = () => void text.refetch();
  if (text.isError)
    return <ReadFailed message={READ_SKILL_FAILED} retry={reread} />;
  if (text.data === undefined) return <Spinner label="Loading the file" />;
  if (text.data === null) return <Note>{NO_PREVIEW}</Note>;
  return children(text.data, reread);
}

function EntryText({ text }: { text: string }) {
  const { colors } = useAppearance();
  const { frontmatter, body } = useMemo(
    () => splitSkillFrontmatter(text),
    [text],
  );
  return (
    <Paper>
      {frontmatter !== null && (
        <View style={[styles.matter, { backgroundColor: colors.fill }]}>
          <Text selectable style={[styles.mono, { color: colors.muted }]}>
            {frontmatter.trim()}
          </Text>
        </View>
      )}
      <Markdown text={body} size="document" selectable />
    </Paper>
  );
}

function Paper({ children }: { children: ReactNode }) {
  const { card } = useGrouped();
  return (
    <View style={[styles.paper, { backgroundColor: card }]}>{children}</View>
  );
}

const noMatches = new Map();

function PlainFile({
  path,
  text,
  reread,
}: {
  path: string;
  text: string;
  reread: () => void;
}) {
  const lines = useMemo(() => text.split("\n").map(displayText), [text]);
  const highlighted = useHighlight(text, path);
  return (
    <CodeView
      lines={lines}
      highlighted={highlighted}
      wrap={false}
      matches={noMatches}
      current={null}
      focus={null}
      header={null}
      onRefresh={reread}
    />
  );
}

const styles = StyleSheet.create({
  paper: {
    borderRadius: 22,
    borderCurve: "continuous",
    padding: 16,
    gap: 14,
  },
  matter: { borderRadius: 12, borderCurve: "continuous", padding: 12 },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 18 },
});

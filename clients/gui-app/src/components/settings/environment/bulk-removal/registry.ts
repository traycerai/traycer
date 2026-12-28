import { useTeamsBulkRemoval } from "./use-teams-bulk-removal";
import { useJiraBulkRemoval } from "./use-jira-bulk-removal";
import { useGitlabBulkRemoval } from "./use-gitlab-bulk-removal";
import { useGithubBulkRemoval } from "./use-github-bulk-removal";
import { useLinearBulkRemoval } from "./use-linear-bulk-removal";
import { useDiscordBulkRemoval } from "./use-discord-bulk-removal";
import { useTelegramBulkRemoval } from "./use-telegram-bulk-removal";
import type { UseServiceBulkRemoval } from "./types";
import { useSlackBulkRemoval } from "./use-slack-bulk-removal";

export const removals: Readonly<
  Partial<Record<string, UseServiceBulkRemoval>>
> = {
  slack: useSlackBulkRemoval,
  teams: useTeamsBulkRemoval,
  jira: useJiraBulkRemoval,
  gitlab: useGitlabBulkRemoval,
  github: useGithubBulkRemoval,
  linear: useLinearBulkRemoval,
  discord: useDiscordBulkRemoval,
  telegram: useTelegramBulkRemoval,
};

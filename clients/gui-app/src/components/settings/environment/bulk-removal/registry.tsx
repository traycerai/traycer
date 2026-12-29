import { useTeamsBulkRemoval } from "./use-teams-bulk-removal";
import { useJiraBulkRemoval } from "./use-jira-bulk-removal";
import { useGitlabBulkRemoval } from "./use-gitlab-bulk-removal";
import { useGithubBulkRemoval } from "./use-github-bulk-removal";
import { useLinearBulkRemoval } from "./use-linear-bulk-removal";
import { useDiscordBulkRemoval } from "./use-discord-bulk-removal";
import { useTelegramBulkRemoval } from "./use-telegram-bulk-removal";
import type { ComponentType } from "react";
import {
  BotRemovalQuestion,
  type QuestionProps,
} from "../bot-removal-question";
import { useSlackBulkRemoval } from "./use-slack-bulk-removal";

export const removals: Readonly<
  Partial<Record<string, ComponentType<QuestionProps>>>
> = {
  slack: function SlackQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useSlackBulkRemoval(props)} />
    );
  },
  teams: function TeamsQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useTeamsBulkRemoval(props)} />
    );
  },
  jira: function JiraQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useJiraBulkRemoval(props)} />
    );
  },
  gitlab: function GitlabQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useGitlabBulkRemoval(props)} />
    );
  },
  github: function GithubQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useGithubBulkRemoval(props)} />
    );
  },
  linear: function LinearQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useLinearBulkRemoval(props)} />
    );
  },
  discord: function DiscordQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useDiscordBulkRemoval(props)} />
    );
  },
  telegram: function TelegramQuestion(props: QuestionProps) {
    return (
      <BotRemovalQuestion {...props} removal={useTelegramBulkRemoval(props)} />
    );
  },
};

import {
  chatListWaitingRequestsV10,
  chatSettleWaitingRequestV10,
} from "./chat-waiting-requests";
import {
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR,
  CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR,
  CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR,
  CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR,
  CHAT_SUBSCRIBE_OPENING_ELSEWHERE_MINOR,
  CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR,
  CHAT_SUBSCRIBE_HELD_TURN_MINOR,
  CHAT_SUBSCRIBE_SEND_CHECK_MINOR,
  CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR,
  CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR,
  CHAT_SUBSCRIBE_RECORDS_MINOR,
} from "./agent/gui/chat-subscribe-connector-minors";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "./agent/gui/chat-subscribe-held-records";
import { CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR } from "./agent/gui/chat-subscribe-access-publication";
import { epicOpenAssistantV10 } from "./epic/open-assistant";
import { epicSetTaskKindV10 } from "./epic/task-kind";
import { epicCreateIntentSubscribeV10 } from "./epic/create-intent-subscribe";
import { hostAccountSettingsRefreshV10 } from "@traycer/protocol/host/account-settings/contracts";
import {
  hostPreviousAccountReadV10,
  hostPreviousAccountRemoveV10,
} from "@traycer/protocol/host/previous-account";
import {
  epicCreateV14,
  epicCreateUpgradeV13ToV14,
  epicCreateV15,
  epicCreateV16,
  epicCreateV17,
  epicCreateUpgradeV15ToV16,
  epicCreateUpgradeV16ToV17,
  epicCreateUpgradeV14ToV15,
  epicCreateChatV14,
  epicCreateChatUpgradeV13ToV14,
  epicCreateChatV15,
  epicCreateChatUpgradeV14ToV15,
  epicCreateChatV16,
  epicCreateChatV17,
  epicCreateChatV18,
  epicCreateChatV19,
  epicCreateChatUpgradeV16ToV17,
  epicCreateChatUpgradeV17ToV18,
  epicCreateChatUpgradeV18ToV19,
  epicCreateChatUpgradeV15ToV16,
  epicUpdateChatRunSettingsV13,
  epicGetChatRunSettingsV42,
  epicGetChatRunSettingsBatchV22,
} from "./epic/contracts";
import {
  chatSubscribeV141,
  chatSubscribeV142,
  chatSubscribeV143,
  chatSubscribeV144,
  chatSubscribeV145,
  chatSubscribeV146,
  chatSubscribeV147,
  chatSubscribeV148,
  chatSubscribeV149,
  chatSubscribeV150,
  chatSubscribeV151,
  chatSubscribeV152,
  chatSubscribeV153,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeV158,
  chatSubscribeV159,
  chatSubscribeV160,
  chatSubscribeV161,
  chatSubscribeV162,
  chatSubscribeV163,
  chatSubscribeV164,
  chatSubscribeV165,
  chatSubscribeV166,
  chatSubscribeV167,
  chatSubscribeV168,
  chatSubscribeV169,
  chatSubscribeV170,
  chatSubscribeV171,
  chatSubscribeV172,
  chatSubscribeV173,
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
  chatSubscribeV182,
  chatSubscribeV183,
} from "./agent/gui/subscribe";
import type { RequiredHostMethodVersion } from "../host-transport/remote/rpc-types";
import { chatPrestartRuntimeV10 } from "./agent/gui/prestart-runtime";
import {
  CHAT_SUBSCRIBE_CODEX_GOAL_MINOR,
  chatCodexGoalV10,
} from "./agent/gui/codex-goal";
import { chatDraftPrestartSubscribeV10 } from "./agent/gui/draft-prestart";
import { courierLastSendsV10 } from "./courier/last-sends";
import { ENVIRONMENT_RPC_METHODS } from "./environment-contracts";
import type {
  NativeListResult,
  NativeListResultV1016,
} from "./provider-native-schemas";
import {
  environmentChatsSubscribeV10,
  environmentChatsSubscribeV11,
  environmentChatsSubscribeV12,
  environmentCommunicationGraphSubscribeV10,
  environmentPlainTerminalsSubscribeV10,
} from "@traycer/protocol/host/environment/arm-streams";
import {
  organizationReadV10,
  organizationReadV11,
  organizationReadUpgradeV10ToV11,
  organizationReadV12,
  organizationReadUpgradeV11ToV12,
  organizationReadV13,
  organizationReadUpgradeV12ToV13,
  organizationRefreshV10,
  organizationRefreshV11,
  organizationRefreshUpgradeV10ToV11,
  organizationRefreshV12,
  organizationRefreshUpgradeV11ToV12,
  organizationRefreshV13,
  organizationRefreshUpgradeV12ToV13,
  organizationCommandV10,
  organizationCommandV11,
  organizationCommandUpgradeV10ToV11,
  organizationCommandV12,
  organizationCommandUpgradeV11ToV12,
  organizationHistoryV10,
  organizationHistoryV11,
  organizationHistoryV12,
  organizationHistoryV13,
  organizationHistoryV14,
  organizationHistoryUpgradeV10ToV11,
  organizationHistoryUpgradeV11ToV12,
  organizationHistoryUpgradeV12ToV13,
  organizationHistoryUpgradeV13ToV14,
  organizationSubscribeV10,
  organizationSubscribeV11,
  organizationSubscribeV12,
  organizationSubscribeV13,
} from "./organization/contracts";
import {
  defineDowngradePath,
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  defineUpgradePath,
  type DowngradeResult,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  defineVersionedStreamRpcRegistry,
  type UncheckedStreamMethodVersionRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  agentCreateV10,
  agentCreateV20,
  agentCreateV30,
  agentCreateV31,
  agentCreateV32,
  agentCreateV33,
  agentCreateUpgradeV32ToV33,
  agentCreateUpgradeV31ToV32,
  agentCreateDowngradeV20ToV10,
  agentCreateDowngradeV33ToV10,
  agentCreateDowngradeV33ToV20,
  agentCreateUpgradeV10ToV20,
  agentCreateUpgradeV20ToV30,
  agentCreateUpgradeV30ToV31,
  agentGetTranscriptV10,
  agentListHarnessModelsDowngradeV2ToV1,
  agentListHarnessModelsV10,
  agentListHarnessModelsV20,
  agentListHarnessModelsV21,
  agentListHarnessModelsV22,
  agentListHarnessModelsV23,
  agentListHarnessModelsUpgradeV22ToV23,
  agentListHarnessModelsUpgradeV21ToV22,
  agentListHarnessModelsUpgradeV20ToV21,
  agentListHarnessModelsUpgradeV1ToV2,
  agentListDowngradeV2ToV1,
  agentListDowngradeV3ToV1,
  agentListDowngradeV3ToV2,
  agentListDowngradeV4ToV1,
  agentListDowngradeV4ToV2,
  agentListDowngradeV4ToV3,
  agentListDowngradeV5ToV1,
  agentListDowngradeV5ToV2,
  agentListDowngradeV5ToV3,
  agentListDowngradeV5ToV4,
  agentListDowngradeV6ToV1,
  agentListDowngradeV6ToV2,
  agentListDowngradeV6ToV3,
  agentListDowngradeV6ToV4,
  agentListDowngradeV6ToV5,
  agentListDowngradeV7ToV1,
  agentListDowngradeV7ToV2,
  agentListDowngradeV7ToV3,
  agentListDowngradeV7ToV4,
  agentListDowngradeV7ToV5,
  agentListDowngradeV7ToV6,
  agentListDowngradeV8ToV1,
  agentListDowngradeV8ToV2,
  agentListDowngradeV8ToV3,
  agentListDowngradeV8ToV4,
  agentListDowngradeV8ToV5,
  agentListDowngradeV8ToV6,
  agentListDowngradeV8ToV7,
  agentListDowngradeV9ToV1,
  agentListDowngradeV9ToV2,
  agentListDowngradeV9ToV3,
  agentListDowngradeV9ToV4,
  agentListDowngradeV9ToV5,
  agentListDowngradeV9ToV6,
  agentListDowngradeV9ToV7,
  agentListDowngradeV9ToV8,
  agentListDowngradeV10ToV1,
  agentListDowngradeV10ToV2,
  agentListDowngradeV10ToV3,
  agentListDowngradeV10ToV4,
  agentListDowngradeV10ToV5,
  agentListDowngradeV10ToV6,
  agentListDowngradeV10ToV7,
  agentListDowngradeV10ToV8,
  agentListDowngradeV10ToV9,
  agentListUpgradeV1ToV2,
  agentListUpgradeV2ToV3,
  agentListUpgradeV3ToV4,
  agentListUpgradeV4ToV5,
  agentListUpgradeV5ToV6,
  agentListUpgradeV6ToV7,
  agentListUpgradeV7ToV8,
  agentListUpgradeV8ToV9,
  agentListUpgradeV90ToV91,
  agentListUpgradeV91ToV92,
  agentListUpgradeV92ToV100,
  agentListUpgradeV100ToV101,
  agentListV10,
  agentListV20,
  agentListV30,
  agentListV40,
  agentListV50,
  agentListV60,
  agentListV70,
  agentListV80,
  agentListV90,
  agentListV91,
  agentListV92,
  agentListV100,
  agentListV101,
  agentListV102,
  agentListV103,
  agentListV104,
  agentListUpgradeV102ToV103,
  agentListUpgradeV103ToV104,
  agentListUpgradeV101ToV102,
  agentSelectionGuideV10,
  agentSelectionGuideGlobalGetV10,
  agentSelectionGuideGlobalOnboardingDraftGetV10,
  agentSelectionGuideGlobalResetV10,
  agentSelectionGuideGlobalSetV10,
  agentSendMessageUpgradeV10ToV11,
  agentSendMessageV10,
  agentSendMessageV11,
  agentSendMessageUpgradeV11ToV12,
  agentSendMessageV13,
  agentSendMessageUpgradeV12ToV13,
  agentSendMessageV12,
  agentStopV10,
  agentForkV10,
  agentForkV11,
  agentForkUpgradeV10ToV11,
} from "@traycer/protocol/host/agent/contracts";
import {
  agentArchiveUpgradeV10ToV11,
  agentArchiveV10,
  agentArchiveV11,
} from "@traycer/protocol/host/agent/archive";
import {
  agentResolveMessagePeerUpgradeV10ToV11,
  agentResolveMessagePeerV10,
  agentResolveMessagePeerV11,
} from "@traycer/protocol/host/agent/message-peer";
import { agentResolveReferenceV10 } from "@traycer/protocol/host/agent/reference";
import {
  agentConfigureDowngradeV20ToV10,
  agentConfigureDowngradeV30ToV10,
  agentConfigureDowngradeV30ToV20,
  agentConfigureDowngradeV40ToV10,
  agentConfigureDowngradeV40ToV20,
  agentConfigureDowngradeV40ToV30,
  agentConfigureDowngradeV50ToV10,
  agentConfigureDowngradeV50ToV20,
  agentConfigureDowngradeV50ToV30,
  agentConfigureDowngradeV50ToV40,
  agentConfigureDowngradeV60ToV10,
  agentConfigureDowngradeV60ToV20,
  agentConfigureDowngradeV60ToV30,
  agentConfigureDowngradeV60ToV40,
  agentConfigureDowngradeV60ToV50,
  agentConfigureV10,
  agentConfigureV20,
  agentConfigureV30,
  agentConfigureV40,
  agentConfigureV50,
  agentConfigureV60,
  agentConfigureV70,
  agentConfigureV71,
  agentConfigureV72,
  agentConfigureUpgradeV71ToV72,
  agentConfigureUpgradeV60ToV70,
  agentConfigureUpgradeV70ToV71,
  agentConfigureDowngradeV72ToV60,
  agentConfigureDowngradeV72ToV50,
  agentConfigureDowngradeV72ToV40,
  agentConfigureDowngradeV72ToV30,
  agentConfigureDowngradeV72ToV20,
  agentConfigureDowngradeV72ToV10,
  agentConfigureUpgradeV10ToV20,
  agentConfigureUpgradeV20ToV30,
  agentConfigureUpgradeV30ToV40,
  agentConfigureUpgradeV40ToV50,
  agentConfigureUpgradeV50ToV60,
  agentGetProviderProfileRateLimitsDowngradeV20ToV10,
  agentGetProviderProfileRateLimitsDowngradeV30ToV10,
  agentGetProviderProfileRateLimitsDowngradeV30ToV20,
  agentGetProviderProfileRateLimitsDowngradeV40ToV10,
  agentGetProviderProfileRateLimitsDowngradeV40ToV20,
  agentGetProviderProfileRateLimitsDowngradeV40ToV30,
  agentGetProviderProfileRateLimitsDowngradeV50ToV10,
  agentGetProviderProfileRateLimitsDowngradeV50ToV20,
  agentGetProviderProfileRateLimitsDowngradeV50ToV30,
  agentGetProviderProfileRateLimitsDowngradeV50ToV40,
  agentGetProviderProfileRateLimitsDowngradeV60ToV10,
  agentGetProviderProfileRateLimitsDowngradeV60ToV20,
  agentGetProviderProfileRateLimitsDowngradeV60ToV30,
  agentGetProviderProfileRateLimitsDowngradeV60ToV40,
  agentGetProviderProfileRateLimitsDowngradeV60ToV50,
  agentGetProviderProfileRateLimitsV10,
  agentGetProviderProfileRateLimitsV20,
  agentGetProviderProfileRateLimitsV30,
  agentGetProviderProfileRateLimitsV40,
  agentGetProviderProfileRateLimitsV50,
  agentGetProviderProfileRateLimitsV60,
  agentGetProviderProfileRateLimitsV70,
  agentGetProviderProfileRateLimitsUpgradeV60ToV70,
  agentGetProviderProfileRateLimitsDowngradeV70ToV60,
  agentGetProviderProfileRateLimitsDowngradeV70ToV50,
  agentGetProviderProfileRateLimitsDowngradeV70ToV40,
  agentGetProviderProfileRateLimitsDowngradeV70ToV30,
  agentGetProviderProfileRateLimitsDowngradeV70ToV20,
  agentGetProviderProfileRateLimitsDowngradeV70ToV10,
  agentGetProviderProfileRateLimitsV80,
  agentGetProviderProfileRateLimitsUpgradeV70ToV80,
  agentGetProviderProfileRateLimitsDowngradeV80ToV70,
  agentGetProviderProfileRateLimitsDowngradeV80ToV60,
  agentGetProviderProfileRateLimitsDowngradeV80ToV50,
  agentGetProviderProfileRateLimitsDowngradeV80ToV40,
  agentGetProviderProfileRateLimitsDowngradeV80ToV30,
  agentGetProviderProfileRateLimitsDowngradeV80ToV20,
  agentGetProviderProfileRateLimitsDowngradeV80ToV10,
  agentGetProviderProfileRateLimitsUpgradeV10ToV20,
  agentGetProviderProfileRateLimitsUpgradeV20ToV30,
  agentGetProviderProfileRateLimitsUpgradeV30ToV40,
  agentGetProviderProfileRateLimitsUpgradeV40ToV50,
  agentGetProviderProfileRateLimitsUpgradeV50ToV60,
  agentListProviderProfilesDowngradeV20ToV10,
  agentListProviderProfilesDowngradeV30ToV10,
  agentListProviderProfilesDowngradeV30ToV20,
  agentListProviderProfilesDowngradeV40ToV10,
  agentListProviderProfilesDowngradeV40ToV20,
  agentListProviderProfilesDowngradeV40ToV30,
  agentListProviderProfilesDowngradeV50ToV10,
  agentListProviderProfilesDowngradeV50ToV20,
  agentListProviderProfilesDowngradeV50ToV30,
  agentListProviderProfilesDowngradeV50ToV40,
  agentListProviderProfilesDowngradeV60ToV10,
  agentListProviderProfilesDowngradeV60ToV20,
  agentListProviderProfilesDowngradeV60ToV30,
  agentListProviderProfilesDowngradeV60ToV40,
  agentListProviderProfilesDowngradeV60ToV50,
  agentListProviderProfilesV10,
  agentListProviderProfilesV20,
  agentListProviderProfilesV30,
  agentListProviderProfilesV40,
  agentListProviderProfilesV50,
  agentListProviderProfilesV60,
  agentListProviderProfilesV70,
  agentListProviderProfilesV71,
  agentListProviderProfilesUpgradeV70ToV71,
  agentListProviderProfilesUpgradeV60ToV70,
  agentListProviderProfilesDowngradeV71ToV60,
  agentListProviderProfilesDowngradeV71ToV50,
  agentListProviderProfilesDowngradeV71ToV40,
  agentListProviderProfilesDowngradeV71ToV30,
  agentListProviderProfilesDowngradeV71ToV20,
  agentListProviderProfilesDowngradeV71ToV10,
  agentListProviderProfilesUpgradeV10ToV20,
  agentListProviderProfilesUpgradeV20ToV30,
  agentListProviderProfilesUpgradeV30ToV40,
  agentListProviderProfilesUpgradeV40ToV50,
  agentListProviderProfilesUpgradeV50ToV60,
} from "@traycer/protocol/host/agent/profiles";
import {
  agentInboxReadDowngradeV20ToV10,
  agentInboxReadV10,
  agentInboxReadUpgradeV10ToV20,
  agentInboxReadV20,
} from "@traycer/protocol/host/agent/inbox";
import {
  agentActivitySubscribeV10,
  agentActivitySubscribeV11,
  agentActivitySubscribeV12,
  agentActivitySubscribeV13,
  agentActivitySubscribeV14,
  agentActivitySubscribeV15,
} from "@traycer/protocol/host/agent/activity";
import {
  agentGuiGetPlanV10,
  agentGuiListAgentSkillsV10,
  agentGuiListCommandsV10,
  agentGuiListCommandsV11,
  agentGuiListCommandsV12,
  agentGuiListCommandsUpgradeV10ToV11,
  agentGuiListCommandsUpgradeV11ToV12,
  agentGuiListHarnessesDowngradeV2ToV1,
  agentGuiListHarnessesDowngradeV3ToV1,
  agentGuiListHarnessesDowngradeV3ToV2,
  agentGuiListHarnessesDowngradeV4ToV1,
  agentGuiListHarnessesDowngradeV4ToV2,
  agentGuiListHarnessesDowngradeV4ToV3,
  agentGuiListHarnessesDowngradeV5ToV1,
  agentGuiListHarnessesDowngradeV5ToV2,
  agentGuiListHarnessesDowngradeV5ToV3,
  agentGuiListHarnessesDowngradeV5ToV4,
  agentGuiListHarnessesDowngradeV6ToV1,
  agentGuiListHarnessesDowngradeV6ToV2,
  agentGuiListHarnessesDowngradeV6ToV3,
  agentGuiListHarnessesDowngradeV6ToV4,
  agentGuiListHarnessesDowngradeV6ToV5,
  agentGuiListHarnessesDowngradeV7ToV1,
  agentGuiListHarnessesDowngradeV7ToV2,
  agentGuiListHarnessesDowngradeV7ToV3,
  agentGuiListHarnessesDowngradeV7ToV4,
  agentGuiListHarnessesDowngradeV7ToV5,
  agentGuiListHarnessesDowngradeV7ToV6,
  agentGuiListHarnessesDowngradeV8ToV1,
  agentGuiListHarnessesDowngradeV8ToV2,
  agentGuiListHarnessesDowngradeV8ToV3,
  agentGuiListHarnessesDowngradeV8ToV4,
  agentGuiListHarnessesDowngradeV8ToV5,
  agentGuiListHarnessesDowngradeV8ToV6,
  agentGuiListHarnessesDowngradeV8ToV7,
  agentGuiListHarnessesDowngradeV9ToV1,
  agentGuiListHarnessesDowngradeV9ToV2,
  agentGuiListHarnessesDowngradeV9ToV3,
  agentGuiListHarnessesDowngradeV9ToV4,
  agentGuiListHarnessesDowngradeV9ToV5,
  agentGuiListHarnessesDowngradeV9ToV6,
  agentGuiListHarnessesDowngradeV9ToV7,
  agentGuiListHarnessesDowngradeV9ToV8,
  agentGuiListHarnessesDowngradeV10ToV1,
  agentGuiListHarnessesDowngradeV10ToV2,
  agentGuiListHarnessesDowngradeV10ToV3,
  agentGuiListHarnessesDowngradeV10ToV4,
  agentGuiListHarnessesDowngradeV10ToV5,
  agentGuiListHarnessesDowngradeV10ToV6,
  agentGuiListHarnessesDowngradeV10ToV7,
  agentGuiListHarnessesDowngradeV10ToV8,
  agentGuiListHarnessesDowngradeV10ToV9,
  agentGuiListHarnessesUpgradeV1ToV2,
  agentGuiListHarnessesUpgradeV20ToV21,
  agentGuiListHarnessesUpgradeV2ToV3,
  agentGuiListHarnessesUpgradeV3ToV4,
  agentGuiListHarnessesUpgradeV4ToV5,
  agentGuiListHarnessesUpgradeV5ToV6,
  agentGuiListHarnessesUpgradeV6ToV7,
  agentGuiListHarnessesUpgradeV70ToV71,
  agentGuiListHarnessesUpgradeV71ToV80,
  agentGuiListHarnessesUpgradeV80ToV90,
  agentGuiListHarnessesUpgradeV90ToV91,
  agentGuiListHarnessesUpgradeV91ToV92,
  agentGuiListHarnessesUpgradeV92ToV100,
  agentGuiListHarnessesUpgradeV100ToV101,
  agentGuiListHarnessesUpgradeV101ToV102,
  agentGuiListHarnessesV10,
  agentGuiListHarnessesV20,
  agentGuiListHarnessesV21,
  agentGuiListHarnessesV30,
  agentGuiListHarnessesV40,
  agentGuiListHarnessesV50,
  agentGuiListHarnessesV60,
  agentGuiListHarnessesV70,
  agentGuiListHarnessesV71,
  agentGuiListHarnessesV80,
  agentGuiListHarnessesV90,
  agentGuiListHarnessesV91,
  agentGuiListHarnessesV92,
  agentGuiListHarnessesV100,
  agentGuiListHarnessesV101,
  agentGuiListHarnessesV102,
  agentGuiListModelsV10,
  agentGuiListModelsV11,
  agentGuiListModelsV12,
  agentGuiListModelsUpgradeV10ToV11,
  agentGuiListModelsUpgradeV11ToV12,
  agentGuiListProviderModelsV10,
  chatSubscribeV10,
  chatSubscribeV11,
  chatSubscribeV12,
  chatSubscribeV13,
  chatSubscribeV14,
  chatSubscribeV15,
  chatSubscribeV16,
  chatSubscribeV17,
  chatSubscribeV18,
  chatSubscribeV19,
  chatSubscribeV110,
  chatSubscribeV111,
  chatSubscribeV112,
  chatSubscribeV113,
  chatSubscribeV114,
  chatSubscribeV115,
  chatSubscribeV116,
  chatSubscribeV117,
  chatSubscribeV118,
  chatSubscribeV119,
  chatSubscribeV120,
  chatSubscribeV121,
  chatSubscribeV122,
  chatSubscribeV123,
  chatSubscribeV124,
  chatSubscribeV125,
  chatSubscribeV126,
  chatSubscribeV127,
  chatSubscribeV128,
  chatSubscribeV129,
  chatSubscribeV130,
  chatSubscribeV131,
  chatSubscribeV132,
  chatSubscribeV133,
  chatSubscribeV134,
  chatSubscribeV135,
  chatSubscribeV136,
  chatSubscribeV137,
  chatSubscribeV138,
  chatSubscribeV139,
  chatSubscribeV140,
} from "@traycer/protocol/host/agent/gui/contracts";
import {
  commentsListThreadsV10,
  commentsListThreadsV11,
  commentsListThreadsV12,
  commentsListThreadsV13,
  commentsListThreadsV14,
  commentsListThreadsV15,
  commentsListThreadsV16,
  commentsListThreadsUpgradeV11ToV12,
  commentsListThreadsUpgradeV12ToV13,
  commentsListThreadsUpgradeV13ToV14,
  commentsListThreadsUpgradeV14ToV15,
  commentsListThreadsUpgradeV15ToV16,
  commentsListThreadsUpgradeV10ToV11,
  commentsSetThreadStatusV10,
} from "@traycer/protocol/host/comments/contracts";
import {
  hostStatusV10,
  hostStatusV11,
  hostStatusV12,
  hostStatusV13,
  hostStatusV14,
  hostStatusUpgradeV10ToV11,
  hostStatusUpgradeV11ToV12,
  hostStatusUpgradeV12ToV13,
  hostStatusUpgradeV13ToV14,
  hostStatusUpgradeV14ToV15,
  hostStatusUpgradeV15ToV16,
  hostStatusUpgradeV16ToV17,
  hostStatusUpgradeV17ToV18,
  hostStatusUpgradeV18ToV19,
  hostStatusUpgradeV19ToV110,
  hostStatusUpgradeV110ToV111,
  hostStatusUpgradeV111ToV112,
  hostStatusV15,
  hostStatusV16,
  hostStatusV17,
  hostStatusV18,
  hostStatusV19,
  hostStatusV110,
  hostStatusV111,
  hostStatusV112,
} from "@traycer/protocol/host/status/contracts";
import {
  hostRestartUpgradeV10ToV11,
  hostRestartUpgradeV11ToV12,
  hostRestartUpgradeV12ToV13,
  hostRestartV10,
  hostRestartV11,
  hostRestartV12,
  hostRestartV13,
} from "@traycer/protocol/host/restart/contracts";
import {
  providersFallbackPolicyGetUpgradeV10ToV11,
  providersFallbackPolicyGetV10,
  providersFallbackPolicyGetV11,
  providersFallbackPolicyGetV20,
  providersFallbackPolicyGetUpgradeV11ToV20,
  providersFallbackPolicyGetV21,
  providersFallbackPolicyGetUpgradeV20ToV21,
  providersFallbackPolicyGetDowngradeV21ToV11,
  providersFallbackPolicyPreviewTierGroupsUpgradeV10ToV11,
  providersFallbackPolicyPreviewTierGroupsV10,
  providersFallbackPolicyPreviewTierGroupsV11,
  providersFallbackPolicyPreviewTierGroupsV20,
  providersFallbackPolicyPreviewTierGroupsUpgradeV11ToV20,
  providersFallbackPolicyPreviewTierGroupsDowngradeV20ToV11,
  providersFallbackPolicyResetV10,
  providersFallbackPolicyResetV20,
  providersFallbackPolicyResetUpgradeV10ToV20,
  providersFallbackPolicyResetDowngradeV20ToV10,
  providersFallbackPolicyRestoreTierGroupsV10,
  providersFallbackPolicyRestoreTierGroupsV20,
  providersFallbackPolicyRestoreTierGroupsUpgradeV10ToV20,
  providersFallbackPolicyRestoreTierGroupsDowngradeV20ToV10,
  providersFallbackPolicySetUpgradeV10ToV11,
  providersFallbackPolicySetV10,
  providersFallbackPolicySetV11,
  providersFallbackPolicySetV20,
  providersFallbackPolicySetUpgradeV11ToV20,
  providersFallbackPolicySetDowngradeV20ToV11,
} from "@traycer/protocol/host/fallback-policy";
import {
  chatFallbackCancelV10,
  chatFallbackChooseTargetV10,
  chatFallbackListTargetsV10,
  chatFallbackListTargetsV20,
  chatFallbackListTargetsUpgradeV10ToV20,
  chatFallbackListTargetsDowngradeV20ToV10,
  chatFallbackProceedV10,
  chatFallbackReturnToPreferredV10,
  chatFallbackRunManualRungUpgradeV10ToV11,
  chatFallbackRunManualRungV10,
  chatFallbackRunManualRungV11,
} from "@traycer/protocol/host/chat-fallback";
import {
  hostIdentityGetV10,
  hostIdentitySetV10,
} from "@traycer/protocol/host/identity/contracts";
import {
  hostDoctorV10,
  hostGetInstallationInfoUpgradeV10ToV11,
  hostGetInstallationInfoV10,
  hostGetInstallationInfoV11,
  hostServiceDeregisterV10,
  hostServiceRegisterV10,
  hostServiceStatusV10,
  hostUpdateActivateUpgradeV10ToV11,
  hostUpdateActivateV10,
  hostUpdateActivateV11,
  hostUpdateCheckUpgradeV10ToV11,
  hostUpdateCheckUpgradeV11ToV12,
  hostUpdateCheckV10,
  hostUpdateCheckV11,
  hostUpdateCheckV12,
  hostUpdateContinueUpgradeV10ToV11,
  hostUpdateContinueV10,
  hostUpdateContinueV11,
  hostUpdateInstallV10,
  hostUpdateInstallV11,
  hostUpdateInstallV12,
  hostUpdateInstallV13,
  hostUpdateInstallUpgradeV11ToV12,
  hostUpdateInstallUpgradeV12ToV13,
  hostUpdateInstallUpgradeV10ToV11,
} from "@traycer/protocol/host/maintenance/contracts";
import {
  lifecycleClaimShutdownUpgradeV10ToV11,
  lifecycleClaimShutdownUpgradeV11ToV12,
  lifecycleClaimShutdownUpgradeV12ToV13,
  lifecycleClaimShutdownV10,
  lifecycleClaimShutdownV11,
  lifecycleClaimShutdownV12,
  lifecycleClaimShutdownV13,
  lifecycleCommitShutdownV10,
  lifecycleReleaseShutdownV10,
} from "@traycer/protocol/host/lifecycle/contracts";
import {
  configBrowserGetV10,
  configBrowserSetV10,
  configEnvDeleteV10,
  configEnvListV10,
  configEnvSetV10,
  configEnvSetV11,
  configEnvSetUpgradeV10ToV11,
  configLogLevelsGetV10,
  configLogLevelsSetV10,
  configShellAddV10,
  configShellAddV11,
  configShellAddUpgradeV10ToV11,
  configShellAddV12,
  configShellAddUpgradeV11ToV12,
  configShellGetV10,
  configShellGetV11,
  configShellGetUpgradeV10ToV11,
  configShellListDetectedUpgradeV10ToV11,
  configShellListDetectedV10,
  configShellListDetectedV11,
  configShellProbeV10,
  configShellRemoveV10,
  configShellRemoveV11,
  configShellRemoveUpgradeV10ToV11,
  configShellRemoveV12,
  configShellRemoveUpgradeV11ToV12,
  configShellResetV10,
  configShellResetV11,
  configShellResetUpgradeV10ToV11,
  configShellRevertArgsV10,
  configShellRevertArgsV11,
  configShellRevertArgsUpgradeV10ToV11,
  configShellRevertArgsV12,
  configShellRevertArgsUpgradeV11ToV12,
  configShellSetV10,
  configShellSetV11,
  configShellSetUpgradeV10ToV11,
  configShellSetV12,
  configShellSetUpgradeV11ToV12,
  configWorktreesGetUpgradeV10ToV11,
  configWorktreesGetV10,
  configWorktreesGetV11,
  configWorktreesSetUpgradeV10ToV11,
  configWorktreesSetV10,
  configWorktreesSetV11,
  configSessionNamesGetV10,
  configSessionNamesSetV10,
  configCatalogGetV10,
  configCatalogGetV11,
  configCatalogGetUpgradeV10ToV11,
  configCatalogSetV10,
  configCatalogSetV11,
  configCatalogSetUpgradeV10ToV11,
} from "@traycer/protocol/host/config/contracts";
import {
  diagnosticsLogsListV10,
  diagnosticsLogsTailV10,
} from "@traycer/protocol/host/diagnostics/contracts";
import {
  managedCommandConfigureAgentShellV10,
  managedCommandConfigureV10,
  managedCommandCreateUpgradeV10ToV11,
  managedCommandCreateV10,
  managedCommandCreateV11,
  managedCommandDeleteV10,
  managedCommandDeliverHeldV10,
  managedCommandListV10,
  managedCommandReadBackV10,
  managedCommandRestartUpgradeV10ToV11,
  managedCommandRestartV10,
  managedCommandRestartV11,
  managedCommandStopForAgentV10,
  managedCommandStopRemoteV10,
  managedCommandStartUpgradeV10ToV11,
  managedCommandStartV10,
  managedCommandStartV11,
  managedCommandStopUpgradeV10ToV11,
  managedCommandStopV10,
  managedCommandStopV11,
  managedCommandSubscribeOutputV10,
  managedCommandSubscribeOutputV11,
  managedCommandViewV10,
} from "@traycer/protocol/host/managed-command/contracts";
import {
  hostAgentCreateFromRemoteSenderV13,
  hostFileCopyCancelV10,
  hostFileCopyStartV10,
  hostFileCopyStatusV10,
  hostFileCopyStatusV11,
  hostFileCopyStatusUpgradeV10ToV11,
  hostFileTransferCloseV10,
  hostFileTransferDigestV10,
  hostFileTransferEnumerateV10,
  hostFileTransferEnumerateV11,
  hostFileTransferEnumerateUpgradeV10ToV11,
  hostFileTransferOpenV10,
  hostFileTransferReadChunkV10,
  hostFileTransferReadV10,
  hostOneOffShellRunV10,
  hostResolveRepoPathsV10,
  browserReplReleaseRealmV10,
  browserReplRequestApprovalV10,
  browserReplRunCellV10,
  browserReplStopCellV10,
} from "@traycer/protocol/host/host-agent-capabilities";
import {
  hostPortForwardAcquireLeaseUpgradeV10ToV11,
  hostPortForwardAcquireLeaseV10,
  hostPortForwardAcquireLeaseV11,
  hostPortForwardLeaseEndedV10,
  hostPortForwardReleaseLeaseV10,
  portForwardCutLeaseV10,
  portForwardListForHostUpgradeV10ToV11,
  portForwardListForHostV10,
  portForwardListForHostV11,
  portForwardStopV10,
} from "@traycer/protocol/host/port-forward";
import { hostRebindLocalStoreV10 } from "@traycer/protocol/host/local-store/contracts";
import { chatForkGetV10 } from "@traycer/protocol/host/chat-fork/contracts";
import {
  chatFindUpgradeV10ToV11,
  chatFindUpgradeV11ToV12,
  chatFindV10,
  chatFindV11,
  chatFindV12,
} from "@traycer/protocol/host/chat-find/contracts";
import {
  chatSearchUpgradeV10ToV11,
  chatSearchUpgradeV11ToV12,
  chatSearchUpgradeV12ToV13,
  chatSearchUpgradeV13ToV14,
  chatSearchUpgradeV14ToV15,
  chatSearchV10,
  chatSearchV11,
  chatSearchV12,
  chatSearchV13,
  chatSearchV14,
  chatSearchV15,
} from "@traycer/protocol/host/chat-search/contracts";
import {
  a2aReviewDecideV10,
  a2aReviewListV10,
  a2aReviewReadV10,
  a2aReviewScreeningStatusV10,
} from "@traycer/protocol/host/a2a-review/contracts";
import {
  chatContinueHereUpgradeV12ToV13,
  chatContinueHereV12,
  chatContinueHereV13,
  chatGiveV10,
  chatServingSubscribeV10,
} from "@traycer/protocol/host/chat-serving/contracts";
import {
  draftsDeleteCheckedUpgradeV10ToV11,
  draftsDeleteCheckedV10,
  draftsDeleteCheckedV11,
  draftsDeleteV10,
  draftsListV10,
  draftsListV20,
  draftsListV21,
  draftsListV22,
  draftsListUpgradeV10ToV20,
  draftsListUpgradeV20ToV21,
  draftsListUpgradeV21ToV22,
  draftsListDowngradeV22ToV10,
  draftsMutateWholeV10,
  draftsFindFilesV10,
  draftsReadFileV10,
  draftsPutBlobUpgradeV10ToV11,
  draftsPutBlobUpgradeV11ToV12,
  draftsPutBlobV10,
  draftsPutBlobV11,
  draftsPutBlobV12,
  draftsReadBlobUpgradeV10ToV11,
  draftsReadBlobV10,
  draftsReadBlobV11,
  draftsRetractV10,
  draftsSubscribeV10,
  draftsSubscribeV11,
  draftsUpsertV10,
  draftsUpsertV20,
  draftsUpsertUpgradeV10ToV20,
  draftsUpsertV21,
  draftsUpsertUpgradeV20ToV21,
  draftsUpsertDowngradeV21ToV10,
} from "@traycer/protocol/host/drafts/contracts";
import {
  draftsDeleteForHostV10,
  draftsListForHostV10,
  draftsSaveForHostV10,
  draftsSubscribeChangesV10,
} from "@traycer/protocol/host/drafts/for-host";
import {
  chatUnreadRepliesV10,
  chatLocateRowUpgradeV10ToV11,
  chatLocateRowV10,
  chatLocateRowV11,
  chatReadAccumulatedFileChangeV10,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  hostSandboxResourcesV10,
  hostSandboxUsageSummaryDowngradeV21ToV10,
  hostSandboxUsageSummaryUpgradeV10ToV20,
  hostSandboxUsageSummaryUpgradeV20ToV21,
  hostSandboxUsageSummaryV10,
  hostSandboxUsageSummaryV20,
  hostSandboxUsageSummaryV21,
  hostUsageSummaryDowngradeV20ToV10,
  hostUsageSummaryDowngradeV30ToV10,
  hostUsageSummaryDowngradeV30ToV20,
  hostUsageSummaryUpgradeV10ToV20,
  hostUsageSummaryUpgradeV20ToV30,
  hostUsageSummaryUpgradeV30ToV40,
  hostUsageSummaryUpgradeV40ToV41,
  hostUsageSummaryDowngradeV41ToV10,
  hostUsageSummaryDowngradeV41ToV20,
  hostUsageSummaryDowngradeV41ToV30,
  hostUsageSummaryV40,
  hostUsageSummaryV41,
  hostUsageSummaryV10,
  hostUsageSummaryV20,
  hostUsageSummaryV30,
} from "@traycer/protocol/host/usage-analytics/contracts";
import {
  hostFactoryDashboardCopyLayoutV10,
  hostFactoryDashboardEditV10,
  hostFactoryDashboardEditV11,
  hostFactoryDashboardEditUpgradeV10ToV11,
  hostFactoryDashboardGetDowngradeV21ToV10,
  hostFactoryDashboardGetUpgradeV10ToV20,
  hostFactoryDashboardGetV10,
  hostFactoryDashboardGetV20,
  hostFactoryDashboardGetV21,
  hostFactoryDashboardGetUpgradeV20ToV21,
  hostFactoryDashboardLayoutDefaultV10,
  hostFactoryDashboardRequestV10,
  hostFactoryDashboardRequestV11,
  hostFactoryDashboardRequestUpgradeV10ToV11,
  hostFactoryDashboardResetDowngradeV21ToV10,
  hostFactoryDashboardResetUpgradeV10ToV20,
  hostFactoryDashboardResetV10,
  hostFactoryDashboardResetV20,
  hostFactoryDashboardResetV21,
  hostFactoryDashboardResetUpgradeV20ToV21,
  hostFactoryDashboardUndoV10,
  hostFactoryDashboardUndoV11,
  hostFactoryDashboardUndoUpgradeV10ToV11,
  hostFactoryMetricsCustomV10,
  hostFactoryMetricsPublishV10,
  hostFactoryMetricsV10,
  hostWorkAgentsV10,
  hostWorkItemsAttentionV10,
  hostWorkItemsListDowngradeV20ToV10,
  hostWorkItemsListUpgradeV10ToV20,
  hostWorkItemsListV10,
  hostWorkItemsListV20,
  hostWorkItemsReadUpgradeV10ToV11,
  hostWorkItemsReadV10,
  hostWorkItemsReadV11,
} from "@traycer/protocol/host/factory-dashboard/contracts";
import {
  hostGetRateLimitUsageV10,
  hostGetRateLimitUsageV11,
  hostGetRateLimitUsageV12,
  hostGetRateLimitUsageV20,
  hostGetRateLimitUsageV21,
  hostGetRateLimitUsageV30,
  hostGetRateLimitUsageV40,
  hostGetRateLimitUsageV50,
  hostGetRateLimitUsageV60,
  hostGetRateLimitUsageV61,
  hostGetRateLimitUsageUpgradeV60ToV61,
  hostGetRateLimitUsageUpgradeV10ToV11,
  hostGetRateLimitUsageUpgradeV11ToV12,
  hostGetRateLimitUsageUpgradeV12ToV20,
  hostGetRateLimitUsageUpgradeV20ToV21,
  hostGetRateLimitUsageUpgradeV21ToV30,
  hostGetRateLimitUsageUpgradeV30ToV40,
  hostGetRateLimitUsageUpgradeV40ToV50,
  hostGetRateLimitUsageUpgradeV50ToV60,
  hostGetRateLimitUsageDowngradeV2ToV1,
  hostGetRateLimitUsageDowngradeV3ToV2,
  hostGetRateLimitUsageDowngradeV3ToV1,
  hostGetRateLimitUsageDowngradeV4ToV1,
  hostGetRateLimitUsageDowngradeV4ToV2,
  hostGetRateLimitUsageDowngradeV4ToV3,
  hostGetRateLimitUsageDowngradeV5ToV1,
  hostGetRateLimitUsageDowngradeV5ToV2,
  hostGetRateLimitUsageDowngradeV5ToV3,
  hostGetRateLimitUsageDowngradeV5ToV4,
  hostGetRateLimitUsageDowngradeV6ToV1,
  hostGetRateLimitUsageDowngradeV6ToV2,
  hostGetRateLimitUsageDowngradeV6ToV3,
  hostGetRateLimitUsageDowngradeV6ToV4,
  hostGetRateLimitUsageDowngradeV6ToV5,
  providersConsumeRateLimitResetCreditV10,
  providersReadModelRoutesV10,
  providersRefreshProfileStatusV10,
  providersRefreshProfileStatusV20,
  providersRefreshProfileStatusV30,
  providersRefreshProfileStatusV40,
  providersRefreshProfileStatusUpgradeV20ToV30,
  providersRefreshProfileStatusUpgradeV30ToV40,
  providersRefreshProfileStatusDowngradeV40ToV30,
  providersRefreshProfileStatusDowngradeV40ToV20,
  providersRefreshProfileStatusDowngradeV40ToV10,
  providersRefreshProfileStatusDowngradeV30ToV20,
  providersRefreshProfileStatusDowngradeV30ToV10,
  providersRefreshProfileStatusUpgradeV10ToV20,
  providersRefreshProfileStatusDowngradeV20ToV10,
} from "@traycer/protocol/host/rate-limit/contracts";
import { epicEditArtboardV10 } from "@traycer/protocol/host/epic/artboard-edit";
import {
  epicListHtmlArtifactVersionsUpgradeV10ToV11,
  epicListHtmlArtifactVersionsV10,
  epicListHtmlArtifactVersionsV11,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import { epicListFileArtifactVersionsV10 } from "@traycer/protocol/host/epic/file-artifact-versions";
import { epicReadArtifactObjectV10 } from "@traycer/protocol/host/epic/artifact-objects";
import { epicReadDeletedChatsV10 } from "@traycer/protocol/host/epic/deleted-chats";
import {
  chatMcpAppCallToolV10,
  chatMcpAppReadResourceV10,
  chatMcpAppUpdateModelContextV10,
} from "@traycer/protocol/host/chat/mcp-app";
import {
  chatFeedbackDraftDecideV10,
  chatFeedbackDraftPreviewV10,
} from "@traycer/protocol/host/chat/feedback-draft";
import { chatConnectorPostV10 } from "@traycer/protocol/host/chat/connector-post";
import {
  chatConnectorProposalUpgradeV10ToV11,
  chatConnectorProposalUpgradeV11ToV12,
  chatConnectorProposalV10,
  chatConnectorProposalV11,
  chatConnectorProposalV12,
} from "@traycer/protocol/host/chat/connector-proposal";
import {
  chatTriggerProposalUpgradeV10ToV11,
  chatTriggerProposalUpgradeV11ToV12,
  chatTriggerProposalV10,
  chatTriggerProposalV11,
  chatTriggerProposalV12,
} from "@traycer/protocol/host/chat/trigger-proposal";
import {
  epicBatchDeleteUpgradeV10ToV11,
  epicBatchDeleteV10,
  epicBatchDeleteV11,
  epicBatchUpdateRolesV10,
  epicBatchUpdateRolesV11,
  epicBatchUpdateRolesV12,
  epicBatchUpdateRolesUpgradeV11ToV12,
  epicBatchUpdateRolesUpgradeV10ToV11,
  epicCreateArtifactV10,
  epicCreateArtifactV11,
  epicCreateArtifactV12,
  epicCreateArtifactUpgradeV11ToV12,
  epicCreateArtifactUpgradeV10ToV11,
  epicCreateChatUpgradeV10ToV11,
  epicCreateChatUpgradeV11ToV12,
  epicCreateChatUpgradeV12ToV13,
  epicCreateChatV10,
  epicCreateChatV11,
  epicCreateChatV12,
  epicCreateChatV13,
  epicContinueSubagentV10,
  epicContinueSubagentV11,
  epicContinueSubagentUpgradeV10ToV11,
  epicCreateCommentThreadV10,
  epicCreateCommentThreadV11,
  epicCreateCommentThreadV12,
  epicCreateCommentThreadV13,
  epicCreateCommentThreadV14,
  epicCreateCommentThreadV15,
  epicCreateCommentThreadUpgradeV11ToV12,
  epicCreateCommentThreadUpgradeV12ToV13,
  epicCreateCommentThreadUpgradeV13ToV14,
  epicCreateCommentThreadUpgradeV14ToV15,
  epicCreateCommentThreadUpgradeV10ToV11,
  epicCreateV10,
  epicCreateV11,
  epicCreateV12,
  epicCreateV13,
  epicCreateUpgradeV10ToV11,
  epicCreateUpgradeV11ToV12,
  epicCreateUpgradeV12ToV13,
  epicDeleteArtifactV10,
  epicDeleteArtifactV11,
  epicDeleteArtifactUpgradeV10ToV11,
  epicDeleteChatGroupV10,
  epicDeleteChatV10,
  epicDeleteChatV11,
  epicDeleteChatUpgradeV10ToV11,
  epicDeleteChatV12,
  epicDeleteChatUpgradeV11ToV12,
  epicDeleteCommentThreadV10,
  epicDeleteCommentThreadV11,
  epicDeleteCommentThreadUpgradeV10ToV11,
  epicDeleteCommentV10,
  epicDeleteCommentV11,
  epicDeleteCommentUpgradeV10ToV11,
  epicEditCommentV10,
  epicEditCommentV11,
  epicEditCommentUpgradeV10ToV11,
  epicFinishArtifactImageV10,
  epicGetTaskContextsV15,
  epicGetTaskContextsV16,
  epicGetTaskContextsV17,
  epicGetTaskContextsUpgradeV15ToV16,
  epicGetTaskContextsUpgradeV16ToV17,
  epicGetArtifactShareV10,
  epicGrantAccessV10,
  epicGrantAccessV11,
  epicGrantAccessV12,
  epicGrantAccessUpgradeV11ToV12,
  epicGrantAccessUpgradeV10ToV11,
  epicChatBackupStatusUpgradeV10ToV11,
  epicChatBackupStatusV10,
  epicChatBackupStatusV11,
  epicChatReplicaReadV10,
  epicListChatRecordsV17,
  epicListChatRecordsV18,
  epicListChatRecordsV19,
  epicListChatRecordsUpgradeV18ToV19,
  epicListChatRecordsUpgradeV17ToV18,
  epicHydrateChatV10,
  epicFetchArtifactAttachmentV11,
  epicListChatRecordsUpgradeV19ToV110,
  epicListChatRecordsV110,
  epicListChatRecordsUpgradeV110ToV111,
  epicListChatRecordsV111,
  epicListChatRecordsUpgradeV111ToV112,
  epicListChatRecordsV112,
  epicListChatRecordsUpgradeV112ToV113,
  epicListChatRecordsV113,
  epicListChatRecordsUpgradeV113ToV114,
  epicListChatRecordsUpgradeV114ToV115,
  epicListChatRecordsV114,
  epicListChatRecordsV115,
  epicListChatRecordsUpgradeV115ToV116,
  epicListChatRecordsV116,
  epicListChatRecordsUpgradeV116ToV117,
  epicListChatRecordsV117,
  epicListChatRecordsUpgradeV117ToV118,
  epicListChatRecordsV118,
  epicSetChatAppearanceV10,
  epicSetChatDescriptionV10,
  epicReadThreadStartsUpgradeV10ToV11,
  epicReadThreadStartsV10,
  epicReadThreadStartsV11,
  epicIndexReadV10,
  epicIndexResolvePathsV10,
  epicIndexSearchTitlesV10,
  epicIndexSummarizeSubtreesV10,
  epicIndexCanExportSelectionV10,
  epicIndexFirstOpenableV10,
  epicIndexDeleteSubtreeV10,
  epicListChatPublicationTargetsV10,
  epicListCloudChatPayloadsV10,
  epicListCloudChatsV13,
  epicListCloudChatsV14,
  epicListCloudChatsV15,
  epicListCloudChatsUpgradeV13ToV14,
  epicListCloudChatsUpgradeV14ToV15,
  epicListCloudChatsV16,
  epicListCloudChatsUpgradeV15ToV16,
  epicListCloudChatsV17,
  epicListCloudChatsUpgradeV16ToV17,
  epicListCollaboratorsV10,
  epicListTaskHostsV10,
  epicListCollaboratorsV11,
  epicListCollaboratorsV12,
  epicListCollaboratorsUpgradeV11ToV12,
  epicListCollaboratorsUpgradeV10ToV11,
  epicListCommentThreadsV10,
  epicListCommentThreadsV11,
  epicListCommentThreadsV12,
  epicListCommentThreadsV13,
  epicListCommentThreadsV14,
  epicListCommentThreadsV15,
  epicListCommentThreadsV16,
  epicListCommentThreadsUpgradeV11ToV12,
  epicListCommentThreadsUpgradeV12ToV13,
  epicListCommentThreadsUpgradeV13ToV14,
  epicListCommentThreadsUpgradeV14ToV15,
  epicListCommentThreadsUpgradeV15ToV16,
  epicListCommentThreadsUpgradeV10ToV11,
  epicReadChatAttachmentUpgradeV10ToV11,
  epicReadChatAttachmentV10,
  epicReadChatAttachmentV11,
  epicReadChatFileV10,
  epicReadCloudChatPartV10,
  epicReadCloudChatPayloadV10,
  epicResolveCloudChatHeadV12,
  epicResolveCloudChatHeadV13,
  epicResolveCloudChatHeadUpgradeV12ToV13,
  epicGetChatTitleV10,
  epicListTasksV111,
  epicListTasksV112,
  epicListTasksV113,
  epicListTasksUpgradeV111ToV112,
  epicListTasksUpgradeV112ToV113,
  epicMentionArtifactsV10,
  epicMentionEpicsV10,
  epicMentionReviewsV10,
  epicMentionSpecsV10,
  epicMentionStoriesV10,
  epicMentionTicketsV10,
  epicPrepareArtifactImageV10,
  epicRemoveRepoV10,
  epicRecordViewedV10,
  epicRenameArtifactV10,
  epicRenameArtifactV11,
  epicRenameArtifactUpgradeV10ToV11,
  epicRenameChatV10,
  epicUpdateChatProfileV10,
  epicReparentArtifactV10,
  epicReparentArtifactV11,
  epicReparentArtifactUpgradeV10ToV11,
  epicReparentChatV10,
  epicReparentChatV11,
  epicReparentChatUpgradeV10ToV11,
  epicReplyToCommentThreadV10,
  epicReplyToCommentThreadV11,
  epicReplyToCommentThreadUpgradeV10ToV11,
  epicResolveArtifactByPathV10,
  epicResolveArtifactByPathV11,
  epicResolveArtifactByPathUpgradeV10ToV11,
  epicSearchArtifactsV10,
  epicSearchArtifactsV11,
  epicSearchArtifactsUpgradeV10ToV11,
  epicRevokeCollaboratorV10,
  epicRevokeCollaboratorV11,
  epicRevokeCollaboratorV12,
  epicRevokeCollaboratorUpgradeV11ToV12,
  epicRevokeCollaboratorUpgradeV10ToV11,
  epicChatPublicationStateV10,
  epicAttachEnvironmentUpgradeV10ToV20,
  epicAttachEnvironmentV10,
  epicAttachEnvironmentV20,
  epicLocalHistoryReadV10,
  epicLocalHistoryReadV11,
  epicLocalHistoryReadUpgradeV10ToV11,
  epicSetChatArchivedV10,
  epicSetChatArchivedV11,
  epicSetChatArchivedUpgradeV10ToV11,
  epicSetChatSharingDefaultV10,
  epicSetCloudChatVisibilityV11,
  epicSetCloudChatVisibilityV12,
  epicSetCloudChatVisibilityUpgradeV11ToV12,
  epicSetCommentThreadResolvedV10,
  epicSetCommentThreadResolvedV11,
  epicSetCommentThreadResolvedUpgradeV10ToV11,
  epicListPinnedV10,
  epicReorderPinnedV10,
  epicSetPinnedUpgradeV10ToV11,
  epicSetPinnedV10,
  epicSetPinnedV11,
  epicSubscribeV10,
  epicSubscribeV11,
  epicSubscribeV12,
  epicSubscribeV13,
  epicSubscribeV14,
  epicSubscribeV15,
  epicSubscribeV16,
  epicUpdateArtifactShareV10,
  epicUpdateArtifactStatusV10,
  epicUpdateArtifactStatusV11,
  epicUpdateArtifactStatusUpgradeV10ToV11,
  epicUpdateTitleV10,
  epicArtifactVersionsListV10,
  epicArtifactVersionsGetBlobV10,
  epicArtifactVersionsRestoreV10,
  epicDeletedArtifactsListV20,
  epicDeletedArtifactsReadV20,
  epicDeletedArtifactsReviveV20,
  epicDeletedArtifactsReviveV21,
  epicDeletedArtifactsReviveUpgradeV20ToV21,
  epicRefusedChangesDismissV10,
  epicArtifactVersionSettingsGetV10,
  epicArtifactVersionSettingsSetEnabledV10,
  epicArtifactVersionSettingsSetRetentionPolicyV10,
  epicArtifactVersionSettingsClearHistoryV10,
} from "@traycer/protocol/host/epic/contracts";
import {
  epicStateSubscribeV10,
  epicStateSubscribeV11,
  epicStateSubscribeV12,
  epicStateSubscribeV13,
  epicStateSubscribeV14,
  epicStateSubscribeV15,
  epicStateSubscribeV16,
  epicStateSubscribeV17,
  epicStateSubscribeV18,
  epicStateSubscribeV19,
  epicStateSubscribeV110,
  epicStateSubscribeV111,
  epicStateSubscribeV20,
  epicStateSubscribeV21,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicIndexSubscribeV10 } from "@traycer/protocol/host/epic/index-subscribe";
import { epicIndexExportSelectionV10 } from "@traycer/protocol/host/epic/index-export";
import {
  epicStatusSubscribeV10,
  epicStatusSubscribeV11,
  epicStatusSubscribeV12,
  epicStatusSubscribeV13,
  epicStatusSubscribeV14,
  epicStatusSubscribeV15,
  epicStatusSubscribeV16,
  epicStatusSubscribeV17,
} from "@traycer/protocol/host/epic/status-subscribe";
import {
  artifactSubscribeV10,
  artifactSubscribeV11,
  artifactSubscribeV12,
  artifactSubscribeV13,
  artifactSubscribeV14,
  artifactSubscribeV15,
  artifactSubscribeV16,
  artifactSubscribeV17,
  artifactSubscribeV18,
  artifactSubscribeV19,
  artifactSubscribeV110,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  canvasSubscribeV10,
  canvasSubscribeV11,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import {
  epicGetWorkspaceContextV10,
  epicRetryChatMigrationV10,
  epicRetryMigrationV10,
} from "@traycer/protocol/host/epic/lane-unaries";
import {
  epicCloseMigrationLessonV10,
  epicMigrationLessonSettingsV10,
} from "@traycer/protocol/host/epic/migration-lesson";
import {
  epicChangeChatRoleV10,
  epicPreviewChatRoleChangeV10,
} from "@traycer/protocol/host/epic/chat-role-change";
import { epicListChatsDuringMigrationV10 } from "@traycer/protocol/host/epic/chats-during-migration";
import { epicChatChoicesV10 } from "@traycer/protocol/host/epic/chat-choices";
import {
  workspaceBrowseFoldersV10,
  workspaceBrowseFoldersV11,
  workspaceMentionFilesV10,
  workspaceMentionFoldersV10,
  workspaceMentionWorktreesV10,
  workspaceMentionGitBranchesV10,
  workspaceMentionGitCommitsV10,
  workspaceMentionGitRootV10,
  workspacePrepareFoldersV10,
  workspacePrepareFoldersV11,
  workspacePrepareFoldersV12,
  workspacePrepareFoldersV13,
  workspacePrepareFoldersV14,
  workspaceReadFileV10,
  workspaceWriteFileV10,
  workspaceResolvePathsByRepoIdentifiersV10,
  workspaceSearchPathsV10,
  workspaceSearchTextV10,
} from "@traycer/protocol/host/workspace/contracts";
import { workspaceSubscribeFileListV10 } from "@traycer/protocol/host/workspace/subscribe";
import {
  workspaceStreamAssetV10,
  workspaceStreamAssetV11,
  workspaceStreamAssetV12,
} from "@traycer/protocol/host/workspace/asset-stream";
import {
  gitStreamFileAssetV10,
  gitStreamFileAssetV11,
  gitStreamFileAssetV12,
} from "@traycer/protocol/host/git-asset-stream";
import { hostTunnelOpenV10 } from "@traycer/protocol/host/tunnel-stream";
import { providersMcpRemoteLoginV10 } from "@traycer/protocol/host/mcp-remote-login";
import { loopbackTunnelOpenForSessionV10 } from "@traycer/protocol/host/loopback-tunnel";
import { pageEgressOpenForSessionV10 } from "@traycer/protocol/host/page-egress";
import {
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
  nativeCaptureOpenV13,
} from "@traycer/protocol/host/browser/native-capture";
import {
  terminalCreateDowngradeV21ToV10,
  terminalCreateV10,
  terminalCreateV20,
  terminalCreateV21,
  terminalCreateUpgradeV10ToV20,
  terminalCreateUpgradeV20ToV21,
  terminalKillV10,
  terminalListDowngradeV23ToV10,
  terminalListV10,
  terminalListV20,
  terminalListV21,
  terminalListV22,
  terminalListV23,
  terminalListUpgradeV10ToV20,
  terminalListUpgradeV20ToV21,
  terminalListUpgradeV21ToV22,
  terminalListUpgradeV22ToV23,
  terminalReadOutputV10,
  terminalRenameV10,
  terminalSubscribeV10,
  terminalSubscribeV11,
  terminalSubscribeV12,
  terminalSubscribeV13,
  terminalSubscribeV14,
  terminalSubscribeV15,
  terminalSubscribeV16,
  terminalSubscribeV17,
  terminalSubscribeV18,
} from "@traycer/protocol/host/terminal/contracts";
import {
  browserSavedLoginSitesV10,
  browserSavedLoginSitesV20,
  browserSavedLoginSitesUpgrade,
  browserSavedLoginSitesDowngrade,
  browserScreencastV20,
  browserScreencastV21,
  browserScreencastV22,
  browserScreencastV23,
  browserScreencastV24,
  browserScreencastV25,
  browserScreencastV26,
  browserScreencastV27,
  browserScreencastV28,
  browserScreencastV29,
  browserScreencastV210,
  browserScreencastV211,
  browserScreencastV212,
  browserScreencastV213,
  browserScreencastV214,
  browserScreencastV215,
  browserScreencastV216,
  browserScreencastV217,
  BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  browserSessionsV20,
  browserSessionsV21,
  browserSessionsV22,
  browserSessionsV23,
  browserSessionsV24,
  browserSessionsV25,
  browserSessionsV26,
  browserSessionsV27,
  browserSessionsV28,
  browserSessionsV29,
  browserSessionsV210,
  browserSessionsV211,
  browserSessionsV212,
  browserSessionsV213,
  browserSessionsV214,
  browserSessionsV215,
  browserSessionsV216,
} from "@traycer/protocol/host/browser/contracts";
import { browserDesktopControlV10 } from "@traycer/protocol/host/browser/desktop-control";
import { browserCatalogReadV10 } from "@traycer/protocol/host/browser/discovery-contracts";
import {
  configSimulatorGetUpgradeV10ToV11,
  configSimulatorGetV10,
  configSimulatorGetV11,
  configSimulatorSetUpgradeV10ToV11,
  configSimulatorSetV10,
  configSimulatorSetV11,
  simulatorCatalogReadV10,
  simulatorCloseUpgradeV10ToV11,
  simulatorCloseV10,
  simulatorCloseV11,
  simulatorInstancesV10,
  simulatorListUpgradeV10ToV11,
  simulatorListV10,
  simulatorListV11,
  simulatorOpenUpgradeV10ToV11,
  simulatorOpenV10,
  simulatorOpenV11,
  simulatorPowerOffV10,
  simulatorRemoveToolsV10,
  simulatorScreenshotV10,
  simulatorSetKeepRunningV10,
  simulatorShutdownV10,
  simulatorStatusUpgradeV10ToV11,
  simulatorStatusV10,
  simulatorStatusV11,
} from "@traycer/protocol/host/simulator/contracts";
import {
  simulatorActionV10,
  simulatorDetailV10,
} from "@traycer/protocol/host/simulator/actions";
import {
  simulatorSessionsV10,
  simulatorSessionsV11,
  simulatorStreamV10,
} from "@traycer/protocol/host/simulator/stream-contracts";
import {
  sandboxEgressSubscribeV10,
  sandboxEgressSubscribeV11,
  sandboxRepairGuestConfigurationV10,
  sandboxRepairGuestConfigurationV11,
  sandboxRepairGuestConfigurationUpgradeV10ToV11,
} from "@traycer/protocol/host/sandbox-egress";
import {
  browserScreencastV10,
  browserSessionsV10,
} from "@traycer/protocol/host/browser/contracts-v1";
import {
  terminalPlainCloseDowngradeV21ToV10,
  terminalPlainCloseUpgradeV10ToV21,
  terminalPlainCloseV10,
  terminalPlainCloseV21,
  terminalPlainCreateDowngradeV21ToV10,
  terminalPlainCreateUpgradeV10ToV21,
  terminalPlainCreateV10,
  terminalPlainCreateV21,
  terminalPlainEnsureRunningDowngradeV21ToV10,
  terminalPlainEnsureRunningUpgradeV10ToV21,
  terminalPlainEnsureRunningV10,
  terminalPlainEnsureRunningV21,
  terminalPlainImportLegacyDowngradeV21ToV10,
  terminalPlainImportLegacyUpgradeV10ToV21,
  terminalPlainImportLegacyV10,
  terminalPlainImportLegacyV21,
  terminalPlainListDowngradeV21ToV10,
  terminalPlainListUpgradeV10ToV21,
  terminalPlainListV10,
  terminalPlainListV21,
  terminalPlainRenameDowngradeV21ToV10,
  terminalPlainRenameUpgradeV10ToV21,
  terminalPlainRenameV10,
  terminalPlainRenameV21,
} from "@traycer/protocol/host/terminal/plain-contracts";
import {
  terminalPlainSubscribeListV10,
  terminalPlainSubscribeListV21,
} from "@traycer/protocol/host/terminal/plain-subscribe-list";
import {
  hostNotificationsClearAll,
  hostNotificationsClearAllUpgradeV10ToV11,
  hostNotificationsClearAllV11,
  hostNotificationsIndicatorStateUpgradeV10ToV11,
  hostNotificationsIndicatorStateUpgradeV11ToV12,
  hostNotificationsIndicatorStateUpgradeV12ToV13,
  hostNotificationsIndicatorStateV10,
  hostNotificationsIndicatorStateV11,
  hostNotificationsIndicatorStateV12,
  hostNotificationsIndicatorStateV13,
  hostNotificationsListUpgradeV10ToV20,
  hostNotificationsListUpgradeV20ToV21,
  hostNotificationsListUpgradeV21ToV22,
  hostNotificationsListUpgradeV22ToV23,
  hostNotificationsListV10,
  hostNotificationsListV20,
  hostNotificationsListV21,
  hostNotificationsListV22,
  hostNotificationsListUpgradeV23ToV24,
  hostNotificationsListV23,
  hostNotificationsListV24,
  hostNotificationsListV25,
  hostNotificationsListUpgradeV24ToV25,
  hostNotificationsListV26,
  hostNotificationsListUpgradeV25ToV26,
  hostNotificationsListV27,
  hostNotificationsListUpgradeV26ToV27,
  hostNotificationsListV28,
  hostNotificationsListUpgradeV27ToV28,
  hostNotificationsListDowngradeV28ToV10,
  hostNotificationsMarkAllRead,
  hostNotificationsMarkAllReadUpgradeV10ToV11,
  hostNotificationsMarkAllReadV11,
  hostNotificationsWatch,
  hostNotificationsMarkRead,
  hostNotificationsFeedSubscribeV10,
  hostNotificationsFeedSubscribeV11,
  hostNotificationsFeedSubscribeV12,
  hostNotificationsFeedSubscribeV13,
  hostNotificationsFeedSubscribeV14,
  hostNotificationsFeedSubscribeV15,
  hostNotificationsFeedSubscribeV16,
  hostNotificationsFeedSubscribeV17,
  hostNotificationsFeedSubscribeV18,
  hostNotificationsFeedSubscribeV19,
  hostNotificationsFeedSubscribeV110,
  hostNotificationsFeedSubscribeV111,
  hostNotificationsFeedSubscribeV112,
  hostNotificationsCloudFeedSubscribeV10,
  hostNotificationsCloudFeedSubscribeV11,
  hostNotificationsCloudFeedSubscribeV12,
  hostNotificationsCloudFeedSubscribeV13,
  hostNotificationsCloudFeedSubscribeV14,
  hostNotificationsCloudFeedSubscribeV15,
  hostNotificationsCloudFeedSubscribeV16,
  hostNotificationsCloudFeedSubscribeV17,
  hostNotificationsCloudFeedSubscribeV18,
  hostNotificationsCloudFeedSubscribeV19,
  hostNotificationsCloudFeedSubscribeV110,
  hostNotificationsCloudFeedSubscribeV111,
  hostNotificationsCloudFeedSubscribeV112,
  hostNotificationsCloudFeedSubscribeV113,
  hostNotificationsCloudFeedSubscribeV114,
  hostNotificationsCloudFeedSubscribeV115,
  hostNotificationsCloudFeedSubscribeV116,
  hostNotificationsCloudFeedSubscribeV117,
  hostNotificationsCloudFeedMarkRead,
  hostNotificationsCloudFeedMarkAllRead,
  hostNotificationsCloudFeedResolve,
  hostNotificationsCloudFeedClear,
  hostNotificationsCloudFeedClearAll,
  hostNotificationsSubscribeV10,
  notificationsSubscribeV10,
  notificationsSubscribeV11,
  notificationsSubscribeV12,
} from "@traycer/protocol/host/notifications/contracts";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  resourcesSubscribeV10,
  resourcesSubscribeV11,
  resourcesSubscribeV12,
  resourcesSubscribeV13,
  resourcesSubscribeV14,
  resourcesSubscribeV15,
  resourcesSubscribeV16,
  resourcesSubscribeV17,
  resourcesSubscribeV18,
  resourcesKillV10,
  resourcesListLocalServersDowngradeV20ToV10,
  resourcesListLocalServersUpgradeV10ToV20,
  resourcesListLocalServersV10,
  resourcesListLocalServersV20,
} from "@traycer/protocol/host/resources/subscribe";
import {
  speechEnsureModelV10,
  speechGetModelStatusV10,
} from "@traycer/protocol/host/speech/contracts";
import { speechDictateV10 } from "@traycer/protocol/host/speech/subscribe";
import { migrationRunV10 } from "@traycer/protocol/host/migration/run";
import {
  sessionImportScanV10,
  sessionImportScanV11,
  sessionImportScanV12,
  sessionImportScanV13,
} from "@traycer/protocol/host/session-import/scan";
import {
  autoJudgeGetUpgradeV10ToV11,
  autoJudgeGetUpgradeV11ToV12,
  autoJudgeGetUpgradeV12ToV13,
  autoJudgeGetV10,
  autoJudgeGetV11,
  autoJudgeGetV12,
  autoJudgeGetV13,
  autoJudgeListRecentV10,
  autoJudgeSetUpgradeV10ToV11,
  autoJudgeSetUpgradeV11ToV12,
  autoJudgeSetUpgradeV12ToV13,
  autoJudgeSetV10,
  autoJudgeSetV11,
  autoJudgeSetV12,
  autoJudgeSetV13,
  autoPolicyGetV10,
  autoPolicyGetV11,
  autoPolicyGetUpgradeV10ToV11,
  autoPolicySetV10,
  providersSetAutoJudgeV10,
} from "@traycer/protocol/host/auto-mode/contracts";
import {
  providersSettingsFileResetProviderV10,
  providersSettingsFileResetV10,
  providersSettingsFileStatusUpgradeV10ToV11,
  providersSettingsFileStatusV10,
  providersSettingsFileStatusV11,
} from "@traycer/protocol/host/provider-settings-file/contracts";
import {
  permissionAllowsListUpgradeV10ToV11,
  permissionAllowsListUpgradeV11ToV12,
  permissionAllowsListV10,
  permissionAllowsListV11,
  permissionAllowsListV12,
  permissionAllowsRemoveRuleV10,
  permissionAllowsRemoveV10,
} from "@traycer/protocol/host/permission-allows/contracts";
import {
  sandboxSetupRecordTaskStartedV10,
  sandboxSetupSubscribeV10,
  sandboxSetupSubscribeV11,
} from "@traycer/protocol/host/sandbox-setup";
import {
  environmentBindingReadV10,
  environmentHostListUpgradeV10ToV11,
  environmentHostListUpgradeV11ToV12,
  environmentHostListUpgradeV12ToV13,
  environmentHostListV10,
  environmentHostListV11,
  environmentHostListV12,
  environmentHostListV13,
  environmentHostReadV10,
  environmentHostReadV11,
  environmentHostReadUpgradeV10ToV11,
  environmentListUpgradeV10ToV11,
  environmentListV10,
  environmentListV11,
  environmentMembersUpgradeV10ToV11,
  environmentMembersUpgradeV11ToV12,
  environmentMembersV10,
  environmentMembersV11,
  environmentMembersV12,
} from "@traycer/protocol/host/environment/contracts";
import { ENVIRONMENT_REDESIGN_RPC_METHODS } from "@traycer/protocol/host/environment/redesign-rpc-methods";
import {
  sessionImportRunV10,
  sessionImportRunV11,
  sessionImportRunV12,
  sessionImportRunV13,
} from "@traycer/protocol/host/session-import/run";
import { sessionImportStatusV10 } from "@traycer/protocol/host/session-import/contracts";
import {
  worktreeDeleteBatchByPathStreamV10,
  worktreeDeleteBatchByPathStreamV11,
  worktreeDeleteBatchByPathStreamV12,
  worktreeDeleteBatchByPathStreamV13,
  worktreeDeleteBatchByPathStreamV14,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import {
  worktreeDeleteByPathStreamV10,
  worktreeDeleteByPathStreamV11,
  worktreeDeleteByPathStreamV12,
  worktreeDeleteByPathStreamV13,
} from "@traycer/protocol/host/worktree-delete-stream";
import {
  worktreeChangedV10,
  worktreeChangedV11,
} from "@traycer/protocol/host/worktree-changed-stream";
import {
  providersChangedV10,
  providersChangedV11,
  providersChangedV12,
} from "@traycer/protocol/host/providers-changed-stream";
import { cloudRecoveredV10 } from "@traycer/protocol/host/cloud-recovered-stream";
import {
  environmentCommunicationGraphReadDetailsV10,
  environmentCommunicationGraphReadPageV10,
  environmentCommunicationGraphReadPairPageV10,
  environmentCommunicationGraphReadPairPageV11,
  environmentCommunicationGraphReadPairPageUpgradeV10ToV11,
  epicCommunicationGraphSubscribeV10,
  epicCommunicationGraphSubscribeV11,
  hostCommunicationGraphCloudFeedSubscribeV10,
  hostCommunicationGraphCloudFeedSubscribeV11,
  hostCommunicationGraphReadDetailsV10,
  hostCommunicationGraphReadPageV10,
  hostCommunicationGraphReadPairPageV20,
  hostCommunicationGraphReadPairPageV21,
  hostCommunicationGraphReadPairPageUpgradeV20ToV21,
} from "@traycer/protocol/host/epic/communication-graph";
import { catalogSubscribeV10 } from "@traycer/protocol/host/catalog-stream";
import { epicMoveSourceFactsV10 } from "@traycer/protocol/host/epic/task-move";
import {
  hostInventorySubscribeV10,
  hostInventorySubscribeV11,
  hostInventorySubscribeV12,
  hostInventorySubscribeV13,
} from "@traycer/protocol/host/host-inventory";
import {
  hostChatRecordsSubscribeV16,
  hostChatRecordsSubscribeV17,
  hostChatRecordsSubscribeV18,
  hostChatRecordsSubscribeV19,
  hostChatRecordsSubscribeV110,
  hostChatRecordsSubscribeV111,
  hostChatRecordsSubscribeV112,
  hostChatRecordsSubscribeV113,
  hostChatRecordsSubscribeV114,
  hostChatRecordsSubscribeV115,
  hostChatRecordsSubscribeV116,
} from "@traycer/protocol/host/epic/chat-records";
import {
  editorOpenPathsUpgradeV10ToV11,
  editorOpenPathsUpgradeV11ToV12,
  editorOpenPathsUpgradeV12ToV13,
  editorOpenPathsV10,
  editorOpenPathsV11,
  editorOpenPathsV12,
  editorOpenPathsV13,
} from "@traycer/protocol/host/editor/contracts";
import {
  gitListChangedFilesV10,
  gitListChangedFilesV11,
  gitListChangedFilesUpgradeV10ToV11,
  gitGetFileDiffV10,
  gitGetFileDiffsV10,
  gitGetFileContentsV10,
  gitGetCapabilitiesV10,
  gitSubscribeStatusV10,
  gitSubscribeStatusV11,
  gitSubscribeStatusV12,
  gitSubscribeStatusV13,
} from "@traycer/protocol/host/git-contracts";
import {
  prSubscribeListForEpicV10,
  prSubscribeListForEpicV11,
  prSubscribeDetailV10,
  prGetLocalDiffV10,
  prGetLocalDiffSummaryV10,
  prGetLocalFileDiffV10,
} from "@traycer/protocol/host/pr-contracts";
import {
  mentionGithubCatalogV10,
  mentionGithubSearchV10,
} from "@traycer/protocol/host/mention-contracts";
import {
  worktreeCreateRequestSchema,
  worktreeCreateRequestSchemaV10,
  worktreeCreateResponseSchema,
  worktreeCreatePathsRequestSchema,
  worktreeCreatePathsRequestSchemaV10,
  worktreeCreatePathsResponseSchema,
  worktreeDeleteRequestSchema,
  worktreeDeleteRequestSchemaV11,
  worktreeDeleteRequestSchemaV12,
  worktreeDeleteResponseSchema,
  worktreeListHoldersRequestSchema,
  worktreeListHoldersResponseSchema,
  worktreeListHoldersRequestSchemaV11,
  worktreeListHoldersResponseSchemaV11,
  worktreeListAllForHostRequestSchema,
  worktreeListAllForHostResponseSchema,
  worktreeListAllForHostRequestSchemaV11,
  worktreeListAllForHostResponseSchemaV11,
  worktreeListAllForHostRequestSchemaV12,
  worktreeListAllForHostResponseSchemaV12,
  worktreeListAllForHostRequestSchemaV13,
  worktreeListAllForHostResponseSchemaV13,
  worktreeListAllForHostRequestSchemaV14,
  worktreeListAllForHostResponseSchemaV14,
  worktreeListAllForHostRequestSchemaV15,
  worktreeListAllForHostResponseSchemaV15,
  worktreeListAllForHostRequestSchemaV16,
  worktreeListAllForHostResponseSchemaV16,
  worktreeListAllForHostRequestSchemaV17,
  worktreeListAllForHostResponseSchemaV17,
  worktreeImportRequestSchema,
  worktreeImportResponseSchema,
  worktreeListBranchesRequestSchema,
  worktreeListBranchesResponseSchema,
  worktreeListByWorkspacePathsRequestSchema,
  worktreeListByWorkspacePathsResponseSchema,
  worktreeListByWorkspacePathsRequestSchemaV11,
  worktreeListByWorkspacePathsResponseSchemaV11,
  worktreeListByWorkspacePathsRequestSchemaV12,
  worktreeListByWorkspacePathsResponseSchemaV12,
  worktreeListByWorkspacePathsRequestSchemaV13,
  worktreeListByWorkspacePathsResponseSchemaV13,
  worktreeListByWorkspacePathsRequestSchemaV14,
  worktreeListByWorkspacePathsResponseSchemaV14,
  worktreeListBindingsForEpicRequestSchema,
  worktreeListBindingsForEpicRequestSchemaV13,
  worktreeListBindingsForEpicResponseSchema,
  worktreeListBindingsForEpicResponseSchemaV11,
  worktreeListBindingsForEpicResponseSchemaV12,
  worktreeRetrySetupRequestSchema,
  worktreeRetrySetupResponseSchema,
  workspaceBindingRemoveEntryRequestSchema,
  workspaceBindingRemoveEntryResponseSchema,
  worktreeSetEntryModeRequestSchema,
  worktreeSetEntryModeResponseSchema,
  worktreeSetRepoScriptsRequestSchema,
  worktreeSetRepoScriptsRequestSchemaV10,
  worktreeSetRepoScriptsRequestSchemaV11,
  worktreeSetRepoScriptsResponseSchema,
  worktreeSetRepoScriptsResponseSchemaV10,
  worktreeSetRepoBranchPrefixRequestSchema,
  worktreeSetRepoBranchPrefixResponseSchema,
  worktreeGetBindingRequestSchema,
  worktreeGetBindingResponseSchema,
  LEGACY_HOST_RESOLVED_AT,
} from "@traycer/protocol/host/worktree-schemas";
import {
  worktreeGetAutoCleanupPolicyRequestSchema,
  worktreeGetAutoCleanupPolicyResponseSchema,
  worktreeAutoCleanupPolicyStateSchemaV10,
  worktreeSetAutoCleanupPolicyRequestSchema,
  worktreeSetAutoCleanupPolicyRequestSchemaV10,
  worktreeSetAutoCleanupPolicyResponseSchema,
  worktreeListAutoCleanupRunsRequestSchema,
  worktreeListAutoCleanupRunsResponseSchema,
  worktreeGetAutoCleanupRunRequestSchema,
  worktreeGetAutoCleanupRunResponseSchema,
  worktreeGetAutoCleanupRunResponseSchemaV10,
} from "@traycer/protocol/host/worktree-auto-cleanup-schemas";
import {
  snapshotsClearLocalSnapshotsRequestSchema,
  snapshotsClearLocalSnapshotsResponseSchema,
  snapshotsGetLocalStorageSizeRequestSchema,
  snapshotsGetLocalStorageSizeResponseSchema,
  snapshotsReadSnapshotDiffRequestSchema,
  snapshotsReadSnapshotDiffResponseSchema,
} from "@traycer/protocol/host/snapshot-schemas";
import {
  providersAddCustomPathRequestSchema,
  providersAddCustomPathRequestSchemaV10,
  providersAddCustomPathResponseSchema,
  providersAddCustomPathResponseSchemaV10,
  providersAddCustomPathResponseSchemaV20,
  providersAwaitLoginRequestSchema,
  providersAwaitLoginRequestSchemaV22,
  providersAwaitLoginRequestSchemaV23,
  providersAwaitLoginRequestSchemaV10,
  providersAwaitLoginRequestSchemaV20,
  providersAwaitLoginResponseSchema,
  providersAwaitLoginResponseSchemaV22,
  providersAwaitLoginResponseSchemaV23,
  providersAwaitLoginResponseSchemaV24,
  providersAwaitLoginResponseSchemaV25,
  providersAwaitLoginResponseSchemaV26,
  providersAwaitLoginResponseSchemaV10,
  providersAwaitLoginResponseSchemaV20,
  providersAwaitLoginResponseSchemaV21,
  providersCancelLoginRequestSchemaV10,
  providersAwaitMcpAuthRequestSchema,
  providersAwaitMcpAuthResponseSchema,
  providersCancelLoginRequestSchemaV11,
  providersCancelLoginRequestSchemaV12,
  providersCancelLoginResponseSchema,
  providersMcpAuthRequestSchema,
  providersMcpAuthResponseSchema,
  providersNativeMutateRequestSchema,
  providersNativeMutateRequestSchemaV10Preimage,
  providersNativeMutateRequestSchemaV11,
  providersNativeMutateRequestSchemaV14,
  providersNativeMutateRequestSchemaV15,
  providersNativeMutateRequestSchemaV16,
  providersNativeMutateRequestSchemaV17,
  providersNativeMutateResponseSchema,
  providersNativeMutateResponseSchemaV10Preimage,
  providersNativeMutateResponseSchemaV11Preimage,
  providersNativeMutateResponseSchemaV14,
  providersNativeMutateResponseSchemaV15,
  providersCancelLoginResponseSchemaV10,
  providersClearApiKeyRequestSchema,
  providersClearApiKeyRequestSchemaV10,
  providersClearApiKeyResponseSchema,
  providersClearApiKeyResponseSchemaV10,
  providersClearApiKeyResponseSchemaV20,
  providersDeleteEnvOverrideRequestSchema,
  providersDeleteEnvOverrideRequestSchemaV10,
  providersDeleteEnvOverrideResponseSchema,
  providersDeleteEnvOverrideResponseSchemaV10,
  providersDeleteEnvOverrideResponseSchemaV20,
  providersDetectVersionRequestSchema,
  providersDetectVersionRequestSchemaV10,
  providersDetectVersionResponseSchema,
  providersDetectVersionResponseSchemaV10,
  providersStartLoginRequestSchemaV10,
  providersStartLoginRequestSchemaV11,
  providersStartLoginRequestSchemaV14,
  providersStartLoginRequestSchemaV15,
  providersStartLoginRequestSchemaV18,
  providersStartLoginResponseSchemaV10,
  providersStartLoginResponseSchemaV11,
  providersStartLoginResponseSchemaV12,
  providersStartLoginResponseSchemaV13,
  providersStartLoginResponseSchemaV15,
  providersStartLoginResponseSchemaV17,
  providersSubmitLoginCodeRequestSchema,
  providersSubmitLoginCodeResponseSchema,
  providersTouchLoginRequestSchema,
  providersTouchLoginResponseSchema,
  providersStartTerminalLoginRequestSchema,
  providersStartTerminalLoginRequestSchemaV20,
  providersStartTerminalLoginRequestSchemaV30,
  providersCreateKiroProfileRequestSchema,
  providersCreateKiroProfileResponseSchema,
  providersStartTerminalLoginResponseSchema,
  providersEnsurePackRequestSchema,
  providersEnsurePackRequestSchemaV11,
  providersEnsurePackResponseSchema,
  // The canonical schemas back the v8.0 head; every older line names a frozen
  // shape.
  providersListRequestSchema,
  providersListRequestSchemaV1016,
  providersListRequestSchemaV1020,
  providersListRequestSchemaV1023,
  providersListRequestSchemaV1024,
  providersListResponseSchema,
  providersListResponseSchemaV100Preimage,
  providersListResponseSchemaV101Preimage,
  providersListResponseSchemaV102Preimage,
  providersListResponseSchemaV103Preimage,
  providersListResponseSchemaV104Preimage,
  providersListResponseSchemaV105Preimage,
  providersListResponseSchemaV106Preimage,
  providersListResponseSchemaV107Preimage,
  providersListResponseSchemaV108Preimage,
  providersListResponseSchemaV109Preimage,
  providersListResponseSchemaV1010Preimage,
  providersListResponseSchemaV1011Preimage,
  providersListResponseSchemaV1012Preimage,
  providersListResponseSchemaV1013Preimage,
  providersListResponseSchemaV1014Preimage,
  providersListResponseSchemaV1015Preimage,
  providersListResponseSchemaV1016Preimage,
  providersListResponseSchemaV1017Preimage,
  providersListResponseSchemaV1018Preimage,
  providersListResponseSchemaV1019Preimage,
  providersListResponseSchemaV1020Preimage,
  providersListResponseSchemaV1021Preimage,
  providersListResponseSchemaV1022Preimage,
  providersListResponseSchemaV1023Preimage,
  providersListResponseSchemaV1024Preimage,
  providersListResponseSchemaV80,
  providersListResponseSchemaV90,
  providersListResponseSchemaV91,
  providersListResponseSchemaV92,
  providersListRequestSchemaBeforeV70,
  providersListResponseSchemaV10,
  providersListResponseSchemaV20,
  providersListResponseSchemaV30,
  providersListResponseSchemaV40,
  providersListResponseSchemaV50,
  providersListResponseSchemaV60,
  providersListResponseSchemaV70,
  isProfileEnabled,
  providersListModelProvidersRequestSchema,
  providersListModelProvidersResponseSchema,
  providersListModelProvidersResponseSchemaV10,
  providersModelProviderAuthRequestSchema,
  providersModelProviderAuthResponseSchema,
  providersAwaitModelProviderAuthRequestSchema,
  providersAwaitModelProviderAuthResponseSchema,
  providersCancelModelProviderAuthRequestSchema,
  providersCancelModelProviderAuthResponseSchema,
  downgradeProviderCliStateToV10,
  downgradeProviderCliStateListToV20,
  downgradeProviderCliStateListToV30,
  downgradeProviderCliStateToMutationV20,
  downgradeProviderCliStateListToV40,
  downgradeProviderCliStateListToV50,
  downgradeProviderCliStateListToV60,
  downgradeProviderCliStateListToV70,
  downgradeProviderCliStateListToV80,
  downgradeProviderCliStateListToV92,
  parseProvidersListResponseForFrozenLine,
  providersInstallPackVersionRequestSchema,
  providersInstallPackVersionResponseSchema,
  providersRemovePackVersionRequestSchema,
  providersRemovePackVersionResponseSchema,
  providersUsePackVersionRequestSchema,
  providersUsePackVersionRequestSchemaV12,
  providersUsePackVersionResponseSchema,
  providersUsePackVersionResponseSchemaV10,
  providersSetPackPolicyRequestSchema,
  providersSetPackPolicyRequestSchemaV11,
  providersSetPackPolicyResponseSchema,
  providersClaudeAgentLaunchGetRequestSchema,
  providersClaudeAgentLaunchResponseSchema,
  providersClaudeAgentLaunchSetRequestSchema,
  providersClaudeArtifactsGetRequestSchema,
  providersClaudeArtifactsResponseSchema,
  providersClaudeArtifactsSetRequestSchema,
  providersSetNativeMemoryRequestSchema,
  providersSetNativeMemoryResponseSchema,
  providersSetModelProviderHiddenRequestSchema,
  providersSetModelProviderHiddenResponseSchema,
  providersSetNativeSubagentsRequestSchema,
  providersSetNativeSubagentsResponseSchema,
  providersRefreshPackDiscoveryRequestSchema,
  providersRefreshPackDiscoveryResponseSchema,
  upgradeProviderCliStateV10ToV20,
  upgradeProviderCliStateListToV70Preimage,
  upgradeProviderCliStateV10ToMutationV20,
  providersRemoveCustomPathRequestSchema,
  providersRemoveCustomPathRequestSchemaV10,
  providersRemoveCustomPathResponseSchema,
  providersRemoveCustomPathResponseSchemaV10,
  providersRemoveCustomPathResponseSchemaV20,
  providersSetApiKeyRequestSchema,
  providersBeginApiKeyChangeRequestSchema,
  providersBeginApiKeyChangeResponseSchema,
  providersSettleApiKeyChangeRequestSchema,
  providersSettleApiKeyChangeResponseSchema,
  providersSetApiKeyRequestSchemaV10,
  providersSetApiKeyResponseSchema,
  providersSetApiKeyResponseSchemaV10,
  providersSetApiKeyResponseSchemaV20,
  providersSetEnabledRequestSchemaV10,
  providersSetEnabledRequestSchemaV20,
  providersSetEnabledRequestSchemaV21,
  providersSetEnabledRequestSchemaV22,
  providersSetEnabledRequestSchemaV23,
  type ProviderProfileAction,
  type ProviderProfileActionV22,
  providersSetEnabledResponseSchema,
  providersSetEnabledResponseSchemaV10,
  providersSetEnabledResponseSchemaV20,
  providersClearProfileApiKeyRequestSchema,
  providersClearProfileApiKeyResponseSchema,
  providersSetProfileApiKeyRequestSchema,
  providersSetProfileApiKeyResponseSchema,
  providersSetProfileEnabledRequestSchema,
  providersSetProfileEnabledRequestSchemaV11,
  providersSignOutProfileRequestSchema,
  providersSignOutProfileResponseSchema,
  providersAnswerProfileNameRequestSchema,
  providersAnswerProfileNameResponseSchema,
  providersSetProfileEnabledResponseSchema,
  providersSetEnvOverrideRequestSchema,
  providersSetEnvOverrideRequestSchemaV10,
  providersSetEnvOverrideRequestSchemaV21,
  providersSetEnvOverrideResponseSchema,
  providersSetEnvOverrideResponseSchemaV10,
  providersSetEnvOverrideResponseSchemaV20,
  providersSetSelectionRequestSchema,
  providersSetSelectionRequestSchemaV10,
  providersSetSelectionRequestSchemaV21,
  providersSetSelectionResponseSchema,
  providersSetSelectionResponseSchemaV10,
  providersSetSelectionResponseSchemaV21,
  providersSetSelectionResponseSchemaV20,
  type DowngradableToV10ProviderState,
  type ProviderCliState,
  type ProviderCliStateV10,
  type ProviderMutationCliStateV20,
  type ProviderLoginCapability,
  type ProviderLoginCapabilityV10,
  type ProviderLoginCapabilityV40,
  type ProviderLoginCapabilityV70,
} from "@traycer/protocol/host/provider-schemas";

export { hostRebindLocalStoreV10 };
export { hostGetRateLimitUsageV10 };
export { hostUsageSummaryV10, hostUsageSummaryV20, hostUsageSummaryV30 };

/**
 * Traycer 3.0 host RPC protocol.
 *
 * Authoritative home for contracts the local host publishes (`host.*`,
 * `agent.*`, and `epic.*` methods). Every host consumer - the host
 * dispatcher itself, the `gui-app` client, the desktop shell - must resolve
 * contracts from here so request shapes on the wire and response shapes on
 * the wire line up.
 *
 * Growth rules:
 *
 * 1. Add new methods as top-level keys (for example `host.ping`).
 * 2. Add new minors within a major line for backward-compatible changes;
 *    each non-initial minor must declare `upgradeFromPreviousVersion`.
 * 3. Add new majors when a contract actually breaks compatibility (a
 *    field is removed or its JSON Schema narrows). Declare a
 *    `downgradePathsFromLatest` bridge back to every older major the
 *    host still accepts from older clients.
 *
 * `validateVersionedRpcRegistry()` is the single contract future growth has
 * to keep passing. Construction below runs only its structural pass, so that
 * importing this module walks no schema; the full pass runs at build time and
 * in CI over every static registry (`protocol/scripts/compat/static-registries.ts`).
 */
// `snapshots.*@1.0` - local-only snapshot storage management. Contracts land
// inline here pending a per-domain contracts file. Schemas live in
// `protocol/host/snapshot-schemas.ts`.
export const snapshotsGetLocalStorageSizeV10 = defineRpcContract({
  method: "snapshots.getLocalStorageSize",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: snapshotsGetLocalStorageSizeRequestSchema,
  responseSchema: snapshotsGetLocalStorageSizeResponseSchema,
});

export const snapshotsClearLocalSnapshotsV10 = defineRpcContract({
  method: "snapshots.clearLocalSnapshots",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: snapshotsClearLocalSnapshotsRequestSchema,
  responseSchema: snapshotsClearLocalSnapshotsResponseSchema,
});

export const snapshotsReadSnapshotDiffV10 = defineRpcContract({
  method: "snapshots.readSnapshotDiff",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: snapshotsReadSnapshotDiffRequestSchema,
  responseSchema: snapshotsReadSnapshotDiffResponseSchema,
});

// `worktree.*@1.0` - local-only worktree binding lifecycle. Contracts land
// inline here pending a per-domain contracts file. Schemas live in
// `protocol/host/worktree-schemas.ts`.
export const worktreeListByWorkspacePathsV10 = defineRpcContract({
  method: "worktree.listByWorkspacePaths",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListByWorkspacePathsRequestSchema,
  responseSchema: worktreeListByWorkspacePathsResponseSchema,
});

// v1.1 adds the per-ref committed-scripts preview (`scriptRefs` ->
// `scriptsAtRefs`) the create-worktree Environment editor uses. Folded onto this
// existing method instead of a standalone `worktree.readScriptsAtRef` so the wire
// method-set stays identical to v1.0.0 - a new method name fatally fails the
// equal-set handshake against an already-shipped host. See the RPC backward-compat
// decision log.
export const worktreeListByWorkspacePathsV11 = defineRpcContract({
  method: "worktree.listByWorkspacePaths",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeListByWorkspacePathsRequestSchemaV11,
  responseSchema: worktreeListByWorkspacePathsResponseSchemaV11,
});

// Additive upgrade from v1.0: an older peer carries no ref-scripts, so the new
// fields default to empty. The newer side runs this when bridging a v1.0 peer up
// to canonical (host: inbound v1.0 request; client: inbound v1.0 response).
export const worktreeListByWorkspacePathsUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeListByWorkspacePathsV10,
  typeof worktreeListByWorkspacePathsV11
>({
  from: worktreeListByWorkspacePathsV10.schemaVersion,
  to: worktreeListByWorkspacePathsV11.schemaVersion,
  upgradeRequest: (request) => ({
    workspacePaths: request.workspacePaths,
    scriptRefs: [],
  }),
  upgradeResponse: (response) => ({
    workspaces: response.workspaces,
    scriptsAtRefs: [],
  }),
});

// v1.2 adds `forceRefresh`, the manual-refresh escape hatch over the
// minutes-scale TTL cache `WorktreeService` now serves `listForWorkspace`
// summaries from. Response shape is identical to v1.1.
export const worktreeListByWorkspacePathsV12 = defineRpcContract({
  method: "worktree.listByWorkspacePaths",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: worktreeListByWorkspacePathsRequestSchemaV12,
  responseSchema: worktreeListByWorkspacePathsResponseSchemaV12,
});

// Additive upgrade from v1.1: an older peer never asks for a forced
// recompute, so the request defaults `forceRefresh: false` (cached-read
// behavior, unchanged from what v1.1 always did). The response is passed
// through unchanged.
export const worktreeListByWorkspacePathsUpgradeV11ToV12 = defineUpgradePath<
  typeof worktreeListByWorkspacePathsV11,
  typeof worktreeListByWorkspacePathsV12
>({
  from: worktreeListByWorkspacePathsV11.schemaVersion,
  to: worktreeListByWorkspacePathsV12.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    forceRefresh: false,
  }),
  upgradeResponse: (response) => response,
});

// v1.3 adds per-summary `resolvedAt`, allowing clients to distinguish a
// schema-safe unresolved fallback from facts the host has actually derived.
export const worktreeListByWorkspacePathsV13 = defineRpcContract({
  method: "worktree.listByWorkspacePaths",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: worktreeListByWorkspacePathsRequestSchemaV13,
  responseSchema: worktreeListByWorkspacePathsResponseSchemaV13,
});

// A v1.2 host predates `resolvedAt` and never emits one, so its rows bridge to
// the resolved sentinel (NOT `null`): its summaries are authoritative, and
// stamping `null` would strand every folder as perpetually pending in the home
// workspace selector (non-selectable, no git eligibility). See
// LEGACY_HOST_RESOLVED_AT.
export const worktreeListByWorkspacePathsUpgradeV12ToV13 = defineUpgradePath<
  typeof worktreeListByWorkspacePathsV12,
  typeof worktreeListByWorkspacePathsV13
>({
  from: worktreeListByWorkspacePathsV12.schemaVersion,
  to: worktreeListByWorkspacePathsV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    workspaces: response.workspaces.map((workspace) => ({
      ...workspace,
      resolvedAt: LEGACY_HOST_RESOLVED_AT,
    })),
  }),
});

// v1.4 adds per-summary `repoBranchPrefix`, the resolved repository-local
// worktree branch-prefix override read from `.traycer/environment.json`.
// Request is unchanged from v1.3.
export const worktreeListByWorkspacePathsV14 = defineRpcContract({
  method: "worktree.listByWorkspacePaths",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: worktreeListByWorkspacePathsRequestSchemaV14,
  responseSchema: worktreeListByWorkspacePathsResponseSchemaV14,
});

// A v1.3 host predates the repository branch-prefix override entirely and
// never emits one, so its rows bridge to `{ status: "absent" }` - the same
// answer a git-eligible workspace with no override gets on a current host -
// so the client silently falls back to the global default rather than
// surfacing a false "malformed" warning for a host that simply doesn't know
// about the feature yet.
export const worktreeListByWorkspacePathsUpgradeV13ToV14 = defineUpgradePath<
  typeof worktreeListByWorkspacePathsV13,
  typeof worktreeListByWorkspacePathsV14
>({
  from: worktreeListByWorkspacePathsV13.schemaVersion,
  to: worktreeListByWorkspacePathsV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    workspaces: response.workspaces.map((workspace) => ({
      ...workspace,
      repoBranchPrefix: { status: "absent" as const },
      // A v1.3 host's summary was authoritative for a path it listed, so its
      // rows read as present rather than being mistaken for a missing remote
      // directory - the established pre-`presence` behaviour.
      presence: "present" as const,
    })),
  }),
});

export const worktreeListBranchesV10 = defineRpcContract({
  method: "worktree.listBranches",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListBranchesRequestSchema,
  responseSchema: worktreeListBranchesResponseSchema,
});

export const worktreeCreateV10 = defineRpcContract({
  method: "worktree.create",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeCreateRequestSchemaV10,
  responseSchema: worktreeCreateResponseSchema,
});

export const worktreeCreateV11 = defineRpcContract({
  method: "worktree.create",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeCreateRequestSchema,
  responseSchema: worktreeCreateResponseSchema,
});

export const worktreeCreateUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeCreateV10,
  typeof worktreeCreateV11
>({
  from: worktreeCreateV10.schemaVersion,
  to: worktreeCreateV11.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    entries: request.entries.map((entry) => {
      if (entry.kind !== "worktree") return entry;
      if (entry.branch.type === "existing") {
        return { ...entry, branch: { ...entry.branch } };
      }
      return {
        ...entry,
        branch: {
          type: "new" as const,
          name: entry.branch.name,
          source: entry.branch.source,
          carryUncommittedChanges: entry.branch.carryUncommittedChanges,
          collision: "fail" as const,
        },
      };
    }),
  }),
  upgradeResponse: (response) => response,
});

export const worktreeCreatePathsV10 = defineRpcContract({
  method: "worktree.createPaths",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeCreatePathsRequestSchemaV10,
  responseSchema: worktreeCreatePathsResponseSchema,
});

export const worktreeCreatePathsV11 = defineRpcContract({
  method: "worktree.createPaths",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeCreatePathsRequestSchema,
  responseSchema: worktreeCreatePathsResponseSchema,
});

export const worktreeCreatePathsUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeCreatePathsV10,
  typeof worktreeCreatePathsV11
>({
  from: worktreeCreatePathsV10.schemaVersion,
  to: worktreeCreatePathsV11.schemaVersion,
  upgradeRequest: (request) => ({
    entries: request.entries.map((entry) => {
      if (entry.branch.type === "existing") {
        return { ...entry, branch: { ...entry.branch } };
      }
      return {
        ...entry,
        branch: {
          type: "new" as const,
          name: entry.branch.name,
          source: entry.branch.source,
          carryUncommittedChanges: entry.branch.carryUncommittedChanges,
          collision: "fail" as const,
        },
      };
    }),
  }),
  upgradeResponse: (response) => response,
});

export const worktreeImportV10 = defineRpcContract({
  method: "worktree.import",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeImportRequestSchema,
  responseSchema: worktreeImportResponseSchema,
});

// Per-folder mode flip. Only "local" is settable through this RPC -
// transitions into "worktree" go through `worktree.create` /
// `worktree.import`, which already write per-entry mode and carry the
// branch / worktreePath the entry needs.
export const worktreeSetEntryModeV10 = defineRpcContract({
  method: "worktree.setEntryMode",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeSetEntryModeRequestSchema,
  responseSchema: worktreeSetEntryModeResponseSchema,
});

export const workspaceBindingRemoveEntryV10 = defineRpcContract({
  method: "workspaceBinding.removeEntry",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: workspaceBindingRemoveEntryRequestSchema,
  responseSchema: workspaceBindingRemoveEntryResponseSchema,
});

export const worktreeRetrySetupV10 = defineRpcContract({
  method: "worktree.retrySetup",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeRetrySetupRequestSchema,
  responseSchema: worktreeRetrySetupResponseSchema,
});

export const worktreeDeleteV10 = defineRpcContract({
  method: "worktree.delete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeDeleteRequestSchema,
  responseSchema: worktreeDeleteResponseSchema,
});

/**
 * `worktree.delete@1.1` - optional `stopOwners`. Absent/false reproduces
 * today's refuse-on-busy. True asks the host to stop enumerated holders,
 * then delete. Response is unchanged. The typed holder list on a busy
 * refusal rides the `WORKTREE_BUSY` error envelope (`holders`), not this
 * response — old clients keep the prose `message`.
 */
export const worktreeDeleteV11 = defineRpcContract({
  method: "worktree.delete",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeDeleteRequestSchemaV11,
  responseSchema: worktreeDeleteResponseSchema,
});

export const worktreeDeleteUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeDeleteV10,
  typeof worktreeDeleteV11
>({
  from: worktreeDeleteV10.schemaVersion,
  to: worktreeDeleteV11.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    stopOwners: false,
  }),
  upgradeResponse: (response) => response,
});

/**
 * `worktree.delete@1.2` - optional `expectedHoldersRevision`. Absent
 * reproduces @1.1 (stop whatever the fresh inventory finds). Present
 * with `stopOwners: true` is a digest-equality compare before teardown.
 */
export const worktreeDeleteV12 = defineRpcContract({
  method: "worktree.delete",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: worktreeDeleteRequestSchemaV12,
  responseSchema: worktreeDeleteResponseSchema,
});

export const worktreeDeleteUpgradeV11ToV12 = defineUpgradePath<
  typeof worktreeDeleteV11,
  typeof worktreeDeleteV12
>({
  from: worktreeDeleteV11.schemaVersion,
  to: worktreeDeleteV12.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    expectedHoldersRevision: undefined,
  }),
  upgradeResponse: (response) => response,
});

/**
 * Brand-new v1.0 method (not part of `RELEASED_FLOOR_METHOD_NAMES`),
 * registered with `degrade: { kind: "unsupported" }`: an old host simply
 * lacks it, and callers get per-call upgrade guidance instead of a fatal
 * handshake mismatch. Old clients never call it.
 */
export const worktreeListHoldersV10 = defineRpcContract({
  method: "worktree.listHolders",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListHoldersRequestSchema,
  responseSchema: worktreeListHoldersResponseSchema,
});

/**
 * `worktree.listHolders@1.1` - response-only minor: `chat-turn` holders may
 * carry `chatTier`. Request identical. A `@1.0` client reparses through its
 * frozen V1 holder object, which strips the key.
 */
export const worktreeListHoldersV11 = defineRpcContract({
  method: "worktree.listHolders",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeListHoldersRequestSchemaV11,
  responseSchema: worktreeListHoldersResponseSchemaV11,
});

export const worktreeListHoldersUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeListHoldersV10,
  typeof worktreeListHoldersV11
>({
  from: worktreeListHoldersV10.schemaVersion,
  to: worktreeListHoldersV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Host-wide worktree surface for Settings ▸ Worktrees. `listAllForHost`
// is a disk walk of `~/.traycer/worktrees/` (surfaces orphans);
// `deleteByPath` is path-keyed and resolves the main repo from the worktree
// path itself, so it works without an epic/workspace context.
export const worktreeListAllForHostV10 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListAllForHostRequestSchema,
  responseSchema: worktreeListAllForHostResponseSchema,
});

// v1.1 adds caller-bounded pagination (`cursor`, `limit`, `nextCursor`), the
// staleness signals (`includeActivity` request flag; per-entry `lastActivityAt`,
// `owners`, `branchStatus`, `createdAt`) the housekeeping skill and Settings ▸
// Worktrees tab consume, plus the `activityPaths` request field for per-viewport
// lazy enrichment (enrich only the requested rows, no matter `includeActivity`).
// Folded onto this existing method - never a new method name - so the wire
// method-set stays identical to v1.0.0; see `worktreeListByWorkspacePathsV11`
// and the RPC backward-compat decision log.
export const worktreeListAllForHostV11 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV11,
  responseSchema: worktreeListAllForHostResponseSchemaV11,
});

// v1.2 adds `submodules[].atPinnedCommit`, a positive proof that the submodule
// branch/tip equals the superproject's pinned gitlink. Request shape is
// identical to v1.1.
export const worktreeListAllForHostV12 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV12,
  responseSchema: worktreeListAllForHostResponseSchemaV12,
});

// Additive upgrade from v1.0: an older peer neither asks for activity nor
// carries pagination posture or the enriched fields, so the request defaults
// `includeActivity: false`, `activityPaths: null` (whole-list mode, no
// per-viewport selection), `cursor: null`, and `limit: null`. Each response
// entry defaults empty `owners` / `null` timestamps & `branchStatus`, plus the
// merge-provenance fields (PR bundle and `submodules`) default to their absent
// shape (`null` / `false` / `[]`), and `nextCursor: null` marks the upgraded
// full-list response exhausted. The
// newer side runs this when bridging a v1.0 peer up to canonical (host: inbound
// v1.0 request; client: inbound v1.0 response).
export const worktreeListAllForHostUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeListAllForHostV10,
  typeof worktreeListAllForHostV11
>({
  from: worktreeListAllForHostV10.schemaVersion,
  to: worktreeListAllForHostV11.schemaVersion,
  upgradeRequest: () => ({
    includeActivity: false,
    activityPaths: null,
    cursor: null,
    limit: null,
  }),
  upgradeResponse: (response) => ({
    worktrees: response.worktrees.map((entry) => ({
      ...entry,
      lastActivityAt: null,
      owners: [],
      branchStatus: null,
      createdAt: null,
      prState: null,
      prNumber: null,
      prUrl: null,
      mergedHeadShaMatches: false,
      submodules: [],
      atBaseCommit: false,
    })),
    nextCursor: null,
  }),
});

export const worktreeListAllForHostUpgradeV11ToV12 = defineUpgradePath<
  typeof worktreeListAllForHostV11,
  typeof worktreeListAllForHostV12
>({
  from: worktreeListAllForHostV11.schemaVersion,
  to: worktreeListAllForHostV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    worktrees: response.worktrees.map((entry) => ({
      ...entry,
      submodules: entry.submodules.map((fact) => ({
        ...fact,
        atPinnedCommit: false,
        unmergedCommitCount: null,
        unmergedCommitSubjects: null,
      })),
    })),
    nextCursor: response.nextCursor,
  }),
});

// v1.3 adds `forceRefresh`, the manual-refresh escape hatch over the
// minutes-scale TTL cache `WorktreeService` now serves the disk-truth
// enumeration + per-worktree status from. Response shape is identical to
// v1.2.
export const worktreeListAllForHostV13 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV13,
  responseSchema: worktreeListAllForHostResponseSchemaV13,
});

// Additive upgrade from v1.2: an older peer never asks for a forced
// recompute, so the request defaults `forceRefresh: false` (cached-read
// behavior, unchanged from what v1.2 always did). The response is passed
// through unchanged.
export const worktreeListAllForHostUpgradeV12ToV13 = defineUpgradePath<
  typeof worktreeListAllForHostV12,
  typeof worktreeListAllForHostV13
>({
  from: worktreeListAllForHostV12.schemaVersion,
  to: worktreeListAllForHostV13.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    forceRefresh: false,
  }),
  upgradeResponse: (response) => response,
});

// v1.4 adds per-row `resolvedAt`, allowing clients to distinguish a
// schema-safe unresolved fallback from facts the host has actually derived.
export const worktreeListAllForHostV14 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV14,
  responseSchema: worktreeListAllForHostResponseSchemaV14,
});

// A v1.3 host predates `resolvedAt` and never emits one, so its rows bridge to
// the resolved sentinel (NOT `null`): stamping `null` would strand every
// worktree in the settings panel as perpetually "checking" - non-selectable,
// non-deletable, no enrichment ever accepted by the staleness merge. Every row
// from the legacy host shares the same sentinel, so that merge's timestamp
// comparison degrades to a no-op accept. See LEGACY_HOST_RESOLVED_AT.
export const worktreeListAllForHostUpgradeV13ToV14 = defineUpgradePath<
  typeof worktreeListAllForHostV13,
  typeof worktreeListAllForHostV14
>({
  from: worktreeListAllForHostV13.schemaVersion,
  to: worktreeListAllForHostV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    worktrees: response.worktrees.map((worktree) => ({
      ...worktree,
      resolvedAt: LEGACY_HOST_RESOLVED_AT,
    })),
  }),
});

// v1.5 adds the same `presence` fact to the host-wide worktree listing. The two
// methods deliberately DIVERGE on the minor that carries it: this one shipped
// 1.4, so `presence` had to open a new 1.5, while
// `worktree.listByWorkspacePaths` never shipped its 1.4 and absorbed `presence`
// into that still-mutable minor instead. Do not "re-pair" them by reopening a
// `listByWorkspacePaths@1.5` - the fact rides `@1.4` there. What stays true is
// the upgrade semantics: a v1.4 host's rows were already authoritative and
// therefore upgrade as present.
export const worktreeListAllForHostV15 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV15,
  responseSchema: worktreeListAllForHostResponseSchemaV15,
});

export const worktreeListAllForHostUpgradeV14ToV15 = defineUpgradePath<
  typeof worktreeListAllForHostV14,
  typeof worktreeListAllForHostV15
>({
  from: worktreeListAllForHostV14.schemaVersion,
  to: worktreeListAllForHostV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    worktrees: response.worktrees.map((worktree) => ({
      ...worktree,
      presence: "present" as const,
    })),
  }),
});

export const worktreeListAllForHostV16 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV16,
  responseSchema: worktreeListAllForHostResponseSchemaV16,
});

export const worktreeListAllForHostUpgradeV15ToV16 = defineUpgradePath<
  typeof worktreeListAllForHostV15,
  typeof worktreeListAllForHostV16
>({
  from: worktreeListAllForHostV15.schemaVersion,
  to: worktreeListAllForHostV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    worktrees: response.worktrees.map((worktree) => ({
      ...worktree,
      gitUnreadable: false,
    })),
  }),
});

// v1.7 changes no field. It negotiates the MEANING of `lastActivityAt`: on
// this minor the host derives it as `max(birthtime, HEAD reflog, durable
// worktree activity)` - the same authoritative age automatic cleanup applies
// its inactivity cutoff to - instead of the v1.1 formula that mixed in a
// binding row's `updatedAt`. Settings and cleanup history would otherwise show
// two different inactivity ages for one worktree, and no field on the wire
// distinguishes the two formulas. Shapes are aliased to v1.6, so the released
// line and this one are the same frozen structure by construction.
export const worktreeListAllForHostV17 = defineRpcContract({
  method: "worktree.listAllForHost",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: worktreeListAllForHostRequestSchemaV17,
  responseSchema: worktreeListAllForHostResponseSchemaV17,
});

// Identity on both legs: a v1.6 host's rows are already well-formed v1.7 rows.
// Bridging cannot RECOMPUTE `lastActivityAt` - the older host never derived the
// authoritative value and the client has none of the inputs - so a v1.6 peer's
// rows keep the v1.6 meaning. That is the whole reason the semantics ride a
// negotiated minor rather than a field a client could mistake for authoritative.
export const worktreeListAllForHostUpgradeV16ToV17 = defineUpgradePath<
  typeof worktreeListAllForHostV16,
  typeof worktreeListAllForHostV17
>({
  from: worktreeListAllForHostV16.schemaVersion,
  to: worktreeListAllForHostV17.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `worktree.getAutoCleanupPolicy@1.0` / `worktree.setAutoCleanupPolicy@1.0` -
 * the per-host automatic-cleanup setting. Brand-new methods added long after
 * the released floor was frozen, so both ride the optional-capabilities channel
 * with `degrade: { kind: "unsupported" }`.
 *
 * There is deliberately NO fallback degrade target. A host that lacks these
 * methods cannot clean up worktrees on a schedule at all, and the only
 * client-side "fallback" would be the GUI running its own timer - which would
 * delete worktrees with the renderer's authority, without the host's freshness
 * proof, and only while a window happens to be open. The correct degradation is
 * an unavailable control.
 */
export const worktreeGetAutoCleanupPolicyV10 = defineRpcContract({
  method: "worktree.getAutoCleanupPolicy",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeGetAutoCleanupPolicyRequestSchema,
  responseSchema: worktreeAutoCleanupPolicyStateSchemaV10,
});

// `@1.1` adds the policy's `scope`. A `@1.0` host only removes proven-safe
// worktrees, which is what `proven` names.
export const worktreeGetAutoCleanupPolicyV11 = defineRpcContract({
  method: "worktree.getAutoCleanupPolicy",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeGetAutoCleanupPolicyRequestSchema,
  responseSchema: worktreeGetAutoCleanupPolicyResponseSchema,
});
export const worktreeGetAutoCleanupPolicyUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeGetAutoCleanupPolicyV10,
  typeof worktreeGetAutoCleanupPolicyV11
>({
  from: worktreeGetAutoCleanupPolicyV10.schemaVersion,
  to: worktreeGetAutoCleanupPolicyV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, scope: "proven" }),
});

export const worktreeSetAutoCleanupPolicyV10 = defineRpcContract({
  method: "worktree.setAutoCleanupPolicy",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeSetAutoCleanupPolicyRequestSchemaV10,
  responseSchema: worktreeAutoCleanupPolicyStateSchemaV10,
});

// `@1.1` adds `scope` to the write and its answer. A `@1.0` client's screen
// promises proven-safe removals only, so its write saves `proven`.
export const worktreeSetAutoCleanupPolicyV11 = defineRpcContract({
  method: "worktree.setAutoCleanupPolicy",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeSetAutoCleanupPolicyRequestSchema,
  responseSchema: worktreeSetAutoCleanupPolicyResponseSchema,
});
export const worktreeSetAutoCleanupPolicyUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeSetAutoCleanupPolicyV10,
  typeof worktreeSetAutoCleanupPolicyV11
>({
  from: worktreeSetAutoCleanupPolicyV10.schemaVersion,
  to: worktreeSetAutoCleanupPolicyV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, scope: "proven" }),
  upgradeResponse: (response) => ({ ...response, scope: "proven" }),
});

/**
 * `worktree.listAutoCleanupRuns@1.0` / `worktree.getAutoCleanupRun@1.0` -
 * cursor-paged cleanup history and one run's target detail, read from the
 * selected host's local store. Same optional-capability posture as the policy
 * pair: an older host has no history to show, and a client must render that as
 * "unavailable", never as "no cleanups happened".
 */
export const worktreeListAutoCleanupRunsV10 = defineRpcContract({
  method: "worktree.listAutoCleanupRuns",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListAutoCleanupRunsRequestSchema,
  responseSchema: worktreeListAutoCleanupRunsResponseSchema,
});

export const worktreeGetAutoCleanupRunV10 = defineRpcContract({
  method: "worktree.getAutoCleanupRun",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeGetAutoCleanupRunRequestSchema,
  responseSchema: worktreeGetAutoCleanupRunResponseSchemaV10,
});

// `@1.1` lets a target's `tierAtSelection` be `review`.
export const worktreeGetAutoCleanupRunV11 = defineRpcContract({
  method: "worktree.getAutoCleanupRun",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeGetAutoCleanupRunRequestSchema,
  responseSchema: worktreeGetAutoCleanupRunResponseSchema,
});
export const worktreeGetAutoCleanupRunUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeGetAutoCleanupRunV10,
  typeof worktreeGetAutoCleanupRunV11
>({
  from: worktreeGetAutoCleanupRunV10.schemaVersion,
  to: worktreeGetAutoCleanupRunV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const worktreeSetRepoScriptsV10 = defineRpcContract({
  method: "worktree.setRepoScripts",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeSetRepoScriptsRequestSchemaV10,
  responseSchema: worktreeSetRepoScriptsResponseSchemaV10,
});

// `@1.1` adds the optional `requireWorktreeRoot`. A host must not advertise it
// before it checks the field: the app relies on the minor to protect a save.
export const worktreeSetRepoScriptsV11 = defineRpcContract({
  method: "worktree.setRepoScripts",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeSetRepoScriptsRequestSchemaV11,
  responseSchema: worktreeSetRepoScriptsResponseSchemaV10,
});
export const worktreeSetRepoScriptsUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeSetRepoScriptsV10,
  typeof worktreeSetRepoScriptsV11
>({
  from: worktreeSetRepoScriptsV10.schemaVersion,
  to: worktreeSetRepoScriptsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `@1.2` adds the optional `openedWith` and the answer's `reason`.
export const worktreeSetRepoScriptsV12 = defineRpcContract({
  method: "worktree.setRepoScripts",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: worktreeSetRepoScriptsRequestSchema,
  responseSchema: worktreeSetRepoScriptsResponseSchema,
});
export const worktreeSetRepoScriptsUpgradeV11ToV12 = defineUpgradePath<
  typeof worktreeSetRepoScriptsV11,
  typeof worktreeSetRepoScriptsV12
>({
  from: worktreeSetRepoScriptsV11.schemaVersion,
  to: worktreeSetRepoScriptsV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// `worktree.setRepoBranchPrefix@1.0` - a brand-new method (not a version bump
// of an existing one: there is no floor method this naturally extends), added
// AFTER the released floor was frozen. Registered with
// `degrade: { kind: "unsupported" }` in the version table below, so it rides
// the optional-capabilities channel rather than the floor: an old host that
// predates it negotiates the method away (the GUI gates the affordance with
// `useHostSupportsMethod`) instead of failing the whole `/rpc` handshake -
// the exact failure class `released-surface-compat.test.ts` guards against.
export const worktreeSetRepoBranchPrefixV10 = defineRpcContract({
  method: "worktree.setRepoBranchPrefix",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeSetRepoBranchPrefixRequestSchema,
  responseSchema: worktreeSetRepoBranchPrefixResponseSchema,
});

// `worktree.getBinding@1.0` - owner-scoped binding read used by GUI surfaces
// that do not subscribe to a chat (TUI-agent toolbar). Returns `null`
// when the orchestrator has no row yet so the chip can render "not selected"
// without a special-case error path.
export const worktreeGetBindingV10 = defineRpcContract({
  method: "worktree.getBinding",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeGetBindingRequestSchema,
  responseSchema: worktreeGetBindingResponseSchema,
});

// `providers.*@1.0` - per-device provider CLI resolution. Lists each
// provider's resolved binary path + version, lets the user override the
// binary per provider, and previews a candidate-path version without
// committing it. Schemas live in `protocol/host/provider-schemas.ts`.
// By default `providers.list` returns every provider. v1.0 is frozen without the
// ACP GUI harness providers, v2.0 carries them, and the v2→v1 bridge drops them
// for v1.0 clients.
export const providersListV10 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersListRequestSchemaBeforeV70,
  responseSchema: providersListResponseSchemaV10,
});

export const providersListV20 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersListRequestSchemaBeforeV70,
  responseSchema: providersListResponseSchemaV20,
});

function unsupportedProviderStateDowngrade(
  providerId: ProviderCliState["providerId"],
): DowngradeResult<never> {
  return {
    ok: false,
    error: {
      code: "DOWNGRADE_UNSUPPORTED",
      message: `Provider ${providerId} is not available in providers.*@1.0`,
    },
  };
}

// `DowngradableToV10ProviderState` (imported) accepts either the live (latest)
// state or the frozen v2.0 state - see `downgradeProviderCliStateToV10`'s
// comment, which owns the shape. `providersListDowngradeV2ToV1` downgrades from
// v2.0 (already `profiles`-free); every other caller downgrades from the live
// state.
function downgradeProviderStateForV10(
  state: DowngradableToV10ProviderState,
): DowngradeResult<ProviderCliStateV10> {
  const downgraded = downgradeProviderCliStateToV10(state);
  if (downgraded === null) {
    return unsupportedProviderStateDowngrade(state.providerId);
  }
  return { ok: true, value: downgraded };
}

function downgradeProviderStateListForV10(
  states: readonly DowngradableToV10ProviderState[],
): ProviderCliStateV10[] {
  return states.flatMap((state) => {
    const downgraded = downgradeProviderCliStateToV10(state);
    return downgraded === null ? [] : [downgraded];
  });
}

// Upgrades a v1.0 state to the frozen major-2 mutation-response shape -
// shared by every provider.* state-echo mutation's v1.0 -> v2.0 bridge
// (`providers.list` freezes its own v2.0 shape and upgrades via
// `upgradeProviderCliStateV10ToV20` inline below instead). Like the v1.0
// host itself, the frozen 2.0 shape predates `profiles`; each method's
// 2.0 -> 2.1 upgrade fills `profiles: []` for the caller's canonical.
function upgradeProviderStateFromV10(
  state: ProviderCliStateV10,
): ProviderMutationCliStateV20 {
  return upgradeProviderCliStateV10ToMutationV20(state);
}

// Applied where `providers.list`'s pre-v4.0 line upgrades to the live shape,
// alongside the existing `profiles: []` fill. An old host predates the
// provider pack registry entirely, so it has no managed-install lifecycle, no
// other-session version-visibility signal, and no Phase-2 advisory to report -
// "nothing to show" is the honest projection, matching how `profiles: []`
// reads "old host never had this feature."
//
// `providers.list` is the ONLY carrier: the provider.* mutation echoes are
// pinned to the frozen `providerMutationCliStateSchemaV21`, which does not
// model these fields at all (a state echo cannot change what is installed -
// see that schema's comment), so their 2.0 -> 2.1 upgrades must not fill
// them.
const PROVIDER_LIVE_FIELDS_PRE_REGISTRY = {
  managedInstallState: null,
  versionVisibility: null,
  advisory: null,
} as const;

// Fills the code-paste capability slot a frozen pre-`codePaste` state (v1.0,
// v2.0, v3.0) never carries - same "old host never had this feature"
// semantics as the `profiles: []` fill these upgrade bridges already apply
// to the same state. Every v2.0 -> v2.1 (and v3.0 -> v4.0) response upgrade
// that lifts a frozen state onto the live `ProviderCliState` shape must call
// this alongside its `profiles: []` fill, or the live shape's `codePaste`
// key is silently absent on the wire (`upgradeResponseToVersion` chains
// these callbacks by cast, with no re-parse step to apply `.catch(null)`).
function upgradeLoginCapabilityFromV10(
  loginCapability: ProviderLoginCapabilityV10 | null,
): ProviderLoginCapabilityV40 | null {
  return loginCapability === null
    ? null
    : { ...loginCapability, codePaste: null };
}

// Fills the terminal-login capability slot a frozen V40-shaped state (the
// v4.0/v5.0/v6.0 list lines and every @2.1 mutation echo) never carries -
// same "old host never had this feature" semantics as the `codePaste` fill
// above, one line later. `terminalLogin` ships with the v7.0 line, so a v6.0
// host either predates it or never reported it, and "sign in from a terminal
// is not offered" is the honest projection.
//
// Filling this MATTERS on the client, not just for type completeness: a
// client decodes an old host's payload through the negotiated FROZEN schema,
// so the live `.catch(null)` never runs and the key comes out of the DECODE
// absent. This bridge is what turns that into `null` before any GUI code sees
// it, on the only hop that lands on the live shape. GUI gates still spell
// their check `!== null && !== undefined`, but for their own reason - a
// provider whose whole `loginCapability` is null makes the optional chain
// yield `undefined` - not because an old host's payload reaches them with the
// key missing. It does not.
//
// The return type is `ProviderLoginCapabilityV70`, NOT the live capability,
// and that is not a tidy-up: this helper's only hop lands on
// `providersListResponseSchemaV70Preimage`, whose capability leaf is the
// hand-frozen four-key v7.0 snapshot. It could be annotated live only while
// `providerCliStateBaseShapeV70` still pointed at the live schema, which made
// the two types the same object. Pinning that base shape for `remoteSafe`
// separated them, and the honest type is the one the target actually models -
// filling a fifth key here would be dropped by that target anyway (these
// callbacks are chained BY CAST, with no re-parse to apply `.catch(null)`).
function upgradeLoginCapabilityFromV40(
  loginCapability: ProviderLoginCapabilityV40 | null,
): ProviderLoginCapabilityV70 | null {
  return loginCapability === null
    ? null
    : { ...loginCapability, terminalLogin: null };
}

// Fills the login-capability markers that a frozen pre-9.2 state never
// carries - the third and fourth repetitions of the same "old host never had
// this feature" fill, after `codePaste` and `terminalLogin` above.
//
// One function for both because they ride the same line and the same hop, not
// because they mean related things: `remoteSafe` is "this flow needs no
// loopback callback on the host" and `selfOpensBrowser` is "the child opens a
// browser itself". Kimi is the only provider that is both, which is the
// concrete reason they are two keys.
//
// The two keys are NOT filled the same way, because the old line carries a
// sound proxy for one of them and none for the other.
//
// `remoteSafe` gets that proxy: `--device-auth` in the legacy `oauthArgs`
// means the flow prints a device code instead of listening on a loopback
// callback, which is exactly what remote-safety asks about. It is also the
// literal predicate the GUI used to evaluate itself before this marker
// existed, so projecting it here reproduces an old host's previous behaviour
// key for key. Dropping it to `null` instead would REGRESS those hosts: a
// signed-out user on a remote pre-9.2 host would lose in-app Codex recovery
// and be told to use a local host, for a flow that has always worked. A
// compatibility bridge exists to carry old behaviour forward, not to withhold
// it - and the honest projection of "this old host ran a device-auth flow" is
// `remoteSafe`, not silence. Anything without that flag stays `null` and
// fail-closed, so the widening is bounded by the legacy signal.
//
// `selfOpensBrowser` has no such proxy - `--device-auth` says nothing about
// whether the child opens a browser, which is the whole reason these are two
// keys rather than one - so it stays `null`. That is also its safe direction:
// a null `selfOpensBrowser` makes the GUI open the browser itself, which costs
// a duplicate tab at worst and never strands a user at a waiting step with
// nothing opened.
//
// This sits on the 9.1 -> 9.2 hop and NOT on the v8 -> v9 one, even though the
// older lines are equally marker-less. Every peer below 9.2 is upgraded along
// the chain, so an 8.0 host's payload reaches this fill by passing through
// 9.0 and 9.1 first - one fill covers them all, and putting a second copy on
// the earlier hop would be filling a key those target shapes do not model.
//
// Filling them MATTERS on the client, not just for type completeness - the same
// argument `upgradeLoginCapabilityFromV40` spells out one function up. A client
// decodes an old host's payload through the NEGOTIATED FROZEN schema, so the
// live `.catch(null)` never runs and the keys come out of the decode absent;
// this bridge is what turns that into a real value before any GUI code sees
// it. A test that exercises only the live schema passes while that bug ships.
function upgradeLoginCapabilityFromV91(
  loginCapability: ProviderLoginCapabilityV70 | null,
): ProviderLoginCapability | null {
  if (loginCapability === null) return null;
  const legacyDeviceAuth =
    loginCapability.oauthArgs !== null &&
    loginCapability.oauthArgs.includes("--device-auth");
  return {
    ...loginCapability,
    remoteSafe: legacyDeviceAuth ? {} : null,
    selfOpensBrowser: null,
  };
}
function downgradeProviderRequestForV10<T>(
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false };
  },
  request: {
    readonly providerId: ProviderCliState["providerId"];
    readonly [key: string]: unknown;
  },
): DowngradeResult<T> {
  const parsed = schema.safeParse(request);
  if (!parsed.success)
    return unsupportedProviderStateDowngrade(request.providerId);
  return { ok: true, value: parsed.data };
}

export const providersListUpgradeV1ToV2 = defineUpgradePath<
  typeof providersListV10,
  typeof providersListV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    providers: response.providers.map(upgradeProviderCliStateV10ToV20),
  }),
});

export const providersListDowngradeV2ToV1 = defineDowngradePath<
  typeof providersListV20,
  typeof providersListV10
>({
  from: { major: 2, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

export const providersListV30 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 3, minor: 0 } as const,
  requestSchema: providersListRequestSchemaBeforeV70,
  responseSchema: providersListResponseSchemaV30,
});

export const providersListUpgradeV2ToV3 = defineUpgradePath<
  typeof providersListV20,
  typeof providersListV30
>({
  from: { major: 2, minor: 0 },
  to: { major: 3, minor: 0 },
  // A v2.0 response without Amp is a valid v3.0 response, and the request
  // shape is identical - both upgrades are identity. (`profiles` belongs to
  // the v4.0 line; the v3→v4 upgrade below fills it.)
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListDowngradeV3ToV2 = defineDowngradePath<
  typeof providersListV30,
  typeof providersListV20
>({
  from: { major: 3, minor: 0 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(response.providers),
    }),
  }),
});

export const providersListDowngradeV3ToV1 = defineDowngradePath<
  typeof providersListV30,
  typeof providersListV10
>({
  from: { major: 3, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

// v4.0 adds `profiles` (multi-profile management), `nativeCapabilities` (per-
// provider MCP/plugins/skills facts), Devin/Pi, and folds native list/discover
// onto optional `native` request/response fields. A genuine major: v3.0
// predates `profiles` entirely (it never reached a released host on that
// line - see `providerCliStateBaseShapeV30`'s comment), so growing the
// response with a new non-optional-shaped field is a breaking change per
// `assertSchemaCompatibility`, not something a minor bump can carry.
export const providersListV40 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 4, minor: 0 } as const,
  // Frozen: `cli-v1.1.4` shipped this line, and `host-v1.1.10` re-froze it
  // without `native`. It pointed at the live request schema until then, which
  // is how the native list/discover carrier grew three already-released
  // request lines at once - the response side of this same method was frozen
  // per line for the identical reason (see `providersListV50`/`V60`).
  requestSchema: providersListRequestSchemaBeforeV70,
  responseSchema: providersListResponseSchemaV40,
});

export const providersListUpgradeV3ToV4 = defineUpgradePath<
  typeof providersListV30,
  typeof providersListV40
>({
  from: { major: 3, minor: 0 },
  to: { major: 4, minor: 0 },
  // The request shape is identical - the request upgrade is identity. The
  // response gains `profiles`, which ships with the v4.0 line: every host on
  // the v3.0 line (and below) predates it, so its providers upgrade to
  // `profiles: []` (same "old host never had this feature" semantics as the
  // v1.0 -> v2.0 `availabilityPending` fill above). Devin/Pi absence needs no
  // transform - a v3.0 provider set is a valid v4.0 subset.
  //
  // The provider-pack-registry fields are deliberately NOT filled here. This
  // bridge's target, `providersListResponseSchemaV40`, is frozen and does not
  // model them, so a fill here is discarded - they are filled on the
  // v6.0 -> v7.0 hop instead, the first hop whose target models them. (That
  // fill has moved twice as each line was frozen in turn: v3->v4, then v5->v6,
  // now v6->v7. Exactly ONE bridge targets the live shape at any time - the
  // one into the head line, today v7->v8 - and every other target is a frozen
  // schema. So "the target is the live shape" identifies the head hop, never a
  // reason a fill lands on a middle hop.)
  //
  // The request upgrade is identity: v3.0 and v4.0 are both pinned to
  // `providersListRequestSchemaBeforeV70`. `native` rides v7.0 alone and is
  // filled on the v6.0 -> v7.0 hop, the first bridge whose target models it.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    providers: response.providers.map((provider) => ({
      ...provider,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(provider.loginCapability),
    })),
  }),
});

export const providersListDowngradeV4ToV3 = defineDowngradePath<
  typeof providersListV40,
  typeof providersListV30
>({
  from: { major: 4, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(response.providers),
    }),
  }),
});

export const providersListDowngradeV4ToV2 = defineDowngradePath<
  typeof providersListV40,
  typeof providersListV20
>({
  from: { major: 4, minor: 0 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(response.providers),
    }),
  }),
});

export const providersListDowngradeV4ToV1 = defineDowngradePath<
  typeof providersListV40,
  typeof providersListV10
>({
  from: { major: 4, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

export const providersListV50 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 5, minor: 0 } as const,
  // Frozen without `native` for the same reason as the v4.0 line above:
  // `host-v1.1.10` shipped this request shape.
  requestSchema: providersListRequestSchemaBeforeV70,
  // Frozen: `cli-v1.1.8` shipped this line, so it must serve the v5.0 id set
  // rather than the live one. Before that release it pointed at the canonical
  // schema, which is exactly how `omp` first tried to ride v5.0.
  responseSchema: providersListResponseSchemaV50,
});

export const providersListV60 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 6, minor: 0 } as const,
  // Frozen without `native` for the same reason as the v4.0 line above:
  // `host-v1.1.10` shipped this request shape.
  requestSchema: providersListRequestSchemaBeforeV70,
  // Frozen: `cli-v1.1.9` shipped this line. It pointed at the canonical schema
  // until then, which is how the provider-pack-registry fields grew an
  // already-released version - the same way `omp` first tried to ride v5.0.
  responseSchema: providersListResponseSchemaV60,
});

// v7.0 carries the per-pack managed-version manager:
// `packId`, `managedVersions`, `managedVersionsUnavailable`, `nextRunBinary`,
// and a `version` on `managedInstallState`'s non-`absent` arms. Those fields
// opened a v8.0 while v7.0 was still unreleased; both lines were tree-only, so
// the release collapsed them back into one rather than negotiating a major that
// no peer had ever seen. The v8.0 line's schemas, bridges and tests are what
// this line now is - only its number changed.
//
// This line originally pointed at the CANONICAL schemas, which is what "head"
// meant here:
// exactly one line tracks live at any time, and an UNRELEASED line widens in
// place instead of minting a new major for every field (see
// `providersSetEnabledRequestSchemaV21`). The defect the v4.0/v5.0/v6.0 freezes
// fixed was never "a line points at live", it was "a line that has STOPPED
// being the head still points at live".
//
// So the rule to carry forward is unchanged: FREEZE LINE N WHEN LINE N+1 OPENS,
// or before N ships, whichever comes first. The pre-ship half of that is
// mechanized - `__tests__/__fixtures__/frozen-catalog-lines.ts` pins this
// line's ENTIRE serialized shape, so any growth of the live schemas (or of any
// sub-schema they reach) fails `frozen-catalog-lines.test.ts` in a plain
// `bun run test`, with no tags to resolve. When it fails, do not regenerate to
// green: hand-freeze THIS line, then open v8.0 against the live shape, and
// only then let the new field land.
//
// Mind which line the freeze names. A `VN0` schema is the shape line N.0
// SERIALIZES - that is what `providerIdSchemaV40` / `V50` / `V60` each are. The
// line that stops being head when v8.0 opens is v7.0, so the freeze that has to
// be taken is a v7.0 one and takes `V70` names. `V80` names belong to the new
// head, which keeps pointing at the canonical schemas; freezing under `V80`
// would leave v7.0 bound to a schema that keeps moving.
//
// The response-side `V70` names are FREE for that freeze. They were occupied
// until this line's pre-image was renamed out of the way: the
// `*V70Preimage` exports (`providersListResponseSchemaV70Preimage`,
// `providerCliStateSchemaV70Preimage` and the leaves they reach) are the shape
// this line had BEFORE the version-manager fields arrived, back when those
// fields sat on a v8.0 above it. No peer ever negotiated that shape and no
// contract binds it.
//
// It is not dead code, so do not delete it to make room: the v6 -> v7 bridge's
// FIRST pass re-parses every row through it before the version-manager fill
// lands on top (see `upgradeProviderCliStateListToV70Preimage` below), and the
// provider compat suites share it as their v7-era shape. Take the real v7.0
// freeze under the `V70` names and leave the pre-image beside it - do not add a
// third naming scheme.
//
// The REQUEST side needs no such work. The collapse moved only the response, so
// `providersListRequestSchemaV70` still equals what v7.0 serializes and is
// already the real freeze; `providersListRequestSchemaBeforeV70` covers
// v1.0-v6.0. Only the response ever diverged.
// THE FREEZE DESCRIBED ABOVE HAS NOW BEEN TAKEN, one line earlier than that
// text anticipates and for a reason it explicitly discounts. Read both.
//
// A v7.1 opened for the auth-aware enablement fields (`enablementMode`,
// `enablementSource` on `providerCliStateBaseShape`), so v7.0 stopped being the
// head and is pinned to `providersListResponseSchemaV70` - the real v7.0
// freeze, taken under the `V70` names reserved for it above, sitting beside the
// untouched `*V70Preimage` shapes exactly as instructed. THE FREEZE STANDS; the
// 7.1 line above it does not. Those two fields were that minor's entire delta,
// and they were removed with the tri-state enablement model before any tag
// shipped them, which left an empty minor - so v8.0 upgrades straight from
// v7.0. The v7.0 pin is unaffected: it is what the rc peers negotiate, whatever
// sits above it.
//
// The head-line note above says an UNRELEASED line widens in place, and by
// `scripts/compat/support-floor.json` (`includeReleaseCandidates: false`) v7.0
// is formally unreleased. That is a compat-FLOOR policy - it decides which tags
// CI must stay compatible with - not evidence that no peer speaks 7.0.
// `cli-v1.2.0-rc.1` / `host-v1.2.0-rc.1` (2026-08-19) ship it. Widening in
// place would leave two different shapes negotiating as "7.0", which the
// handshake cannot distinguish and these strict-parsing schemas cannot absorb:
// an rc peer that negotiated 7.0 and is handed 7.1 keys can reject the response
// outright. That is the failure class `frozen-catalog-lines.test.ts`'s "do not
// regenerate to green" exists to stop, so the fixture was NOT regenerated over
// this line - v7.0's row now names the frozen schema and dumps identically.
//
// Profile eligibility then opened v8.0, which is a real major (the response
// grows a per-profile `enabled` a v7 peer must not silently ignore) and is now
// the sole live response line. v7.0 is the last frozen line under it.
export const providersListV70 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 7, minor: 0 } as const,
  // The REQUEST is deliberately still the live schema: the freeze moved only
  // the response, and `providersListRequestSchemaV70` remains the hand-copy
  // that `provider-schemas-v70-pins.test.ts` holds equal to it. A request field
  // added to the live schema would still reach this line - unchanged from
  // before, and still the part to watch.
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV70,
});

export const providersListV80 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 8, minor: 0 } as const,
  requestSchema: providersListRequestSchema,
  // Frozen: `cli-v1.3.0` / `host-v1.3.0` shipped this line. It bound the live
  // schema while it was the unreleased head, which is how `antigravity` and
  // `profiles[].apiKey` both reached a wire already in the field. v9.0 is the
  // head line now.
  responseSchema: providersListResponseSchemaV80,
});

export const providersListV90 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 9, minor: 0 } as const,
  requestSchema: providersListRequestSchema,
  // Frozen at the pre-`autoJudge` provider state when 9.1 opened, exactly as
  // 8.0 froze when 9.0 opened. See `providersListResponseSchemaV90`.
  responseSchema: providersListResponseSchemaV90,
});

export const providersListUpgradeV80ToV90 = defineUpgradePath<
  typeof providersListV80,
  typeof providersListV90
>({
  from: { major: 8, minor: 0 },
  to: { major: 9, minor: 0 },
  // Request shape is identical. `apiKey` is deliberately NOT filled: it is
  // `.optional()` precisely so "this host has no per-profile key method" stays
  // distinguishable from a concrete state, and a v8.0 host IS such a host.
  upgradeRequest: (request) => request,
  // The response IS identity. 9.0 is pinned to the four-key
  // `providerLoginCapabilitySchemaV70` exactly as 7.0 and 8.0 are, so this
  // target does not model the login-capability markers and a fill here would
  // be silently dropped. They are filled on the 9.1 -> 9.2 hop, the first
  // whose target models them, and an 8.0 peer reaches that fill by being
  // upgraded along the chain rather than by a second copy of it here.
  //
  // The fill's home MOVES as shapes are re-pointed; re-derive it from which
  // target models the key rather than from an analogy. Filling on the wrong
  // hop is not cosmetic: `upgradeResponseToVersion` chains these callbacks by
  // cast with no re-parse, so a fill onto a frozen target is simply dropped -
  // and a fill that never happens leaves the key genuinely ABSENT in a client
  // that decoded an old host through the frozen schema, where `.catch(null)`
  // never ran.
  upgradeResponse: (response) => response,
});

/**
 * `providers.list@9.1` - publishes the per-provider auto-mode judge.
 *
 * `providers.setAutoJudge` writes the value; nothing read it back, so the
 * Providers > General switch could not show its own stored state after a
 * reload. This is the read half, and `providers.list` is its only possible
 * carrier: the `providers.set*` state ECHOES are pinned to frozen shapes on
 * purpose (`providerMutationCliStateSchemaV21`'s note - "add them to the live
 * `providerCliStateBaseShape` and let `providers.list` publish them"), and an
 * echo cannot answer a question the caller did not just ask anyway.
 *
 * A MINOR, with no `responseGrowthProjectionGated`: `autoJudge` is a new KEY,
 * which a within-major re-parse strips for a 9.0 peer. Only a new ENUM MEMBER
 * needs the emission-gated annotation, which is why
 * `agent.gui.listHarnesses@9.1` carries one and this does not.
 */
export const providersListV91 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 9, minor: 1 } as const,
  requestSchema: providersListRequestSchema,
  // Frozen at the pre-marker capability when 9.2 opened. NOT the live response
  // schema: 9.1 is released, and pointing a released line at a live nested
  // schema is what grew the markers onto it in the first place.
  responseSchema: providersListResponseSchemaV91,
});

export const providersListUpgradeV90ToV91 = defineUpgradePath<
  typeof providersListV90,
  typeof providersListV91
>({
  from: { major: 9, minor: 0 },
  to: { major: 9, minor: 1 },
  upgradeRequest: (request) => request,
  // Nothing to fill: `autoJudge` is optional on 9.1, and a 9.0 host genuinely
  // has no judge preference to report. Absent stays absent, and the reader's
  // `?? "traycer"` supplies the documented default - which is the whole reason
  // the field is `.optional()` rather than defaulted.
  upgradeResponse: (response) => response,
});

/**
 * `providers.list@9.2` - the login-capability markers `remoteSafe` and
 * `selfOpensBrowser`.
 *
 * A MINOR, because both are new KEYS: a within-major re-parse strips an
 * unknown key for a 9.0/9.1 peer, so no `responseGrowthProjectionGated` is
 * needed (that is for a new ENUM MEMBER).
 *
 * This line exists because the markers were first added to 9.1 IN PLACE, and
 * 9.1 was already released - `host-v1.3.2-staging.39.g3a73077` publishes a
 * protocol surface advertising canonical 9.1 with the four-key capability. A
 * client and such a host both negotiate 9.1, and the response decoders skip
 * the parse entirely when the peers agree on the major and the client's minor
 * is not ahead (`clientCanonical.minor <= hostCanonical.minor`), returning the
 * payload BY CAST. So on that pairing no schema and no bridge ever ran, the
 * keys arrived absent, and a reader that trusted the declared type was reading
 * a promise the wire did not keep. Giving the markers their own minor is what
 * makes the client's minor ahead of that host's, which is what puts the
 * payload back through 9.1's schema and then through the fill below.
 */
export const providersListV92 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 9, minor: 2 } as const,
  requestSchema: providersListRequestSchema,
  // Frozen when 10.0 opened: `1.5.0` shipped major 9, so this line serves the
  // twenty-one provider ids those peers negotiate. It bound the live schema
  // while it was the head, which is how Antigravity reached 8.0. See
  // `providerCliStateSchemaV92`.
  responseSchema: providersListResponseSchemaV92,
});

// ── Major 10: the head line, where Command Code rides ──────────────────────
//
// Major 9 froze above because `1.5.0` shipped it. Only the latest v10 line
// binds the live response; the v10 bridges below are the v9 bridges one major up.
export const providersListV100 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 0 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV100Preimage,
});

export const providersListV101 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 1 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV101Preimage,
});

export const providersListV102 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 2 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV102Preimage,
});

export const providersListV103 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 3 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV103Preimage,
});

export const providersListV104 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 4 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV104Preimage,
});

/**
 * `providers.list@10.5` - the envelope's legacy `credentialsManagedInAccount`
 * flag, `scope` and `onHostOnly`, and the row's `nativeSubagents` switch
 * (added while 10.5 was still unreleased, so
 * it widened this line rather than opening 10.6).
 *
 * A MINOR, with no `responseGrowthProjectionGated`: each is a new KEY, which the
 * within-major re-parse strips for an older peer. Its own minor rather than a
 * widening of 10.4, for the reason 9.2 was one: two peers that both negotiate
 * a released line skip the response parse by cast.
 */
export const providersListV105 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 5 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV105Preimage,
});

/**
 * `providers.list@10.6` - the row's `managedLines` (OpenCode's Managed 1.x and
 * Managed 2.x, each with its own install state and version panel) and the
 * selection's `line`.
 *
 * A MINOR with no `responseGrowthProjectionGated`: both are new KEYS, stripped
 * for an older peer by the within-major re-parse, which keeps such a client on
 * its single Managed row. A client at this minor is also what tells the host a
 * plain `{ kind: "bundled" }` selection means Managed 2.x for its new chats.
 */
export const providersListV106 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 6 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV106Preimage,
});

/**
 * `providers.list@10.7` - the row's `chatsFollow`: whether existing chats
 * follow the stored selection's line, because a caller on
 * `providers.setSelection@2.3` saved it. A Managed row is checked in Settings
 * only when it is true.
 *
 * A MINOR with no `responseGrowthProjectionGated`: a new KEY, stripped for an
 * older peer by the within-major re-parse.
 */
export const providersListV107 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 7 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV107Preimage,
});

/**
 * `providers.list@10.8` - the row's native-memory pair: `nativeMemory`,
 * whether the provider's own memory is left as it ships for the sessions
 * Traycer launches, and `nativeMemorySupported`, whether this host can
 * actually enforce that switch for this provider. Settings renders the
 * control only when the second is true, so a provider Traycer cannot drive
 * shows none rather than one that does nothing.
 *
 * A MINOR with no `responseGrowthProjectionGated`: two new KEYS, stripped for
 * an older peer by the within-major re-parse.
 */
export const providersListV108 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 8 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV108Preimage,
});

/** Additive credential bindings, home facts and per-row unreadable projections. */
export const providersListV109 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 9 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV109Preimage,
});
export const providersListUpgradeV108ToV109 = defineUpgradePath<
  typeof providersListV108,
  typeof providersListV109
>({
  from: { major: 10, minor: 8 },
  to: { major: 10, minor: 9 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `providers.list@10.10` - the row's `hiddenModelProviders`: the upstream
 * model providers whose models Traycer's pickers leave out, on the row of a
 * provider with a Model Providers tab.
 *
 * A MINOR with no `responseGrowthProjectionGated`: a new KEY, stripped for an
 * older peer by the within-major re-parse.
 */
export const providersListV1010 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 10 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1010Preimage,
});
export const providersListUpgradeV109ToV1010 = defineUpgradePath<
  typeof providersListV109,
  typeof providersListV1010
>({
  from: { major: 10, minor: 9 },
  to: { major: 10, minor: 10 },
  upgradeRequest: (request) => request,
  // Nothing to fill: a host below 10.10 stores no hidden list, so the key
  // stays absent and the client hides nothing and offers no switch.
  upgradeResponse: (response) => response,
});

/**
 * `providers.list@10.11`: new keys only, stripped for an older peer by the re-parse
 * through the frozen 10.10 projection and envelope, so no `responseGrowthProjectionGated`.
 */
export const providersListV1011 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 11 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1011Preimage,
});
export const providersListUpgradeV1010ToV1011 = defineUpgradePath<
  typeof providersListV1010,
  typeof providersListV1011
>({
  from: { major: 10, minor: 10 },
  to: { major: 10, minor: 11 },
  upgradeRequest: (request) => request,
  // A host below 10.11 folds and removes nothing.
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((profile) => ({
        ...profile,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: profile.kind === "ambient",
        otherNames: [],
      })),
    })),
    removedProfiles: [],
  }),
});

/** `providers.list@10.12`: a new optional envelope key an older peer's frozen parse strips. */
export const providersListV1012 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 12 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1012Preimage,
});
export const providersListUpgradeV1011ToV1012 = defineUpgradePath<
  typeof providersListV1011,
  typeof providersListV1012
>({
  from: { major: 10, minor: 11 },
  to: { major: 10, minor: 12 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, offersSignIns: false }),
});

/** The environment whose record holds each provider-wide key. */
export const providersListV1013 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 13 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1013Preimage,
});
export const providersListUpgradeV1012ToV1013 = defineUpgradePath<
  typeof providersListV1012,
  typeof providersListV1013
>({
  from: { major: 10, minor: 12 },
  to: { major: 10, minor: 13 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      apiKey: { ...provider.apiKey, recordEnvironmentId: null },
    })),
  }),
});

export const providersListV1014 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 14 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1014Preimage,
});
export const providersListUpgradeV1013ToV1014 = defineUpgradePath<
  typeof providersListV1013,
  typeof providersListV1014
>({
  from: { major: 10, minor: 13 },
  to: { major: 10, minor: 14 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** The environment item each account's and MCP server's acts edit; a 10.14 computer names none. */
export const providersListV1015 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 15 } as const,
  requestSchema: providersListRequestSchema,
  responseSchema: providersListResponseSchemaV1015Preimage,
});
export const providersListUpgradeV1014ToV1015 = defineUpgradePath<
  typeof providersListV1014,
  typeof providersListV1015
>({
  from: { major: 10, minor: 14 },
  to: { major: 10, minor: 15 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Account-scoped Antigravity MCP / Plugins / Skills tabs and read-only skills flag. */
export const providersListV1016 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 16 } as const,
  requestSchema: providersListRequestSchemaV1016,
  responseSchema: providersListResponseSchemaV1016Preimage,
});
export const providersListUpgradeV1015ToV1016 = defineUpgradePath<
  typeof providersListV1015,
  typeof providersListV1016
>({
  from: { major: 10, minor: 15 },
  to: { major: 10, minor: 16 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `providers.list@10.17`: carries `antigravityCliPicker` on the Antigravity row
 * (`true` when the host projects the `agy` CLI picker table, `false` when it
 * projects the `agy_acp_server` table, e.g. on a team computer even when
 * `packId` is `null`).
 */
export const providersListV1017 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 17 } as const,
  requestSchema: providersListRequestSchemaV1016,
  responseSchema: providersListResponseSchemaV1017Preimage,
});
export const providersListUpgradeV1016ToV1017 = defineUpgradePath<
  typeof providersListV1016,
  typeof providersListV1017
>({
  from: { major: 10, minor: 16 },
  to: { major: 10, minor: 17 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Observed Antigravity CLI on the row and the stored sign-in method on each profile. */
export const providersListV1018 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 18 } as const,
  requestSchema: providersListRequestSchemaV1016,
  responseSchema: providersListResponseSchemaV1018Preimage,
});
export const providersListUpgradeV1017ToV1018 = defineUpgradePath<
  typeof providersListV1017,
  typeof providersListV1018
>({
  from: { major: 10, minor: 17 },
  to: { major: 10, minor: 18 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListV1019 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 19 } as const,
  requestSchema: providersListRequestSchemaV1016,
  responseSchema: providersListResponseSchemaV1019Preimage,
});
export const providersListUpgradeV1018ToV1019 = defineUpgradePath<
  typeof providersListV1018,
  typeof providersListV1019
>({
  from: { major: 10, minor: 18 },
  to: { major: 10, minor: 19 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListV1020 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 20 } as const,
  requestSchema: providersListRequestSchemaV1020,
  responseSchema: providersListResponseSchemaV1020Preimage,
});
export const providersListUpgradeV1019ToV1020 = defineUpgradePath<
  typeof providersListV1019,
  typeof providersListV1020
>({
  from: { major: 10, minor: 19 },
  to: { major: 10, minor: 20 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListV1021 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 21 } as const,
  requestSchema: providersListRequestSchemaV1020,
  responseSchema: providersListResponseSchemaV1021Preimage,
});
export const providersListUpgradeV1020ToV1021 = defineUpgradePath<
  typeof providersListV1020,
  typeof providersListV1021
>({
  from: { major: 10, minor: 20 },
  to: { major: 10, minor: 21 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListV1022 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 22 } as const,
  requestSchema: providersListRequestSchemaV1020,
  responseSchema: providersListResponseSchemaV1022Preimage,
});
export const providersListUpgradeV1021ToV1022 = defineUpgradePath<
  typeof providersListV1021,
  typeof providersListV1022
>({
  from: { major: 10, minor: 21 },
  to: { major: 10, minor: 22 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// Only a plain list read may be scoped. Older peers answer with the full
// list, which still contains the row the caller needs.
export const providersListV1023 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 23 } as const,
  requestSchema: providersListRequestSchemaV1023,
  responseSchema: providersListResponseSchemaV1023Preimage,
});
export const providersListUpgradeV1022ToV1023 = defineUpgradePath<
  typeof providersListV1022,
  typeof providersListV1023
>({
  from: { major: 10, minor: 22 },
  to: { major: 10, minor: 23 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// The waiting account only changes the order of work the host already owns.
export const providersListV1024 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 24 } as const,
  requestSchema: providersListRequestSchemaV1024,
  responseSchema: providersListResponseSchemaV1024Preimage,
});
export const providersListUpgradeV1023ToV1024 = defineUpgradePath<
  typeof providersListV1023,
  typeof providersListV1024
>({
  from: { major: 10, minor: 23 },
  to: { major: 10, minor: 24 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// On 10.25 a global MCP list with explicit account:null reads the
// environment without starting discovery. The matching forced discovery
// waits out an older read before asking that one connector again.
export const providersListV1025 = defineRpcContract({
  method: "providers.list",
  schemaVersion: { major: 10, minor: 25 } as const,
  requestSchema: providersListRequestSchemaV1024,
  responseSchema: providersListResponseSchema,
});
export const providersListUpgradeV1024ToV1025 = defineUpgradePath<
  typeof providersListV1024,
  typeof providersListV1025
>({
  from: { major: 10, minor: 24 },
  to: { major: 10, minor: 25 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const CONNECTOR_ARRIVAL_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: providersListV1025.method,
    version: providersListV1025.schemaVersion,
  };

export const providersListUpgradeV102ToV103 = defineUpgradePath<
  typeof providersListV102,
  typeof providersListV103
>({
  from: { major: 10, minor: 2 },
  to: { major: 10, minor: 3 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV103ToV104 = defineUpgradePath<
  typeof providersListV103,
  typeof providersListV104
>({
  from: { major: 10, minor: 3 },
  to: { major: 10, minor: 4 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      nativeCapabilities: {
        ...provider.nativeCapabilities,
        plugins:
          provider.nativeCapabilities.plugins === null
            ? null
            : {
                ...provider.nativeCapabilities.plugins,
                openChatsApplyNextMessage: false,
              },
      },
    })),
  }),
});

export const providersListUpgradeV101ToV102 = defineUpgradePath<
  typeof providersListV101,
  typeof providersListV102
>({
  from: { major: 10, minor: 1 },
  to: { major: 10, minor: 2 },
  upgradeRequest: (request) => request,
  // Upgrades chain by cast, without another parse to supply missing keys.
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      macosRequirement: null,
    })),
  }),
});

export const providersListUpgradeV100ToV101 = defineUpgradePath<
  typeof providersListV100,
  typeof providersListV101
>({
  from: { major: 10, minor: 0 },
  to: { major: 10, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV104ToV105 = defineUpgradePath<
  typeof providersListV104,
  typeof providersListV105
>({
  from: { major: 10, minor: 4 },
  to: { major: 10, minor: 5 },
  upgradeRequest: (request) => request,
  // Nothing to fill: the three keys are optional on 10.5 and absent means a
  // host that is not a sandbox and serves no Personal environment.
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV105ToV106 = defineUpgradePath<
  typeof providersListV105,
  typeof providersListV106
>({
  from: { major: 10, minor: 5 },
  to: { major: 10, minor: 6 },
  upgradeRequest: (request) => request,
  // Nothing to fill: a host below 10.6 offers one Managed row, which is what an
  // absent `managedLines` and a line-less selection already say.
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV106ToV107 = defineUpgradePath<
  typeof providersListV106,
  typeof providersListV107
>({
  from: { major: 10, minor: 6 },
  to: { major: 10, minor: 7 },
  upgradeRequest: (request) => request,
  // Nothing to fill: an absent `chatsFollow` reads as false, which is all a
  // host below 10.7 can say.
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV107ToV108 = defineUpgradePath<
  typeof providersListV107,
  typeof providersListV108
>({
  from: { major: 10, minor: 7 },
  to: { major: 10, minor: 8 },
  upgradeRequest: (request) => request,
  // Nothing to fill, and nothing may be invented: a host below 10.8 cannot
  // say whether it enforces the switch, so `nativeMemorySupported` stays
  // absent and the client hides the control. Filling it with `true` here
  // would offer a switch against a host that does not implement it, which is
  // the cosmetic switch this whole minor exists to avoid.
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV92ToV100 = defineUpgradePath<
  typeof providersListV92,
  typeof providersListV100
>({
  from: { major: 9, minor: 2 },
  to: { major: 10, minor: 0 },
  // Request shape is identical, and a 9.2 response is a valid 10.0 response
  // (only the provider id enum grows), so both upgrades are identity.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV91ToV92 = defineUpgradePath<
  typeof providersListV91,
  typeof providersListV92
>({
  from: { major: 9, minor: 1 },
  to: { major: 9, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      loginCapability: upgradeLoginCapabilityFromV91(provider.loginCapability),
    })),
  }),
});

export const providersListUpgradeV70ToV80 = defineUpgradePath<
  typeof providersListV70,
  typeof providersListV80
>({
  from: { major: 7, minor: 0 },
  to: { major: 8, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    providers: response.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((profile) => ({
        ...profile,
        enabled: true,
      })),
    })),
  }),
});

export const providersListUpgradeV5ToV6 = defineUpgradePath<
  typeof providersListV50,
  typeof providersListV60
>({
  from: { major: 5, minor: 0 },
  to: { major: 6, minor: 0 },
  // Purely additive: a v5.0 provider set is already a valid v6.0 one (omp
  // simply never appears).
  //
  // NOTHING is filled here - not the provider-pack-registry fields, not
  // `native`, not per-provider `nativeCapabilities`. Once `cli-v1.1.9` froze
  // v6.0, `providersListResponseSchemaV60` stopped modelling any of them, and
  // `upgradeResponseToVersion` chains these callbacks by cast with no re-parse
  // - so a fill onto a frozen target is simply dropped. They are all filled on
  // the v6.0 -> v7.0 hop instead, whose target
  // (`providersListResponseSchemaV70Preimage`) is the first one that models them. That
  // target is now frozen too, which does not move the fill: v7.0 models these
  // fields, and freezing a shape pins what it models rather than removing it.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListUpgradeV6ToV7 = defineUpgradePath<
  typeof providersListV60,
  typeof providersListV70
>({
  from: { major: 6, minor: 0 },
  to: { major: 7, minor: 0 },
  // The fill's home for the registry fields, `native`, and per-provider
  // `nativeCapabilities` alike, moved up one line for the same reason the
  // registry fields moved from v3->v4 to v5->v6 before: this is now the first
  // bridge whose TARGET schema actually models them. It is also the LAST hop,
  // so the fill stops moving here.
  //
  // It absorbed a second fill when v8.0 collapsed into v7.0. That hop's job -
  // the version-manager fields and `modelProviders` - is now the second half of
  // `upgradeResponse` below, applied AFTER the v7-era projection rather than
  // instead of it, so the composition a v6 -> v7 -> v8 chain used to perform
  // survives verbatim in one hop. Deleting a version is never just deleting its
  // contract: whatever its bridge did has to land on the surviving hop.
  //
  // A v6.0 host either predates the registry and the native surface or never
  // reported them on this line, so "no managed packs / served no native
  // result" is the honest projection - same "old host never had this feature"
  // semantics as the `profiles: []` fill on the v3->v4 hop.
  //
  // `terminalLogin` is filled here for the same reason and on the same hop:
  // this is the first bridge whose target models it. Stated explicitly rather
  // than left to `upgradeProviderCliStateListToV70Preimage`'s live re-parse, whose
  // job is `nativeCapabilities` - the fill must not silently depend on a
  // re-parse that exists for another field. See
  // `upgradeLoginCapabilityFromV40`.
  //
  // The REQUEST is not identity either, and for the same reason: v7.0 is the
  // first line whose request models the `native` list/discover carrier, so a
  // v6.0-or-older caller upgrades to `native: null` ("classic caller, no
  // native query"). This fill used to sit on the v3.0 -> v4.0 hop, back when
  // v4.0/v5.0/v6.0 were still pinned to the live request schema.
  upgradeRequest: (request) => ({ ...request, native: null }),
  // Two passes, in order, and the order is load-bearing.
  //
  // `upgradeProviderCliStateListToV70Preimage` first: it re-parses each row through the
  // v7-era shape, which is what normalizes a v6.0 row (dropping what v6.0 alone
  // carried, applying the `.catch()` defaults) before anything is added on top.
  // Running the version-manager fill first and this second would strip the very
  // keys the fill just added, because that re-parse keeps only what its own
  // schema models.
  //
  // Then the fields v8.0 introduced, filled with "this host never had the
  // feature" - the same honest projection every upgrade in this file applies. A
  // v6.0 host predates the version manager, so it has no pack identity to
  // report (`packId: null`), no version list (`managedVersions: null`) and no
  // next-run simulation (`nextRunBinary: null`).
  //
  // `managedInstallState` is filled `null` rather than lifted arm by arm, and
  // that is a REDUCTION the collapse earned rather than a shortcut. While v8.0
  // existed, its bridge's source was a v7.0 peer whose state could carry a
  // populated (version-less) arm, so it had to map each arm onto the live one -
  // the live arms require `version` (nullable, not optional) and
  // `upgradeResponseToVersion` chains these callbacks BY CAST with no re-parse,
  // so a pass-through would surface as a failed decode on some later consumer
  // rather than here. With v8.0 collapsed away, v6.0 is the only source this
  // hop ever has, and `PROVIDER_LIVE_FIELDS_PRE_REGISTRY` nulls the slot
  // unconditionally (it spreads AFTER the row), so no arm can reach this point.
  // The unconditional `null` is what that mapping already evaluated to.
  upgradeResponse: (response) => ({
    providers: upgradeProviderCliStateListToV70Preimage(
      response.providers.map((provider) => ({
        ...provider,
        ...PROVIDER_LIVE_FIELDS_PRE_REGISTRY,
        loginCapability: upgradeLoginCapabilityFromV40(
          provider.loginCapability,
        ),
      })),
    ).map((provider) => ({
      ...provider,
      packId: null,
      managedVersions: null,
      nextRunBinary: null,
      managedInstallState: null,
      // The v7-era capability descriptor predates `modelProviders`; the live
      // shape requires the key, so the same honest fill applies.
      nativeCapabilities: {
        ...provider.nativeCapabilities,
        modelProviders: null,
      },
    })),
    native: null,
  }),
});

export const providersListDowngradeV6ToV5 = defineDowngradePath<
  typeof providersListV60,
  typeof providersListV50
>({
  from: { major: 6, minor: 0 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  // Drop omp so an already-shipped v5.0 client's strict decode never sees it.
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV50.parse({
      providers: downgradeProviderCliStateListToV50(response.providers),
    }),
  }),
});

export const providersListDowngradeV6ToV4 = defineDowngradePath<
  typeof providersListV60,
  typeof providersListV40
>({
  from: { major: 6, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(response.providers),
    }),
  }),
});

export const providersListDowngradeV6ToV3 = defineDowngradePath<
  typeof providersListV60,
  typeof providersListV30
>({
  from: { major: 6, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(response.providers),
    }),
  }),
});

export const providersListDowngradeV6ToV2 = defineDowngradePath<
  typeof providersListV60,
  typeof providersListV20
>({
  from: { major: 6, minor: 0 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(response.providers),
    }),
  }),
});

export const providersListDowngradeV6ToV1 = defineDowngradePath<
  typeof providersListV60,
  typeof providersListV10
>({
  from: { major: 6, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV6 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV60
>({
  from: { major: 7, minor: 0 },
  to: { major: 6, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  // Two jobs on the response: drop post-v6.0 providers (`huggingface`) and
  // strip the provider-pack-registry fields the frozen v6.0 state does not
  // model. The shared filter-by-reparse helper does both - a row whose id is
  // not in the frozen v6.0 enum does not survive its parse, and the keys v6.0
  // never modelled are dropped from the rows that do. A straight pass-through
  // would throw the WHOLE response away on the first Hugging Face row.
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV60.parse({
      providers: downgradeProviderCliStateListToV60(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV5 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV50
>({
  from: { major: 7, minor: 0 },
  to: { major: 5, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV50.parse({
      providers: downgradeProviderCliStateListToV50(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV4 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV40
>({
  from: { major: 7, minor: 0 },
  to: { major: 4, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV3 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV30
>({
  from: { major: 7, minor: 0 },
  to: { major: 3, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV2 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV20
>({
  from: { major: 7, minor: 0 },
  to: { major: 2, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(response.providers),
    }),
  }),
});

export const providersListDowngradeV7ToV1 = defineDowngradePath<
  typeof providersListV70,
  typeof providersListV10
>({
  from: { major: 7, minor: 0 },
  to: { major: 1, minor: 0 },
  // v7.x is the only line whose request models `native`; every target below
  // it is pinned to `providersListRequestSchemaBeforeV70`. Re-parsed field by
  // field rather than passed through, so the carrier can never reach a peer
  // whose schema does not model it.
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse({
      forceAuthRefresh: request.forceAuthRefresh,
    }),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

// Generic over the row shape, and that is a correction rather than a
// generalization for its own sake. It was declared `readonly ProviderCliState[]
// -> ProviderCliState[]`, which compiled for the SIX `providers.list@8.0`
// downgrade sources below only because `ProviderCliStateV80` happened to be
// structurally assignable to the live state - so those v8.0 rows were LAUNDERED
// into the live type on the way through, and `providersListDowngradeV8ToV1`
// then handed `downgradeProviderCliStateToV10` a row whose real type is not in
// its accepted union.
//
// Pinning the v8.0 capability leaf for `remoteSafe` ends that coincidence: a
// frozen four-key capability is not a live five-key one, so the laundering
// stops type-checking. Preserving the caller's row type is the honest fix, and
// it is what makes the v8->v1 hop declare the shape it actually downgrades (see
// `ProviderCliStateV80` in `DowngradableToV10ProviderState`). The constraint is
// deliberately the minimum this function touches - `isProfileEnabled` reads one
// optional boolean - so no future row shape has to be added here.
function enabledProviderProfilesOnly<
  TProvider extends {
    readonly profiles: readonly { readonly enabled?: boolean }[];
  },
>(providers: readonly TProvider[]): TProvider[] {
  return providers.map((provider) => ({
    ...provider,
    profiles: provider.profiles.filter(isProfileEnabled),
  }));
}

export const providersListDowngradeV9ToV8 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV80
>({
  from: { major: 9, minor: 2 },
  to: { major: 8, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  // Drops Antigravity rows and strips `profiles[].apiKey` - see the helper.
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV80,
      {
        ...response,
        providers: downgradeProviderCliStateListToV80(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV9ToV7 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV70
>({
  from: { major: 9, minor: 2 },
  to: { major: 7, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV70,
      {
        ...response,
        providers: downgradeProviderCliStateListToV70(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV9ToV6 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV60
>({
  from: { major: 9, minor: 2 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV60.parse({
      providers: downgradeProviderCliStateListToV60(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV9ToV5 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV50
>({
  from: { major: 9, minor: 2 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV50.parse({
      providers: downgradeProviderCliStateListToV50(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV9ToV4 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV40
>({
  from: { major: 9, minor: 2 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV9ToV3 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV30
>({
  from: { major: 9, minor: 2 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV9ToV2 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV20
>({
  from: { major: 9, minor: 2 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV9ToV1 = defineDowngradePath<
  typeof providersListV92,
  typeof providersListV10
>({
  from: { major: 9, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: enabledProviderProfilesOnly(response.providers).flatMap(
        (provider) => {
          const downgraded = downgradeProviderCliStateToV10(provider);
          return downgraded === null ? [] : [downgraded];
        },
      ),
    }),
  }),
});

/** Preserve a useful native refusal on peers with the published error enum. */
export function downgradeNativeListErrorForPublishedLines(
  native: NativeListResultV1016 | null,
): NativeListResult | null {
  if (native === null) return null;
  if (native.ok) {
    if (native.kind === "skills" && "readOnly" in native) {
      const { readOnly: _readOnly, ...rest } = native;
      return rest;
    }
    return native;
  }
  if (native.code !== "server_not_found" && native.code !== "change_shadowed") {
    return native;
  }
  return { ...native, code: "unsupported_action" };
}

export const providersListDowngradeV10ToV9 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV92
>({
  from: { major: 10, minor: 25 },
  // Lands on 9.2, major 9's latest installed minor; a 9.0 or 9.1 caller's own
  // contract parse then strips the keys its minor predates.
  to: { major: 9, minor: 2 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  // Drops the rows on a provider major 9 cannot spell - see the helper.
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV92,
      {
        ...response,
        native: downgradeNativeListErrorForPublishedLines(response.native),
        providers: downgradeProviderCliStateListToV92(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV10ToV8 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV80
>({
  from: { major: 10, minor: 25 },
  to: { major: 8, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV80,
      {
        ...response,
        native: downgradeNativeListErrorForPublishedLines(response.native),
        providers: downgradeProviderCliStateListToV80(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV10ToV7 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV70
>({
  from: { major: 10, minor: 25 },
  to: { major: 7, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV70,
      {
        ...response,
        native: downgradeNativeListErrorForPublishedLines(response.native),
        providers: downgradeProviderCliStateListToV70(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV10ToV6 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV60
>({
  from: { major: 10, minor: 25 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV60.parse({
      providers: downgradeProviderCliStateListToV60(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV10ToV5 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV50
>({
  from: { major: 10, minor: 25 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV50.parse({
      providers: downgradeProviderCliStateListToV50(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV10ToV4 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV40
>({
  from: { major: 10, minor: 25 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV10ToV3 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV30
>({
  from: { major: 10, minor: 25 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV10ToV2 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV20
>({
  from: { major: 10, minor: 25 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV10ToV1 = defineDowngradePath<
  typeof providersListV1025,
  typeof providersListV10
>({
  from: { major: 10, minor: 25 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: enabledProviderProfilesOnly(response.providers).flatMap(
        (provider) => {
          const downgraded = downgradeProviderCliStateToV10(provider);
          return downgraded === null ? [] : [downgraded];
        },
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV7 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV70
>({
  from: { major: 8, minor: 0 },
  to: { major: 7, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchema.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: parseProvidersListResponseForFrozenLine(
      providersListResponseSchemaV70,
      {
        ...response,
        providers: downgradeProviderCliStateListToV70(response.providers),
      },
    ),
  }),
});

export const providersListDowngradeV8ToV6 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV60
>({
  from: { major: 8, minor: 0 },
  to: { major: 6, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV60.parse({
      providers: downgradeProviderCliStateListToV60(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV5 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV50
>({
  from: { major: 8, minor: 0 },
  to: { major: 5, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV50.parse({
      providers: downgradeProviderCliStateListToV50(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV4 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV40
>({
  from: { major: 8, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV3 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV30
>({
  from: { major: 8, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV2 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV20
>({
  from: { major: 8, minor: 0 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(
        enabledProviderProfilesOnly(response.providers),
      ),
    }),
  }),
});

export const providersListDowngradeV8ToV1 = defineDowngradePath<
  typeof providersListV80,
  typeof providersListV10
>({
  from: { major: 8, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersListRequestSchemaBeforeV70.parse(request),
  }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: enabledProviderProfilesOnly(response.providers).flatMap(
        (provider) => {
          const downgraded = downgradeProviderCliStateToV10(provider);
          return downgraded === null ? [] : [downgraded];
        },
      ),
    }),
  }),
});

export const providersListUpgradeV4ToV5 = defineUpgradePath<
  typeof providersListV40,
  typeof providersListV50
>({
  from: { major: 4, minor: 0 },
  to: { major: 5, minor: 0 },
  // A v4.0 response without Hermes is a valid v5.0 response (purely
  // additive), and both lines are pinned to the same frozen pre-v7.0 request
  // schema - both upgrades are identity.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersListDowngradeV5ToV4 = defineDowngradePath<
  typeof providersListV50,
  typeof providersListV40
>({
  from: { major: 5, minor: 0 },
  to: { major: 4, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  // Drop Hermes so an already-shipped v4.0 client's strict decode never
  // sees it.
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV40.parse({
      providers: downgradeProviderCliStateListToV40(response.providers),
    }),
  }),
});

export const providersListDowngradeV5ToV3 = defineDowngradePath<
  typeof providersListV50,
  typeof providersListV30
>({
  from: { major: 5, minor: 0 },
  to: { major: 3, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV30.parse({
      providers: downgradeProviderCliStateListToV30(response.providers),
    }),
  }),
});

export const providersListDowngradeV5ToV2 = defineDowngradePath<
  typeof providersListV50,
  typeof providersListV20
>({
  from: { major: 5, minor: 0 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV20.parse({
      providers: downgradeProviderCliStateListToV20(response.providers),
    }),
  }),
});

export const providersListDowngradeV5ToV1 = defineDowngradePath<
  typeof providersListV50,
  typeof providersListV10
>({
  from: { major: 5, minor: 0 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: providersListResponseSchemaV10.parse({
      providers: downgradeProviderStateListForV10(response.providers),
    }),
  }),
});

export const providersSetSelectionV10 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetSelectionRequestSchemaV10,
  responseSchema: providersSetSelectionResponseSchemaV10,
});

export const providersSetSelectionV20 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersSetSelectionRequestSchemaV21,
  responseSchema: providersSetSelectionResponseSchemaV20,
});

export const providersSetSelectionUpgradeV1ToV2 = defineUpgradePath<
  typeof providersSetSelectionV10,
  typeof providersSetSelectionV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

// v2.1 carries the live state shape - `profiles` ships with the 2.1 line
// (the released 2.0 response above is frozen pre-profiles), so a released
// 2.0 host's response upgrades to `profiles: []` ("old host never had this
// feature"). The request is unchanged.
export const providersSetSelectionV21 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersSetSelectionRequestSchemaV21,
  responseSchema: providersSetSelectionResponseSchemaV21,
});

export const providersSetSelectionUpgradeV20ToV21 = defineUpgradePath<
  typeof providersSetSelectionV20,
  typeof providersSetSelectionV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersSetSelectionDowngradeV21ToV20 = defineDowngradePath<
  typeof providersSetSelectionV21,
  typeof providersSetSelectionV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersSetSelectionResponseSchemaV20.parse({ state }),
    };
  },
});

/**
 * `providers.setSelection@2.2`: the selection's bundled arm carries `line`,
 * which picks OpenCode's Managed 1.x or Managed 2.x row. 2.1 is released, so
 * the key opens a minor; a 2.2 request to a 2.x host below it is re-parsed onto
 * that line's non-strict request, which strips the key. Such a host offers one
 * Managed row, so a current client never has a line to send it.
 */
export const providersSetSelectionV22 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersSetSelectionRequestSchema,
  responseSchema: providersSetSelectionResponseSchema,
});

export const providersSetSelectionUpgradeV21ToV22 = defineUpgradePath<
  typeof providersSetSelectionV21,
  typeof providersSetSelectionV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  // A selection without `line` is already a valid 2.2 selection.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `providers.setSelection@2.3` has 2.2's request and response. Its meaning is
 * the minor: a selection naming a Managed line, saved by a caller on 2.3, moves
 * the caller's existing OpenCode-family chats to that line from their next
 * message. The same selection saved below 2.3 keeps its earlier meaning, which
 * is new chats only. The host reads the caller's minor from the connection
 * manifest, so the request needs no field for it.
 */
export const providersSetSelectionV23 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 2, minor: 3 } as const,
  requestSchema: providersSetSelectionV22.requestSchema,
  responseSchema: providersSetSelectionV22.responseSchema,
});

export const providersSetSelectionUpgradeV22ToV23 = defineUpgradePath<
  typeof providersSetSelectionV22,
  typeof providersSetSelectionV23
>({
  from: { major: 2, minor: 2 },
  to: { major: 2, minor: 3 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `providers.setSelection@2.4` has 2.3's request and response. On a personal
 * host and a caller satisfying {@link ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS},
 * `providerId === "antigravity"` updates `antigravityCli.selected` (Managed,
 * PATH `agy`, or a verified custom `agy` binary) without touching the legacy
 * `agy_acp_server` selection.
 */
export const providersSetSelectionV24 = defineRpcContract({
  method: "providers.setSelection",
  schemaVersion: { major: 2, minor: 4 } as const,
  requestSchema: providersSetSelectionV23.requestSchema,
  responseSchema: providersSetSelectionV23.responseSchema,
});

export const providersSetSelectionUpgradeV23ToV24 = defineUpgradePath<
  typeof providersSetSelectionV23,
  typeof providersSetSelectionV24
>({
  from: { major: 2, minor: 3 },
  to: { major: 2, minor: 4 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * The cross-major downgrade from the head to the 1.0 line. The 1.0 request is
 * strict at the top level only; its selection arm is a plain object, so the
 * parse strips `line` rather than refusing it.
 */
export const providersSetSelectionDowngradeV24ToV10 = defineDowngradePath<
  typeof providersSetSelectionV24,
  typeof providersSetSelectionV10
>({
  from: { major: 2, minor: 4 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(
      providersSetSelectionRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersSetSelectionResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersAddCustomPathV10 = defineRpcContract({
  method: "providers.addCustomPath",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersAddCustomPathRequestSchemaV10,
  responseSchema: providersAddCustomPathResponseSchemaV10,
});

export const providersAddCustomPathV20 = defineRpcContract({
  method: "providers.addCustomPath",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersAddCustomPathRequestSchema,
  responseSchema: providersAddCustomPathResponseSchemaV20,
});

export const providersAddCustomPathUpgradeV1ToV2 = defineUpgradePath<
  typeof providersAddCustomPathV10,
  typeof providersAddCustomPathV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

// v2.1 carries the live state shape - `profiles` ships with the 2.1 line
// (the released 2.0 response above is frozen pre-profiles), so a released
// 2.0 host's response upgrades to `profiles: []` ("old host never had this
// feature"). The request is unchanged.
export const providersAddCustomPathV21 = defineRpcContract({
  method: "providers.addCustomPath",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersAddCustomPathRequestSchema,
  responseSchema: providersAddCustomPathResponseSchema,
});

export const providersAddCustomPathUpgradeV20ToV21 = defineUpgradePath<
  typeof providersAddCustomPathV20,
  typeof providersAddCustomPathV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersAddCustomPathDowngradeV21ToV20 = defineDowngradePath<
  typeof providersAddCustomPathV21,
  typeof providersAddCustomPathV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersAddCustomPathResponseSchemaV20.parse({ state }),
    };
  },
});

/**
 * `providers.addCustomPath@2.2`: semantic minor with 2.1's request and
 * response. On a personal host and a caller satisfying
 * {@link ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS},
 * `providerId === "antigravity"` verifies the executable as `agy >= 1.5.31`
 * (`--version` + `acp --help` `--gemini-dir`) and records it under
 * `antigravityCli.customPaths`. Callers below the floor continue to receive
 * the legacy `agy_acp_server` custom-path refusal.
 */
export const providersAddCustomPathV22 = defineRpcContract({
  method: "providers.addCustomPath",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersAddCustomPathRequestSchema,
  responseSchema: providersAddCustomPathResponseSchema,
});

export const providersAddCustomPathUpgradeV21ToV22 = defineUpgradePath<
  typeof providersAddCustomPathV21,
  typeof providersAddCustomPathV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersAddCustomPathDowngradeV22ToV10 = defineDowngradePath<
  typeof providersAddCustomPathV22,
  typeof providersAddCustomPathV10
>({
  from: { major: 2, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(
      providersAddCustomPathRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersAddCustomPathResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersRemoveCustomPathV10 = defineRpcContract({
  method: "providers.removeCustomPath",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersRemoveCustomPathRequestSchemaV10,
  responseSchema: providersRemoveCustomPathResponseSchemaV10,
});

export const providersRemoveCustomPathV20 = defineRpcContract({
  method: "providers.removeCustomPath",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersRemoveCustomPathRequestSchema,
  responseSchema: providersRemoveCustomPathResponseSchemaV20,
});

export const providersRemoveCustomPathUpgradeV1ToV2 = defineUpgradePath<
  typeof providersRemoveCustomPathV10,
  typeof providersRemoveCustomPathV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

// v2.1 carries the live state shape - `profiles` ships with the 2.1 line
// (the released 2.0 response above is frozen pre-profiles), so a released
// 2.0 host's response upgrades to `profiles: []` ("old host never had this
// feature"). The request is unchanged.
export const providersRemoveCustomPathV21 = defineRpcContract({
  method: "providers.removeCustomPath",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersRemoveCustomPathRequestSchema,
  responseSchema: providersRemoveCustomPathResponseSchema,
});

export const providersRemoveCustomPathUpgradeV20ToV21 = defineUpgradePath<
  typeof providersRemoveCustomPathV20,
  typeof providersRemoveCustomPathV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersRemoveCustomPathDowngradeV21ToV20 = defineDowngradePath<
  typeof providersRemoveCustomPathV21,
  typeof providersRemoveCustomPathV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersRemoveCustomPathResponseSchemaV20.parse({ state }),
    };
  },
});

/**
 * `providers.removeCustomPath@2.2`: semantic minor with 2.1's request and
 * response, removing custom `agy` paths from `antigravityCli.customPaths` for
 * callers satisfying {@link ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS}.
 */
export const providersRemoveCustomPathV22 = defineRpcContract({
  method: "providers.removeCustomPath",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersRemoveCustomPathRequestSchema,
  responseSchema: providersRemoveCustomPathResponseSchema,
});

export const providersRemoveCustomPathUpgradeV21ToV22 = defineUpgradePath<
  typeof providersRemoveCustomPathV21,
  typeof providersRemoveCustomPathV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersRemoveCustomPathDowngradeV22ToV10 = defineDowngradePath<
  typeof providersRemoveCustomPathV22,
  typeof providersRemoveCustomPathV10
>({
  from: { major: 2, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(
      providersRemoveCustomPathRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersRemoveCustomPathResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersDetectVersionV10 = defineRpcContract({
  method: "providers.detectVersion",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersDetectVersionRequestSchemaV10,
  responseSchema: providersDetectVersionResponseSchemaV10,
});

// v1.1 names the provider so a path its save would refuse previews with the
// save's own refusal. A 1.0 caller names none and keeps the plain probe; a 1.0
// host's answer has no refusal to report.
export const providersDetectVersionV11 = defineRpcContract({
  method: "providers.detectVersion",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersDetectVersionRequestSchema,
  responseSchema: providersDetectVersionResponseSchema,
});

export const providersDetectVersionUpgradeV10ToV11 = defineUpgradePath<
  typeof providersDetectVersionV10,
  typeof providersDetectVersionV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => ({ ...request, providerId: null }),
  upgradeResponse: (response) => ({ ...response, refusal: null }),
});

export const providersStartLoginV10 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersStartLoginRequestSchemaV10,
  responseSchema: providersStartLoginResponseSchemaV10,
});

// v1.1 adds `profileId` / `createProfile` to the request and `profileId` to
// the response - re-authenticate an existing managed profile, or mint a
// brand-new one, instead of a standalone `providers.createProfile` method (a
// new method name fatally fails the released-peer equal-set handshake, see
// `worktree.listBindingsForEpic@1.1`'s note and the multi-profile decision
// log). Shipped as a minor (not an in-place edit to v1.0): both new fields
// default to `null`, which is byte-identical to today's request/response, so
// a v1.0.0 host still negotiates and old clients are unaffected. MCP auth does
// NOT ride this carrier - see `providers.mcpAuth@1.0` below.
export const providersStartLoginV11 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersStartLoginRequestSchemaV11,
  responseSchema: providersStartLoginResponseSchemaV11,
});

export const providersStartLoginUpgradeV10ToV11 = defineUpgradePath<
  typeof providersStartLoginV10,
  typeof providersStartLoginV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => ({
    ...request,
    profileId: null,
    createProfile: null,
  }),
  upgradeResponse: (response) => ({
    ...response,
    profileId: null,
  }),
});

export const providersStartLoginV12 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: providersStartLoginRequestSchemaV11,
  responseSchema: providersStartLoginResponseSchemaV12,
});

export const providersStartLoginUpgradeV11ToV12 = defineUpgradePath<
  typeof providersStartLoginV11,
  typeof providersStartLoginV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    userCode: null,
    failure: null,
  }),
});

// v1.3 adds `pending` and `pack` to the response. `pending`: `started: false`
// because the host is still getting there (the managed pack is downloading,
// or the login child is running and has not printed its sign-in URL yet), as
// opposed to because the attempt is over. `pack`: the managed pack's state
// when the pack is why nothing was spawned, a failed install included. New
// KEYS rather than more members of `failure`, for two reasons. `failure` means
// the attempt ended, and `pending` means it has not. And `@1.2` is a released
// line: growing its enum would change a frozen schema, while a key a v1.2
// caller has never heard of is dropped by that caller's own parse - so neither
// needs `responseGrowthProjectionGated`.
export const providersStartLoginV13 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: providersStartLoginRequestSchemaV11,
  responseSchema: providersStartLoginResponseSchemaV13,
});

export const providersStartLoginUpgradeV12ToV13 = defineUpgradePath<
  typeof providersStartLoginV12,
  typeof providersStartLoginV13
>({
  from: { major: 1, minor: 2 },
  to: { major: 1, minor: 3 },
  upgradeRequest: (request) => request,
  // A v1.2 host never keeps a child alive past its own wait and never reports
  // a pack, so nothing it answers is pending.
  upgradeResponse: (response) => ({
    ...response,
    pending: null,
    pack: null,
  }),
});

// Ownership is negotiated on both start@1.4 and cancel@1.2. Older callers
// acquire an anonymous claim, preserving their scope-keyed cancellation.
export const providersStartLoginV14 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: providersStartLoginRequestSchemaV14,
  responseSchema: providersStartLoginResponseSchemaV13,
});

export const providersStartLoginUpgradeV13ToV14 = defineUpgradePath<
  typeof providersStartLoginV13,
  typeof providersStartLoginV14
>({
  from: { major: 1, minor: 3 },
  to: { major: 1, minor: 4 },
  upgradeRequest: (request) => ({ ...request, holderId: null }),
  upgradeResponse: (response) => response,
});

export const providersStartLoginV15 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: providersStartLoginRequestSchemaV15,
  responseSchema: providersStartLoginResponseSchemaV15,
});

export const providersStartLoginUpgradeV14ToV15 = defineUpgradePath<
  typeof providersStartLoginV14,
  typeof providersStartLoginV15
>({
  from: { major: 1, minor: 4 },
  to: { major: 1, minor: 5 },
  upgradeRequest: (request) => ({ ...request, target: null }),
  upgradeResponse: (response) => ({ ...response, targetRefusal: null }),
});

// v1.6 advertises claim-time validation for a listed sign-in. Its selected
// ID and environment destination already fit the v1.5 request shape.
export const providersStartLoginV16 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: providersStartLoginRequestSchemaV15,
  responseSchema: providersStartLoginResponseSchemaV15,
});

export const providersStartLoginUpgradeV15ToV16 = defineUpgradePath<
  typeof providersStartLoginV15,
  typeof providersStartLoginV16
>({
  from: { major: 1, minor: 5 },
  to: { major: 1, minor: 6 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

// v1.7 reports the actual login attempt's code-paste capability.
export const providersStartLoginV17 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: providersStartLoginRequestSchemaV15,
  responseSchema: providersStartLoginResponseSchemaV17,
});

export const providersStartLoginUpgradeV16ToV17 = defineUpgradePath<
  typeof providersStartLoginV16,
  typeof providersStartLoginV17
>({
  from: { major: 1, minor: 6 },
  to: { major: 1, minor: 7 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, acceptsCode: null }),
});

// v1.8 selects an explicit Antigravity CLI sign-in method.
export const providersStartLoginV18 = defineRpcContract({
  method: "providers.startLogin",
  schemaVersion: { major: 1, minor: 8 } as const,
  requestSchema: providersStartLoginRequestSchemaV18,
  responseSchema: providersStartLoginResponseSchemaV17,
});

export const providersStartLoginUpgradeV17ToV18 = defineUpgradePath<
  typeof providersStartLoginV17,
  typeof providersStartLoginV18
>({
  from: { major: 1, minor: 7 },
  to: { major: 1, minor: 8 },
  upgradeRequest: (request) => ({ ...request, antigravityMethod: null }),
  upgradeResponse: (response) => response,
});

export const providersAwaitLoginV10 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV10,
  responseSchema: providersAwaitLoginResponseSchemaV10,
});

export const providersAwaitLoginV20 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV20,
  responseSchema: providersAwaitLoginResponseSchemaV20,
});

export const providersAwaitLoginUpgradeV1ToV2 = defineUpgradePath<
  typeof providersAwaitLoginV10,
  typeof providersAwaitLoginV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  // Frozen v2.0 request/response are byte-identical to v1.0's shape (plus the
  // state upgrade) - `profileId`/`existingProfileId` are v2.1-only additions,
  // see `providersAwaitLoginUpgradeV20ToV21` below.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state:
      response.state === null
        ? null
        : upgradeProviderStateFromV10(response.state),
  }),
});

// v2.1 adds `profileId` to the request (await the same profile-scoped login
// child `providers.startLogin@1.1` started) and, on the response, `profiles`
// on the echoed state plus `existingProfileId` (duplicate-account detection
// for create-profile logins). The released 2.0 shapes above are frozen
// without all three; this upgrade fills the "old host never had this
// feature" defaults.
export const providersAwaitLoginV21 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV22,
  responseSchema: providersAwaitLoginResponseSchemaV21,
});

export const providersAwaitLoginUpgradeV20ToV21 = defineUpgradePath<
  typeof providersAwaitLoginV20,
  typeof providersAwaitLoginV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => ({
    ...request,
    profileId: null,
  }),
  upgradeResponse: (response) => ({
    state:
      response.state === null
        ? null
        : {
            ...response.state,
            profiles: [],
            loginCapability: upgradeLoginCapabilityFromV10(
              response.state.loginCapability,
            ),
          },
    existingProfileId: null,
    codeRejected: false,
  }),
});

// v2.2 adds `refusal` to the response: the provider turned the sign-in away
// after the browser leg, in its own words, with the link it sends the user to.
// A key a v2.1 caller has never heard of is dropped by that caller's own
// parse, and the host answers a refusal with a null `state`, which a v2.1
// caller already reads as "the sign-in did not complete".
export const providersAwaitLoginV22 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV22,
  responseSchema: providersAwaitLoginResponseSchemaV22,
});

export const providersAwaitLoginUpgradeV21ToV22 = defineUpgradePath<
  typeof providersAwaitLoginV21,
  typeof providersAwaitLoginV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  upgradeRequest: (request) => request,
  // A v2.1 host never read the provider's refusal, so it has none to report.
  upgradeResponse: (response) => ({ ...response, refusal: null }),
});

export const providersAwaitLoginV23 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 3 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV23,
  responseSchema: providersAwaitLoginResponseSchemaV23,
});

export const providersAwaitLoginUpgradeV22ToV23 = defineUpgradePath<
  typeof providersAwaitLoginV22,
  typeof providersAwaitLoginV23
>({
  from: { major: 2, minor: 2 },
  to: { major: 2, minor: 3 },
  upgradeRequest: (request) => ({ ...request, lastSeenReaderCount: null }),
  upgradeResponse: (response) => ({ ...response, installation: null }),
});

export const providersAwaitLoginV24 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 4 } as const,
  requestSchema: providersAwaitLoginRequestSchemaV23,
  responseSchema: providersAwaitLoginResponseSchemaV24,
});

export const providersAwaitLoginUpgradeV23ToV24 = defineUpgradePath<
  typeof providersAwaitLoginV23,
  typeof providersAwaitLoginV24
>({
  from: { major: 2, minor: 3 },
  to: { major: 2, minor: 4 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, profileOutcome: null }),
});

// A 2.4 computer never asks for a recording, and a 2.4 caller never records one.
export const providersAwaitLoginV25 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 5 } as const,
  requestSchema: providersAwaitLoginRequestSchema,
  responseSchema: providersAwaitLoginResponseSchemaV25,
});

export const providersAwaitLoginUpgradeV24ToV25 = defineUpgradePath<
  typeof providersAwaitLoginV24,
  typeof providersAwaitLoginV25
>({
  from: { major: 2, minor: 4 },
  to: { major: 2, minor: 5 },
  upgradeRequest: (request) => ({ ...request, recordedOperationId: null }),
  upgradeResponse: (response) => ({ ...response, signInRequest: null }),
});

export const providersAwaitLoginV26 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 6 } as const,
  requestSchema: providersAwaitLoginRequestSchema,
  responseSchema: providersAwaitLoginResponseSchemaV26,
});

export const providersAwaitLoginUpgradeV25ToV26 = defineUpgradePath<
  typeof providersAwaitLoginV25,
  typeof providersAwaitLoginV26
>({
  from: { major: 2, minor: 5 },
  to: { major: 2, minor: 6 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersAwaitLoginV27 = defineRpcContract({
  method: "providers.awaitLogin",
  schemaVersion: { major: 2, minor: 7 } as const,
  requestSchema: providersAwaitLoginRequestSchema,
  responseSchema: providersAwaitLoginResponseSchema,
});

export const providersAwaitLoginUpgradeV26ToV27 = defineUpgradePath<
  typeof providersAwaitLoginV26,
  typeof providersAwaitLoginV27
>({
  from: { major: 2, minor: 6 },
  to: { major: 2, minor: 7 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersAwaitLoginDowngradeV21ToV20 = defineDowngradePath<
  typeof providersAwaitLoginV21,
  typeof providersAwaitLoginV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersAwaitLoginRequestSchemaV20.parse({
      providerId: request.providerId,
    }),
  }),
  downgradeResponse: (response) => {
    if (response.state === null) {
      return {
        ok: true,
        value: providersAwaitLoginResponseSchemaV20.parse({ state: null }),
      };
    }
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersAwaitLoginResponseSchemaV20.parse({ state }),
    };
  },
});

export const providersAwaitLoginDowngradeV22ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV22,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 2 },
  to: { major: 1, minor: 0 },
  // Drop `profileId` before the parse: `providersAwaitLoginRequestSchemaV10`
  // is a strict object that never learned it, so passing the full request
  // through would fail the strict parse and drop the whole downgrade.
  downgradeRequest: (request) => {
    const { profileId, ...legacyRequest } = request;
    return downgradeProviderRequestForV10(
      providersAwaitLoginRequestSchemaV10,
      legacyRequest,
    );
  },
  downgradeResponse: (response) => {
    if (response.state === null) {
      return {
        ok: true,
        value: providersAwaitLoginResponseSchemaV10.parse({ state: null }),
      };
    }
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersAwaitLoginResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersAwaitLoginDowngradeV23ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV23,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 3 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    providersAwaitLoginDowngradeV22ToV10.downgradeRequest({
      providerId: request.providerId,
      profileId: request.profileId,
    }),
  downgradeResponse: (response) =>
    providersAwaitLoginDowngradeV22ToV10.downgradeResponse(response),
});

export const providersAwaitLoginDowngradeV24ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV24,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 4 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    providersAwaitLoginDowngradeV23ToV10.downgradeRequest(request),
  downgradeResponse: (response) =>
    providersAwaitLoginDowngradeV23ToV10.downgradeResponse(response),
});

export const providersAwaitLoginDowngradeV25ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV25,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 5 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    providersAwaitLoginDowngradeV24ToV10.downgradeRequest(request),
  downgradeResponse: (response) =>
    providersAwaitLoginDowngradeV24ToV10.downgradeResponse(response),
});

export const providersAwaitLoginDowngradeV26ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV26,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 6 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    providersAwaitLoginDowngradeV25ToV10.downgradeRequest(request),
  downgradeResponse: (response) =>
    providersAwaitLoginDowngradeV25ToV10.downgradeResponse(response),
});

export const providersAwaitLoginDowngradeV27ToV10 = defineDowngradePath<
  typeof providersAwaitLoginV27,
  typeof providersAwaitLoginV10
>({
  from: { major: 2, minor: 7 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    providersAwaitLoginDowngradeV26ToV10.downgradeRequest(request),
  downgradeResponse: (response) =>
    providersAwaitLoginDowngradeV26ToV10.downgradeResponse(
      providersAwaitLoginResponseSchemaV26.parse(response),
    ),
});

export const providersCancelLoginV10 = defineRpcContract({
  method: "providers.cancelLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersCancelLoginRequestSchemaV10,
  responseSchema: providersCancelLoginResponseSchemaV10,
});

// v1.1 adds `profileId`, mirroring `providers.startLogin@1.1` - cancel the
// same profile-scoped login child that was started. Shipped as a minor (not
// an in-place edit to v1.0): `profileId` defaults to `null`, so a v1.0.0
// host still negotiates and old clients are unaffected.
export const providersCancelLoginV11 = defineRpcContract({
  method: "providers.cancelLogin",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersCancelLoginRequestSchemaV11,
  responseSchema: providersCancelLoginResponseSchema,
});

export const providersCancelLoginUpgradeV10ToV11 = defineUpgradePath<
  typeof providersCancelLoginV10,
  typeof providersCancelLoginV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => ({
    ...request,
    profileId: null,
  }),
  upgradeResponse: (response) => ({
    ...response,
  }),
});

export const providersCancelLoginV12 = defineRpcContract({
  method: "providers.cancelLogin",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: providersCancelLoginRequestSchemaV12,
  responseSchema: providersCancelLoginResponseSchema,
});

export const providersCancelLoginUpgradeV11ToV12 = defineUpgradePath<
  typeof providersCancelLoginV11,
  typeof providersCancelLoginV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => ({ ...request, holderId: null }),
  upgradeResponse: (response) => response,
});

/**
 * Native MCP/plugins/skills actions use dedicated optional methods. Adding
 * these payloads to the released login and enablement methods would change
 * frozen wire shapes.
 *
 * Missing-peer behavior: a host that predates this surface reports
 * `nativeCapabilities: null` for every provider (the `providers.list` response
 * defaults it via `.catch`), and the GUI only renders the MCP/Plugins/Skills
 * tabs when the matching capability is non-null. So these methods are
 * unreachable on such a host by construction, and `E_HOST_UNSUPPORTED` is a
 * backstop rather than the primary guard.
 */
export const providersMcpAuthV10 = defineRpcContract({
  method: "providers.mcpAuth",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersMcpAuthRequestSchema,
  responseSchema: providersMcpAuthResponseSchema,
});

/** Bounded status poll for an in-flight MCP auth. Never a long poll. */
export const providersAwaitMcpAuthV10 = defineRpcContract({
  method: "providers.awaitMcpAuth",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersAwaitMcpAuthRequestSchema,
  responseSchema: providersAwaitMcpAuthResponseSchema,
});

/** MCP/plugins/skills mutations. */
export const providersNativeMutateV10 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersNativeMutateRequestSchemaV10Preimage,
  responseSchema: providersNativeMutateResponseSchemaV10Preimage,
});

/** `providers.nativeMutate@1.1`: the MCP remedies. Frozen when 1.2 opened. */
export const providersNativeMutateV11 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersNativeMutateRequestSchemaV11,
  responseSchema: providersNativeMutateResponseSchemaV11Preimage,
});

/**
 * `providers.nativeMutate@1.2`: the typed refusal codes and MCP origin,
 * coverage and decision on the response. Frozen when 1.3 opened; its request
 * is still the 1.1 request.
 */
export const providersNativeMutateV12 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: providersNativeMutateRequestSchemaV11,
  responseSchema: providersNativeMutateResponseSchema,
});

/**
 * `providers.nativeMutate@1.3`: `promoteToPersonal` and the executable-write
 * grant. 1.2 is the line below, so both open a minor. A 1.3 request to a 1.2
 * host is re-parsed onto 1.2: the grant key is stripped, and a
 * `promoteToPersonal` mutation fails the parse (`DOWNGRADE_UNSUPPORTED`)
 * rather than being dropped. The response is 1.2's: a promotion answers the
 * resulting `mcp` or `skills` collection.
 */
export const providersNativeMutateV13 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: providersNativeMutateRequestSchema,
  responseSchema: providersNativeMutateResponseSchema,
});

/**
 * `providers.nativeMutate@1.4`: `expectedEnvironmentId`, which fences a team
 * configuration's edit to the host serving that environment, and the
 * `environment_mismatch` refusal it answers otherwise.
 */
export const providersNativeMutateV14 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: providersNativeMutateRequestSchemaV14,
  responseSchema: providersNativeMutateResponseSchemaV14,
});

export const providersNativeMutateUpgradeV10ToV11 = defineUpgradePath<
  typeof providersNativeMutateV10,
  typeof providersNativeMutateV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersNativeMutateUpgradeV11ToV12 = defineUpgradePath<
  typeof providersNativeMutateV11,
  typeof providersNativeMutateV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersNativeMutateUpgradeV12ToV13 = defineUpgradePath<
  typeof providersNativeMutateV12,
  typeof providersNativeMutateV13
>({
  from: { major: 1, minor: 2 },
  to: { major: 1, minor: 3 },
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const providersNativeMutateUpgradeV13ToV14 = defineUpgradePath<
  typeof providersNativeMutateV13,
  typeof providersNativeMutateV14
>({
  from: { major: 1, minor: 3 },
  to: { major: 1, minor: 4 },
  upgradeRequest: (request) => ({ ...request, expectedEnvironmentId: null }),
  upgradeResponse: (response) => response,
});

/**
 * `responseGrowthProjectionGated`: the seven codes never reach a `@1.4` caller. A
 * `@1.5` request re-parses onto `@1.4`, whose non-strict arm strips the key.
 */
export const providersNativeMutateV15 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: providersNativeMutateRequestSchemaV15,
  responseSchema: providersNativeMutateResponseSchemaV15,
});

/** A `@1.4` caller states no intent: its promote arm gains null. */
export const providersNativeMutateUpgradeV14ToV15 = defineUpgradePath<
  typeof providersNativeMutateV14,
  typeof providersNativeMutateV15
>({
  from: { major: 1, minor: 4 },
  to: { major: 1, minor: 5 },
  upgradeRequest: (request) => ({
    ...request,
    mutation:
      request.mutation.kind === "promoteToPersonal"
        ? { ...request.mutation, intentOperationId: null }
        : request.mutation,
  }),
  upgradeResponse: (response) => response,
});

/**
 * `providers.nativeMutate@1.6`: adds optional per-account targeting so
 * account-scoped providers (Antigravity) never fall through to an implicit
 * Terminal account.
 */
export const providersNativeMutateV16 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: providersNativeMutateRequestSchemaV16,
  responseSchema: providersNativeMutateResponseSchemaV15,
});

export const providersNativeMutateUpgradeV15ToV16 = defineUpgradePath<
  typeof providersNativeMutateV15,
  typeof providersNativeMutateV16
>({
  from: { major: 1, minor: 5 },
  to: { major: 1, minor: 6 },
  upgradeRequest: (request) => ({ ...request, account: null }),
  upgradeResponse: (response) => response,
});

export const providersNativeMutateV17 = defineRpcContract({
  method: "providers.nativeMutate",
  schemaVersion: { major: 1, minor: 7 } as const,
  requestSchema: providersNativeMutateRequestSchemaV17,
  responseSchema: providersNativeMutateResponseSchemaV15,
});

export const providersNativeMutateUpgradeV16ToV17 = defineUpgradePath<
  typeof providersNativeMutateV16,
  typeof providersNativeMutateV17
>({
  from: { major: 1, minor: 6 },
  to: { major: 1, minor: 7 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Require both floors for folder removal and attach the write floor before dispatch. */
export const SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.list",
    version: { major: 10, minor: 22 },
  };

export const SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.nativeMutate",
    version: { major: 1, minor: 7 },
  };

/**
 * Floors attached to account-scoped Antigravity native reads and writes so a
 * host below them refuses pre-send without falling through to the Terminal
 * account.
 */
export const ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.list",
    version: { major: 10, minor: 16 },
  };

export const ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.nativeMutate",
    version: { major: 1, minor: 6 },
  };

/**
 * The floor a `promoteToPersonal` call attaches as its
 * `requiredHostMethodVersion`: a host below it refuses the call pre-send
 * with `HostMethodVersionUnsatisfiedError`, whose `requirement` is this
 * constant, so the GUI names the refusal ("update this host to add it to
 * Personal") rather than showing a generic unsupported.
 */
export const PROMOTE_TO_PERSONAL_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.nativeMutate",
    version: { major: 1, minor: 3 },
  };

/** Pin feature floors to the minor that introduced each request field. */
export const AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.gui.listModels",
    version: { major: 1, minor: 2 },
  };

export const AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.listHarnessModels",
    version: { major: 2, minor: 1 },
  };

export const AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.listHarnessModels",
    version: { major: 2, minor: 3 },
  };

export const AGENT_CREATE_TARGET_HOST_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.create",
    version: { major: 3, minor: 3 },
  };

export const AGENT_CREATE_SERVICE_TIER_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.create",
    version: { major: 3, minor: 2 },
  };

export const AGENT_CONFIGURE_SERVICE_TIER_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.configure",
    version: { major: 7, minor: 2 },
  };

export const AGENT_FORK_SPEED_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "agent.fork",
    version: { major: 1, minor: 1 },
  };

export const HOST_AGENT_CREATE_SENDER_TASK_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "host.agent.createFromRemoteSender",
    version: { major: 1, minor: 3 },
  };

export const PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.list",
    version: { major: 10, minor: 17 },
  };

export const PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.setSelection",
    version: { major: 2, minor: 4 },
  };

export const PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.addCustomPath",
    version: { major: 2, minor: 2 },
  };

export const PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.removeCustomPath",
    version: { major: 2, minor: 2 },
  };

export const PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION: RequiredHostMethodVersion =
  {
    method: "providers.ensurePack",
    version: { major: 1, minor: 1 },
  };

/**
 * Negotiated host floors required for Antigravity's Settings CLI table to
 * manage the `agy` CLI (`antigravity-cli` pack, PATH `agy`, custom `agy`
 * paths) instead of the legacy `agy_acp_server` table.
 */
export const ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS: readonly RequiredHostMethodVersion[] =
  [
    PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
    PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
    PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
    PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
    PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  ];

// ── Per-pack version-manager methods + the on-demand discovery refresh ─────
//
// BRAND-NEW method names, each at `@1.0`, all registered below with
// `degrade: { kind: "unsupported" }` - none is in
// `RELEASED_FLOOR_METHOD_NAMES`, so a host that predates them refuses these
// calls per-call with upgrade guidance rather than failing the handshake, the
// same channel `providers.mcpAuth` / `nativeMutate` / `submitLoginCode` ride.
//
// `providers.ensurePack@1.0` is deliberately left EXACTLY as it is. It would
// have been tempting to bump it to @2.0 with a `version` argument and call
// these its richer form, but a rename is not a version bump: `ensurePack`
// means "get the pack's chosen target ready", and "install this specific
// version without making it current" is a different operation with a different
// effect on `current`. Overloading the released name would make an old
// client's `ensurePack` and a new client's mean different things on the same
// wire, and dropping the name outright is fatal to every peer still listing
// it. See `released-surface-compat.test.ts`, which freezes the name set.

/** User-requested download of one version, without flipping `current`. */
export const providersInstallPackVersionV10 = defineRpcContract({
  method: "providers.installPackVersion",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersInstallPackVersionRequestSchema,
  responseSchema: providersInstallPackVersionResponseSchema,
});

/** Delete one installed version's bytes. */
export const providersRemovePackVersionV10 = defineRpcContract({
  method: "providers.removePackVersion",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersRemovePackVersionRequestSchema,
  responseSchema: providersRemovePackVersionResponseSchema,
});

/** Pin the pack to a version, or clear the pin (`version: null`). */
export const providersUsePackVersionV10 = defineRpcContract({
  method: "providers.usePackVersion",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersUsePackVersionRequestSchema,
  responseSchema: providersUsePackVersionResponseSchemaV10,
});

export const providersUsePackVersionV11 = defineRpcContract({
  method: "providers.usePackVersion",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersUsePackVersionRequestSchema,
  responseSchema: providersUsePackVersionResponseSchema,
});

export const providersUsePackVersionUpgradeV10ToV11 = defineUpgradePath<
  typeof providersUsePackVersionV10,
  typeof providersUsePackVersionV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Set the per-pack auto-download policy. */
export const providersSetPackPolicyV10 = defineRpcContract({
  method: "providers.setPackPolicy",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetPackPolicyRequestSchema,
  responseSchema: providersSetPackPolicyResponseSchema,
});

// Pack policy: an older caller states none (the upgrade fills null); a newer request
// to an older host re-parses onto it, whose non-strict object strips the key.

export const providersUsePackVersionV12 = defineRpcContract({
  method: "providers.usePackVersion",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: providersUsePackVersionRequestSchemaV12,
  responseSchema: providersUsePackVersionResponseSchema,
});

export const providersUsePackVersionUpgradeV11ToV12 = defineUpgradePath<
  typeof providersUsePackVersionV11,
  typeof providersUsePackVersionV12
>({
  from: { major: 1, minor: 1 },
  to: { major: 1, minor: 2 },
  upgradeRequest: (request) => ({ ...request, policy: null }),
  upgradeResponse: (response) => response,
});

export const providersSetPackPolicyV11 = defineRpcContract({
  method: "providers.setPackPolicy",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersSetPackPolicyRequestSchemaV11,
  responseSchema: providersSetPackPolicyResponseSchema,
});

export const providersSetPackPolicyUpgradeV10ToV11 = defineUpgradePath<
  typeof providersSetPackPolicyV10,
  typeof providersSetPackPolicyV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => ({ ...request, policy: null }),
  upgradeResponse: (response) => response,
});

/**
 * Set one provider's native-subagents switch (`providers.list@10.5` reads it
 * back as the row's `nativeSubagents`).
 */
export const providersSetNativeSubagentsV10 = defineRpcContract({
  method: "providers.setNativeSubagents",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetNativeSubagentsRequestSchema,
  responseSchema: providersSetNativeSubagentsResponseSchema,
});

/**
 * Set one provider's native-memory switch (`providers.list@10.8` reads it
 * back as the row's `nativeMemory`). A new name at `@1.0` on the same
 * optional-capability channel as the mutation above: a host that predates it
 * refuses the call per-call with upgrade guidance rather than failing the
 * handshake, which is what lets the client hide the control instead of
 * offering one that cannot be written.
 */
export const providersSetNativeMemoryV10 = defineRpcContract({
  method: "providers.setNativeMemory",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetNativeMemoryRequestSchema,
  responseSchema: providersSetNativeMemoryResponseSchema,
});

const providersClaudeAgentLaunchGetV10 = defineRpcContract({
  method: "providers.claudeAgentLaunch.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClaudeAgentLaunchGetRequestSchema,
  responseSchema: providersClaudeAgentLaunchResponseSchema,
});

const providersClaudeAgentLaunchSetV10 = defineRpcContract({
  method: "providers.claudeAgentLaunch.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClaudeAgentLaunchSetRequestSchema,
  responseSchema: providersClaudeAgentLaunchResponseSchema,
});

const providersClaudeArtifactsGetV10 = defineRpcContract({
  method: "providers.claudeArtifacts.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClaudeArtifactsGetRequestSchema,
  responseSchema: providersClaudeArtifactsResponseSchema,
});

const providersClaudeArtifactsSetV10 = defineRpcContract({
  method: "providers.claudeArtifacts.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClaudeArtifactsSetRequestSchema,
  responseSchema: providersClaudeArtifactsResponseSchema,
});

/**
 * Show or hide one upstream model provider in Traycer's model pickers
 * (`providers.list@10.10` reads the list back as the row's
 * `hiddenModelProviders`). A new name at `@1.0` on the same
 * optional-capability channel as the mutations above, so a host that predates
 * it refuses per call and the client offers no switch.
 */
export const providersSetModelProviderHiddenV10 = defineRpcContract({
  method: "providers.setModelProviderHidden",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetModelProviderHiddenRequestSchema,
  responseSchema: providersSetModelProviderHiddenResponseSchema,
});

/**
 * Run the pack-discovery poll for one pack now, instead of waiting out the
 * jittered ticker period. Another new name at `@1.0` on the same
 * optional-capability channel as the four above, and registered below the same
 * way - it reads a head rather than mutating the store, which is why it is not
 * one of them.
 */
export const providersRefreshPackDiscoveryV10 = defineRpcContract({
  method: "providers.refreshPackDiscovery",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersRefreshPackDiscoveryRequestSchema,
  responseSchema: providersRefreshPackDiscoveryResponseSchema,
});

/**
 * Model Providers surface: four brand-new v1.0 methods, none of them on
 * `RELEASED_FLOOR_METHOD_NAMES`, all registered below with
 * `degrade: { kind: "unsupported" }` - the same optional-capability channel
 * the `providers.mcpAuth` trio rides, and for the same reason: a brand-new
 * method NAME must not be handshake-fatal against a host that predates it.
 *
 * Dedicated methods rather than new arms on the released `native` carrier or
 * on `providers.nativeMutate`: those payloads bake the MCP model in (a scope
 * tuple every arm must answer, a `serverName` on every auth action), neither
 * of which has a referent for upstream LLM credentials, and widening them
 * would grow already-released wire shapes.
 *
 * Missing-peer behavior: a host that predates this surface reports
 * `nativeCapabilities.modelProviders: null` for every provider (through the
 * v6 -> v7 upgrade bridge), and the GUI only renders the tab when that block
 * is non-null. So these methods are unreachable on such a host by
 * construction, and `E_HOST_UNSUPPORTED` is a backstop rather than the primary
 * guard - the same layering the MCP surface uses.
 */
export const providersListModelProvidersV10 = defineRpcContract({
  method: "providers.listModelProviders",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersListModelProvidersRequestSchema,
  responseSchema: providersListModelProvidersResponseSchemaV10,
});

export const providersListModelProvidersV11 = defineRpcContract({
  method: "providers.listModelProviders",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersListModelProvidersRequestSchema,
  responseSchema: providersListModelProvidersResponseSchema,
});

export const providersListModelProvidersUpgradeV10ToV11 = defineUpgradePath<
  typeof providersListModelProvidersV10,
  typeof providersListModelProvidersV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Connect / start-OAuth / submit-code / disconnect for one upstream provider. */
export const providersModelProviderAuthV10 = defineRpcContract({
  method: "providers.modelProviderAuth",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersModelProviderAuthRequestSchema,
  responseSchema: providersModelProviderAuthResponseSchema,
});

/** Bounded status poll for an in-flight OAuth attempt. Never a long poll. */
export const providersAwaitModelProviderAuthV10 = defineRpcContract({
  method: "providers.awaitModelProviderAuth",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersAwaitModelProviderAuthRequestSchema,
  responseSchema: providersAwaitModelProviderAuthResponseSchema,
});

/** Cancels an in-flight OAuth attempt (best-effort, local). */
export const providersCancelModelProviderAuthV10 = defineRpcContract({
  method: "providers.cancelModelProviderAuth",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersCancelModelProviderAuthRequestSchema,
  responseSchema: providersCancelModelProviderAuthResponseSchema,
});

/**
 * Optional v1.0 method, off `RELEASED_FLOOR_METHOD_NAMES` because it is
 * optional - NOT because it is unreleased. `providers.submitLoginCode` and
 * `providers.touchLogin` are both in `released-baseline-surface.json`, so
 * their `@1.0` lines are frozen. (This said "this whole code-paste surface is
 * unreleased" until the release that captured the baseline.) Registered below
 * with `degrade: { kind: "unsupported" }`: an old host simply lacks it, and
 * callers get per-call upgrade guidance instead of a fatal handshake
 * mismatch (see `agent/profiles.ts`'s note on the same pattern).
 */
export const providersSubmitLoginCodeV10 = defineRpcContract({
  method: "providers.submitLoginCode",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSubmitLoginCodeRequestSchema,
  responseSchema: providersSubmitLoginCodeResponseSchema,
});

/**
 * Brand-new v1.0 method, registered the same way as
 * `providers.submitLoginCode` above.
 */
export const providersTouchLoginV10 = defineRpcContract({
  method: "providers.touchLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersTouchLoginRequestSchema,
  responseSchema: providersTouchLoginResponseSchema,
});

/**
 * Brand-new v1.0 method, registered the same way as
 * `providers.submitLoginCode`/`touchLogin` above: outside
 * `RELEASED_FLOOR_METHOD_NAMES` with `degrade: { kind: "unsupported" }`,
 * because a new method NAME is handshake-fatal against a released peer.
 *
 * Missing-peer behavior is safe by construction: a host that predates this
 * method also predates the `terminalLogin` capability, so it reports that
 * capability absent and the client never draws the affordance that would call
 * this. The degrade arm covers the remaining sliver (a client that somehow
 * calls anyway) with per-call upgrade guidance rather than a dead handshake.
 */
export const providersStartTerminalLoginV10 = defineRpcContract({
  method: "providers.startTerminalLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersStartTerminalLoginRequestSchema,
  responseSchema: providersStartTerminalLoginResponseSchema,
});

/**
 * `scope` replaces the v1.0 request's `epicId` so a sign-in terminal can be
 * minted in the landing page's independent scope. A field rename is not
 * additive (the minor-additivity checker rejects it inside a line), so this
 * is a new major on the `terminal.create@2.0` pattern: the upgrade folds an
 * old client's `epicId` into `{ kind: "epic" }`, the downgrade folds an epic
 * scope back and REFUSES an independent one - an old host has no surface to
 * put it in, and that typed refusal is the feature gate. The response is
 * byte-identical across the majors.
 */
export const providersStartTerminalLoginV20 = defineRpcContract({
  method: "providers.startTerminalLogin",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersStartTerminalLoginRequestSchemaV20,
  responseSchema: providersStartTerminalLoginResponseSchema,
});

export const providersCreateKiroProfileV10 = defineRpcContract({
  method: "providers.createKiroProfile",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersCreateKiroProfileRequestSchema,
  responseSchema: providersCreateKiroProfileResponseSchema,
});

// A minor could drop the account at an older host and sign in to the wrong home.
export const providersStartTerminalLoginV30 = defineRpcContract({
  method: "providers.startTerminalLogin",
  schemaVersion: { major: 3, minor: 0 } as const,
  requestSchema: providersStartTerminalLoginRequestSchemaV30,
  responseSchema: providersStartTerminalLoginResponseSchema,
});
export const providersStartTerminalLoginUpgradeV20ToV30 = defineUpgradePath<
  typeof providersStartTerminalLoginV20,
  typeof providersStartTerminalLoginV30
>({
  from: providersStartTerminalLoginV20.schemaVersion,
  to: providersStartTerminalLoginV30.schemaVersion,
  upgradeRequest: (request) => ({ ...request, profileId: null }),
  upgradeResponse: (response) => response,
});

export const providersStartTerminalLoginDowngradeV30ToV20 = defineDowngradePath<
  typeof providersStartTerminalLoginV30,
  typeof providersStartTerminalLoginV20
>({
  from: providersStartTerminalLoginV30.schemaVersion,
  to: providersStartTerminalLoginV20.schemaVersion,
  downgradeRequest: ({ profileId, ...request }) =>
    profileId === null
      ? { ok: true, value: request }
      : {
          ok: false,
          error: {
            code: "DOWNGRADE_UNSUPPORTED",
            message:
              "Update Traycer on this computer to sign in to a separate account.",
          },
        },
  downgradeResponse: (response) => ({ ok: true, value: response }),
});

export const providersStartTerminalLoginUpgradeV10ToV20 = defineUpgradePath<
  typeof providersStartTerminalLoginV10,
  typeof providersStartTerminalLoginV20
>({
  from: providersStartTerminalLoginV10.schemaVersion,
  to: providersStartTerminalLoginV20.schemaVersion,
  upgradeRequest: (request) => {
    const { epicId, ...rest } = request;
    return { ...rest, scope: { kind: "epic", epicId } };
  },
  upgradeResponse: (response) => response,
});

export const providersStartTerminalLoginDowngradeV20ToV10 = defineDowngradePath<
  typeof providersStartTerminalLoginV20,
  typeof providersStartTerminalLoginV10
>({
  from: providersStartTerminalLoginV20.schemaVersion,
  to: providersStartTerminalLoginV10.schemaVersion,
  downgradeRequest: (request) => {
    const { scope, ...rest } = request;
    if (scope.kind === "independent") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "Independent-scope sign-in terminals have no representation in providers.startTerminalLogin@1.0",
        },
      };
    }
    return { ok: true, value: { ...rest, epicId: scope.epicId } };
  },
  downgradeResponse: (response) => ({ ok: true, value: response }),
});

/**
 * Brand-new v1.0 method (outside `RELEASED_FLOOR_METHOD_NAMES` - a new method
 * NAME is handshake-fatal against a released peer, so it rides the optional-
 * capability channel with `degrade: { kind: "unsupported" }`, exactly like
 * `providers.submitLoginCode`/`touchLogin` above).
 *
 * Missing-peer behavior: a host that predates the provider pack registry has
 * no managed packs to ensure, so there is nothing for the client to do about
 * `E_HOST_UNSUPPORTED` here beyond not offering the retry affordance - which
 * it already will not, because such a host reports `managedInstallState: null`
 * and the affordance only exists on the `downloading`/`error` arms.
 *
 * That last clause used to be the WHOLE safety argument, and
 * `trust-unavailable` retired it: a host whose keyring could not be verified
 * now reports the `error` arm, so "null means no affordance" no longer covers
 * every host this method cannot serve. Two mechanisms replace it, and both are
 * load-bearing - neither is defence in depth for the other. The client must not
 * draw a retry affordance for `trust-unavailable` (see
 * `providerManagedInstallErrorReasonSchema`), and a host with no install
 * machinery must REFUSE this call with a typed error rather than answering
 * `managedInstallState: null`, which is indistinguishable from success on a
 * pack that is simply absent and turns a click into a silent no-op forever.
 */
export const providersEnsurePackV10 = defineRpcContract({
  method: "providers.ensurePack",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersEnsurePackRequestSchema,
  responseSchema: providersEnsurePackResponseSchema,
});

export const providersEnsurePackV11 = defineRpcContract({
  method: "providers.ensurePack",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersEnsurePackRequestSchemaV11,
  responseSchema: providersEnsurePackResponseSchema,
});

export const providersEnsurePackUpgradeV10ToV11 = defineUpgradePath<
  typeof providersEnsurePackV10,
  typeof providersEnsurePackV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersSetEnabledV10 = defineRpcContract({
  method: "providers.setEnabled",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetEnabledRequestSchemaV10,
  responseSchema: providersSetEnabledResponseSchemaV10,
});

export const providersSetEnabledV20 = defineRpcContract({
  method: "providers.setEnabled",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersSetEnabledRequestSchemaV20,
  responseSchema: providersSetEnabledResponseSchemaV20,
});

export const providersSetEnabledUpgradeV1ToV2 = defineUpgradePath<
  typeof providersSetEnabledV10,
  typeof providersSetEnabledV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

// v2.1 adds `profileAction` (discriminated rename/remove/recolor of a profile) to
// the request - folded onto this existing "administer this provider's
// configuration" mutation instead of standalone `providers.renameProfile` /
// `removeProfile` / `recolorProfile` methods, because a new method name fatally fails the
// released-peer equal-set handshake (see `worktree.listBindingsForEpic@1.1`'s
// note and `released-surface-compat.test.ts`). Chosen over the other
// provider.* mutations because its response already returns the full
// `ProviderCliState` (so the mutated `profiles[]` is visible for free) and
// it is already the closest thing to a generic per-provider admin action -
// the CLI-path (`setSelection`/`addCustomPath`), credential
// (`setApiKey`/`clearApiKey`), and login-lifecycle (`startLogin`/
// `awaitLogin`/`cancelLogin`) methods all have narrower, unrelated
// semantics. `recolor` rides the same profile-management surface because
// profile colors are host-owned profile metadata. That surface is no longer
// unreleased - `providers.setEnabled` and `providers.setProfileEnabled` are
// both in `released-baseline-surface.json` - so it grows by new minors,
// never in place. `profileAction:
// null` is byte-identical to today's plain enable/disable request, so a v2.0
// client is unaffected.
export const providersSetEnabledV21 = defineRpcContract({
  method: "providers.setEnabled",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersSetEnabledRequestSchemaV21,
  responseSchema: providersSetEnabledResponseSchema,
});

export const providersSignOutProfileV10 = defineRpcContract({
  method: "providers.signOutProfile",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSignOutProfileRequestSchema,
  responseSchema: providersSignOutProfileResponseSchema,
});

/**
 * Off the released floor (`degrade: unsupported`): an older host refuses this call
 * alone, and the handshake with a released peer is unchanged.
 */
export const providersAnswerProfileNameV10 = defineRpcContract({
  method: "providers.answerProfileName",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersAnswerProfileNameRequestSchema,
  responseSchema: providersAnswerProfileNameResponseSchema,
});

export const providersSetProfileEnabledV10 = defineRpcContract({
  method: "providers.setProfileEnabled",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetProfileEnabledRequestSchema,
  responseSchema: providersSetProfileEnabledResponseSchema,
});

export const providersSetProfileEnabledV11 = defineRpcContract({
  method: "providers.setProfileEnabled",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: providersSetProfileEnabledRequestSchemaV11,
  responseSchema: providersSetProfileEnabledResponseSchema,
});

export const providersSetProfileEnabledUpgradeV10ToV11 = defineUpgradePath<
  typeof providersSetProfileEnabledV10,
  typeof providersSetProfileEnabledV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * Brand-new v1.0 methods, registered like `providers.submitLoginCode` below:
 * outside `RELEASED_FLOOR_METHOD_NAMES` with `degrade: { kind: "unsupported" }`,
 * because a new method NAME is handshake-fatal against a released peer.
 *
 * These could NOT have ridden `providers.setApiKey` as a `profileId` field
 * instead - see `providersSetProfileApiKeyRequestSchema`'s note. That method is
 * ON the floor, so the scope would be projected away against a floor peer and
 * the key would silently be stored provider-wide.
 *
 * Missing-peer behavior is safe by construction: a host that predates these
 * also predates `ProviderProfile.apiKey`, so every profile it reports carries
 * `apiKey: null` ("unknown") and the client draws no paste form to call them
 * from. The degrade arm covers a client that calls anyway with per-call
 * upgrade guidance rather than a dead handshake.
 */
export const providersSetProfileApiKeyV10 = defineRpcContract({
  method: "providers.setProfileApiKey",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetProfileApiKeyRequestSchema,
  responseSchema: providersSetProfileApiKeyResponseSchema,
});

export const providersClearProfileApiKeyV10 = defineRpcContract({
  method: "providers.clearProfileApiKey",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClearProfileApiKeyRequestSchema,
  responseSchema: providersClearProfileApiKeyResponseSchema,
});

export const providersSetEnabledUpgradeV20ToV21 = defineUpgradePath<
  typeof providersSetEnabledV20,
  typeof providersSetEnabledV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => ({
    ...request,
    profileAction: null,
  }),
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

// A 2.1 caller names no environment profile: the upgrade fills null and the app
// expects no proposal. A 2.2 request re-parses onto 2.1, whose actions strip the key.
export const providersSetEnabledV22 = defineRpcContract({
  method: "providers.setEnabled",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersSetEnabledRequestSchemaV22,
  responseSchema: providersSetEnabledResponseSchema,
});

export const providersSetEnabledV23 = defineRpcContract({
  method: "providers.setEnabled",
  schemaVersion: { major: 2, minor: 3 } as const,
  requestSchema: providersSetEnabledRequestSchemaV23,
  responseSchema: providersSetEnabledResponseSchema,
});

export const providersSetEnabledUpgradeV22ToV23 = defineUpgradePath<
  typeof providersSetEnabledV22,
  typeof providersSetEnabledV23
>({
  from: { major: 2, minor: 2 },
  to: { major: 2, minor: 3 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

function profileActionV22(
  action: ProviderProfileAction,
): ProviderProfileActionV22 {
  switch (action.type) {
    case "rename":
    case "recolor":
      return { ...action, environmentProfileId: null };
    case "remove":
    case "acknowledgeAmbientDrift":
      return action;
  }
}

export const providersSetEnabledUpgradeV21ToV22 = defineUpgradePath<
  typeof providersSetEnabledV21,
  typeof providersSetEnabledV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  upgradeRequest: (request) => ({
    ...request,
    profileAction:
      request.profileAction === null
        ? null
        : profileActionV22(request.profileAction),
  }),
  upgradeResponse: (response) => response,
});

// Used directly by
// `provider-profiles-compat.test.ts` to assert `profileAction` never reaches a
// v1.0 caller; the registered `downgradePathsFromLatest` bridge is
// `providersSetEnabledDowngradeV23ToV10` below.
export const providersSetEnabledDowngradeV2ToV1 = defineDowngradePath<
  typeof providersSetEnabledV21,
  typeof providersSetEnabledV10
>({
  from: { major: 2, minor: 1 },
  to: { major: 1, minor: 0 },
  // Drop `profileAction` before the parse: `providersSetEnabledRequestSchemaV10`
  // is a strict object that never learned it, so passing the full request
  // through would fail the strict parse and drop the whole downgrade.
  downgradeRequest: (request) => {
    const { profileAction, ...legacyRequest } = request;
    return downgradeProviderRequestForV10(
      providersSetEnabledRequestSchemaV10,
      legacyRequest,
    );
  },
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersSetEnabledResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersSetEnabledDowngradeV21ToV20 = defineDowngradePath<
  typeof providersSetEnabledV21,
  typeof providersSetEnabledV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({
    ok: true,
    value: providersSetEnabledRequestSchemaV20.parse({
      providerId: request.providerId,
      enabled: request.enabled,
    }),
  }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersSetEnabledResponseSchemaV20.parse({ state }),
    };
  },
});

// 1.0's strict request refuses any key but `providerId` and `enabled`.
export const providersSetEnabledDowngradeV22ToV10 = defineDowngradePath<
  typeof providersSetEnabledV22,
  typeof providersSetEnabledV10
>({
  from: { major: 2, minor: 2 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(providersSetEnabledRequestSchemaV10, {
      providerId: request.providerId,
      enabled: request.enabled,
    }),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersSetEnabledResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersSetEnabledDowngradeV23ToV10 = defineDowngradePath<
  typeof providersSetEnabledV23,
  typeof providersSetEnabledV10
>({
  from: { major: 2, minor: 3 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) => {
    if (
      request.expectedLocalBindingVersion !== undefined ||
      request.expectedLocalMaterialRevision !== undefined
    ) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message: "The host cannot verify the local profile binding.",
        },
      };
    }
    return providersSetEnabledDowngradeV22ToV10.downgradeRequest(request);
  },
  downgradeResponse: providersSetEnabledDowngradeV22ToV10.downgradeResponse,
});

export const providersBeginApiKeyChangeV10 = defineRpcContract({
  method: "providers.beginApiKeyChange",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersBeginApiKeyChangeRequestSchema,
  responseSchema: providersBeginApiKeyChangeResponseSchema,
});

export const providersSettleApiKeyChangeV10 = defineRpcContract({
  method: "providers.settleApiKeyChange",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSettleApiKeyChangeRequestSchema,
  responseSchema: providersSettleApiKeyChangeResponseSchema,
});

export const providersSetApiKeyV10 = defineRpcContract({
  method: "providers.setApiKey",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetApiKeyRequestSchemaV10,
  responseSchema: providersSetApiKeyResponseSchemaV10,
});

export const providersSetApiKeyV20 = defineRpcContract({
  method: "providers.setApiKey",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersSetApiKeyRequestSchema,
  responseSchema: providersSetApiKeyResponseSchemaV20,
});

export const providersSetApiKeyUpgradeV1ToV2 = defineUpgradePath<
  typeof providersSetApiKeyV10,
  typeof providersSetApiKeyV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

export const providersSetApiKeyV21 = defineRpcContract({
  method: "providers.setApiKey",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersSetApiKeyRequestSchema,
  responseSchema: providersSetApiKeyResponseSchema,
});

export const providersSetApiKeyUpgradeV20ToV21 = defineUpgradePath<
  typeof providersSetApiKeyV20,
  typeof providersSetApiKeyV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersSetApiKeyDowngradeV21ToV20 = defineDowngradePath<
  typeof providersSetApiKeyV21,
  typeof providersSetApiKeyV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersSetApiKeyResponseSchemaV20.parse({ state }),
    };
  },
});

export const providersSetApiKeyDowngradeV21ToV10 = defineDowngradePath<
  typeof providersSetApiKeyV21,
  typeof providersSetApiKeyV10
>({
  from: { major: 2, minor: 1 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(providersSetApiKeyRequestSchemaV10, request),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersSetApiKeyResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersClearApiKeyV10 = defineRpcContract({
  method: "providers.clearApiKey",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersClearApiKeyRequestSchemaV10,
  responseSchema: providersClearApiKeyResponseSchemaV10,
});

export const providersClearApiKeyV20 = defineRpcContract({
  method: "providers.clearApiKey",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersClearApiKeyRequestSchema,
  responseSchema: providersClearApiKeyResponseSchemaV20,
});

export const providersClearApiKeyUpgradeV1ToV2 = defineUpgradePath<
  typeof providersClearApiKeyV10,
  typeof providersClearApiKeyV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

export const providersClearApiKeyV21 = defineRpcContract({
  method: "providers.clearApiKey",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersClearApiKeyRequestSchema,
  responseSchema: providersClearApiKeyResponseSchema,
});

export const providersClearApiKeyUpgradeV20ToV21 = defineUpgradePath<
  typeof providersClearApiKeyV20,
  typeof providersClearApiKeyV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersClearApiKeyDowngradeV21ToV20 = defineDowngradePath<
  typeof providersClearApiKeyV21,
  typeof providersClearApiKeyV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersClearApiKeyResponseSchemaV20.parse({ state }),
    };
  },
});

export const providersClearApiKeyDowngradeV21ToV10 = defineDowngradePath<
  typeof providersClearApiKeyV21,
  typeof providersClearApiKeyV10
>({
  from: { major: 2, minor: 1 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(
      providersClearApiKeyRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersClearApiKeyResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersSetEnvOverrideV10 = defineRpcContract({
  method: "providers.setEnvOverride",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersSetEnvOverrideRequestSchemaV10,
  responseSchema: providersSetEnvOverrideResponseSchemaV10,
});

export const providersSetEnvOverrideV20 = defineRpcContract({
  method: "providers.setEnvOverride",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersSetEnvOverrideRequestSchemaV21,
  responseSchema: providersSetEnvOverrideResponseSchemaV20,
});

export const providersSetEnvOverrideUpgradeV1ToV2 = defineUpgradePath<
  typeof providersSetEnvOverrideV10,
  typeof providersSetEnvOverrideV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

export const providersSetEnvOverrideV21 = defineRpcContract({
  method: "providers.setEnvOverride",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersSetEnvOverrideRequestSchemaV21,
  responseSchema: providersSetEnvOverrideResponseSchema,
});

export const providersSetEnvOverrideUpgradeV20ToV21 = defineUpgradePath<
  typeof providersSetEnvOverrideV20,
  typeof providersSetEnvOverrideV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersSetEnvOverrideDowngradeV21ToV20 = defineDowngradePath<
  typeof providersSetEnvOverrideV21,
  typeof providersSetEnvOverrideV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersSetEnvOverrideResponseSchemaV20.parse({ state }),
    };
  },
});

export const providersSetEnvOverrideV22 = defineRpcContract({
  method: "providers.setEnvOverride",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: providersSetEnvOverrideRequestSchema,
  responseSchema: providersSetEnvOverrideResponseSchema,
});

export const providersSetEnvOverrideUpgradeV21ToV22 = defineUpgradePath<
  typeof providersSetEnvOverrideV21,
  typeof providersSetEnvOverrideV22
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 2 },
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const providersSetEnvOverrideDowngradeV22ToV10 = defineDowngradePath<
  typeof providersSetEnvOverrideV22,
  typeof providersSetEnvOverrideV10
>({
  from: { major: 2, minor: 2 },
  to: { major: 1, minor: 0 },
  // The strict 1.0 line refuses the grant key, so it is dropped first.
  downgradeRequest: ({ executableWriteGrant: _grant, ...request }) =>
    downgradeProviderRequestForV10(
      providersSetEnvOverrideRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersSetEnvOverrideResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const providersDeleteEnvOverrideV10 = defineRpcContract({
  method: "providers.deleteEnvOverride",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersDeleteEnvOverrideRequestSchemaV10,
  responseSchema: providersDeleteEnvOverrideResponseSchemaV10,
});

export const providersDeleteEnvOverrideV20 = defineRpcContract({
  method: "providers.deleteEnvOverride",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersDeleteEnvOverrideRequestSchema,
  responseSchema: providersDeleteEnvOverrideResponseSchemaV20,
});

export const providersDeleteEnvOverrideUpgradeV1ToV2 = defineUpgradePath<
  typeof providersDeleteEnvOverrideV10,
  typeof providersDeleteEnvOverrideV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: upgradeProviderStateFromV10(response.state),
  }),
});

export const providersDeleteEnvOverrideV21 = defineRpcContract({
  method: "providers.deleteEnvOverride",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: providersDeleteEnvOverrideRequestSchema,
  responseSchema: providersDeleteEnvOverrideResponseSchema,
});

export const providersDeleteEnvOverrideUpgradeV20ToV21 = defineUpgradePath<
  typeof providersDeleteEnvOverrideV20,
  typeof providersDeleteEnvOverrideV21
>({
  from: { major: 2, minor: 0 },
  to: { major: 2, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    state: {
      ...response.state,
      profiles: [],
      loginCapability: upgradeLoginCapabilityFromV10(
        response.state.loginCapability,
      ),
    },
  }),
});

export const providersDeleteEnvOverrideDowngradeV21ToV20 = defineDowngradePath<
  typeof providersDeleteEnvOverrideV21,
  typeof providersDeleteEnvOverrideV20
>({
  from: { major: 2, minor: 1 },
  to: { major: 2, minor: 0 },
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => {
    const state = downgradeProviderCliStateToMutationV20(response.state);
    return {
      ok: true,
      value: providersDeleteEnvOverrideResponseSchemaV20.parse({ state }),
    };
  },
});

export const providersDeleteEnvOverrideDowngradeV21ToV10 = defineDowngradePath<
  typeof providersDeleteEnvOverrideV21,
  typeof providersDeleteEnvOverrideV10
>({
  from: { major: 2, minor: 1 },
  to: { major: 1, minor: 0 },
  downgradeRequest: (request) =>
    downgradeProviderRequestForV10(
      providersDeleteEnvOverrideRequestSchemaV10,
      request,
    ),
  downgradeResponse: (response) => {
    const state = downgradeProviderStateForV10(response.state);
    if (!state.ok) return state;
    return {
      ok: true,
      value: providersDeleteEnvOverrideResponseSchemaV10.parse({
        state: state.value,
      }),
    };
  },
});

export const worktreeListBindingsForEpicV10 = defineRpcContract({
  method: "worktree.listBindingsForEpic",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: worktreeListBindingsForEpicRequestSchema,
  responseSchema: worktreeListBindingsForEpicResponseSchema,
});

// v1.1 adds `folderlessCwd` - the host-owned fallback cwd for terminal
// launches on an epic with no bound workspace rows. Folded onto this existing
// method instead of a standalone `terminal.defaultCwd` so the wire method-set
// stays identical to v1.0.0 - a new method name fatally fails the equal-set
// handshake against an already-shipped host. See the RPC backward-compat
// decision log.
export const worktreeListBindingsForEpicV11 = defineRpcContract({
  method: "worktree.listBindingsForEpic",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: worktreeListBindingsForEpicRequestSchema,
  responseSchema: worktreeListBindingsForEpicResponseSchemaV11,
});

// Additive upgrade from v1.0: an old host that predates folderless workspaces,
// so there is no fallback cwd to synthesize - `null` tells the picker to keep
// its folderless launch action disabled. The newer side runs this when
// bridging a v1.0 peer up to canonical (host: inbound v1.0 request; client:
// inbound v1.0 response).
export const worktreeListBindingsForEpicUpgradeV10ToV11 = defineUpgradePath<
  typeof worktreeListBindingsForEpicV10,
  typeof worktreeListBindingsForEpicV11
>({
  from: worktreeListBindingsForEpicV10.schemaVersion,
  to: worktreeListBindingsForEpicV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    rows: response.rows,
    folderlessCwd: null,
  }),
});

// v1.2 adds per-row `isGitResolvePending`, the host's authoritative signal
// that a row's git facts (`isGitRepo` and the `missing_worktree_path` reason
// derived from it) are still an unverified placeholder - pickers render such
// rows as pending ("checking") instead of dead.
export const worktreeListBindingsForEpicV12 = defineRpcContract({
  method: "worktree.listBindingsForEpic",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: worktreeListBindingsForEpicRequestSchema,
  responseSchema: worktreeListBindingsForEpicResponseSchemaV12,
});

// Additive upgrade from v1.1: a v1.1 host has no pending concept and never
// emits a signal that would later clear it, so every bridged row is stamped
// `isGitResolvePending: false` - the old host's answer is authoritative and
// must render as-is (its truthful `not git` / `missing` label, and the
// recoverable empty-state), NOT as perpetual "checking". Bridging to `true`
// would strand every correctly-resolved old-host row in a pending state that
// never converges against a v1.1 host.
export const worktreeListBindingsForEpicUpgradeV11ToV12 = defineUpgradePath<
  typeof worktreeListBindingsForEpicV11,
  typeof worktreeListBindingsForEpicV12
>({
  from: worktreeListBindingsForEpicV11.schemaVersion,
  to: worktreeListBindingsForEpicV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    rows: response.rows.map((row) => ({
      ...row,
      isGitResolvePending: false,
    })),
  }),
});

export const worktreeListBindingsForEpicV13 = defineRpcContract({
  method: "worktree.listBindingsForEpic",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: worktreeListBindingsForEpicRequestSchemaV13,
  responseSchema: worktreeListBindingsForEpicResponseSchemaV12,
});

export const worktreeListBindingsForEpicUpgradeV12ToV13 = defineUpgradePath<
  typeof worktreeListBindingsForEpicV12,
  typeof worktreeListBindingsForEpicV13
>({
  from: worktreeListBindingsForEpicV12.schemaVersion,
  to: worktreeListBindingsForEpicV13.schemaVersion,
  upgradeRequest: (request) => ({ ...request, purpose: "git" }),
  upgradeResponse: (response) => response,
});

// Note: git contract definitions are imported from git-contracts.ts above
// and registered inline in hostRpcRegistry and hostStreamRpcRegistry below.

// v1.1 folds the 4 standalone workspace-picker methods (T14) onto
// `workspace.prepareFolders` instead of shipping new names (T18) - see the
// RPC backward-compat decision log. An older peer's request only ever
// carries the "prepare" shape, so the bridge maps it 1:1 onto the new
// `operation` envelope; a v1.0 peer's response likewise only ever carried
// `folders`/`repoIdentifiers`, so the new operation-specific fields default
// to `null`.
export const workspacePrepareFoldersUpgradeV10ToV11 = defineUpgradePath<
  typeof workspacePrepareFoldersV10,
  typeof workspacePrepareFoldersV11
>({
  from: workspacePrepareFoldersV10.schemaVersion,
  to: workspacePrepareFoldersV11.schemaVersion,
  upgradeRequest: (request) => ({
    operation: "prepare",
    folderPaths: request.folderPaths,
    path: null,
  }),
  upgradeResponse: (response) => ({
    operation: "prepare",
    folders: response.folders,
    repoIdentifiers: response.repoIdentifiers,
    homeDir: null,
    validation: null,
    recentWorkspaces: null,
  }),
});

export const workspacePrepareFoldersUpgradeV11ToV12 = defineUpgradePath<
  typeof workspacePrepareFoldersV11,
  typeof workspacePrepareFoldersV12
>({
  from: workspacePrepareFoldersV11.schemaVersion,
  to: workspacePrepareFoldersV12.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    bumpRecency: request.operation === "recordRecentWorkspace" ? true : null,
  }),
  upgradeResponse: (response) => response,
});

export const workspacePrepareFoldersUpgradeV12ToV13 = defineUpgradePath<
  typeof workspacePrepareFoldersV12,
  typeof workspacePrepareFoldersV13
>({
  from: workspacePrepareFoldersV12.schemaVersion,
  to: workspacePrepareFoldersV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const workspacePrepareFoldersUpgradeV13ToV14 = defineUpgradePath<
  typeof workspacePrepareFoldersV13,
  typeof workspacePrepareFoldersV14
>({
  from: workspacePrepareFoldersV13.schemaVersion,
  to: workspacePrepareFoldersV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const workspaceBrowseFoldersUpgradeV10ToV11 = defineUpgradePath<
  typeof workspaceBrowseFoldersV10,
  typeof workspaceBrowseFoldersV11
>({
  from: workspaceBrowseFoldersV10.schemaVersion,
  to: workspaceBrowseFoldersV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    entries: response.entries.map((entry) => ({
      ...entry,
      hidden: entry.name.startsWith("."),
    })),
  }),
});

const HOST_RPC_REGISTRY_BASE_DEFINITION = {
  "browser.catalog.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserCatalogReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "browser.savedLoginSites": {
    // Settings > Browser's "Sites with saved logins" list (keychain refactor
    // ticket 10). Off `RELEASED_FLOOR_METHOD_NAMES` because it is OPTIONAL,
    // not because it is unreleased: `browser.savedLoginSites` is in
    // `released-baseline-surface.json`, so `@1.0` is frozen. (This said "the
    // whole saved-logins surface is unreleased" until that release.) It rides
    // the optional-capability channel: a host that predates it advertises
    // nothing,
    // and the client renders the group without the list rather than failing the
    // connection. Read-only and names-only; the clearing half is the
    // `clearSite` frame on `browser.sessions`, which needs the elected-desktop
    // gate a unary RPC has no notion of.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserSavedLoginSitesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserSavedLoginSitesV20,
          upgradeFromPreviousVersion: browserSavedLoginSitesUpgrade,
        },
      },
      downgradePathsFromLatest: { 1: browserSavedLoginSitesDowngrade },
    },
  },
  // Machine-user-global config store capabilities. None were part of the
  // released method floor, so a peer that predates them advertises neither
  // handler nor capability; clients feature-detect and render their explicit
  // unsupported state rather than making the whole connection incompatible.
  // The `auto` permission mode's two host-scoped settings, the per-provider
  // judge switch, and the recent-decisions log. All optional-capability
  // methods with an `unsupported` degrade - see `auto-mode/contracts.ts` for
  // why none of them may enter `RELEASED_FLOOR_METHOD_NAMES`, and why neither
  // setting could live
  // in the CLI config's `features` block.
  // A team environment's review queue of screened messages, read and decided
  // by a current admin through their own host. Off-floor: a host that
  // predates it does not advertise it, and the client offers no queue.
  "a2aReview.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: a2aReviewListV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "a2aReview.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: a2aReviewReadV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "a2aReview.decide": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: a2aReviewDecideV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Whether Auto screening can be chosen for a team environment's bots, for
  // its settings editor, asked by a current admin through their own host.
  // Off-floor, like the queue.
  "a2aReview.screening.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: a2aReviewScreeningStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "autoJudge.get": {
    degrade: { kind: "unsupported" },
    1: {
      // @1.0 is RELEASED (`host-v1.3.2-staging.39` advertised it), so the
      // Automatic judge's `{ source: "fallback" }` answer opens @1.1 rather
      // than widening it in place. @1.1 is RELEASED too (every host tag from
      // `host-v1.3.2-staging.52` on), so the machine's last judge pick opens
      // @1.2 the same way. @1.2 is spoken by a released desktop (traycer#2162),
      // so the judge's reasoning effort opens @1.3 rather than widening it.
      latestMinor: 3,
      versions: {
        0: {
          contract: autoJudgeGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: autoJudgeGetV11,
          upgradeFromPreviousVersion: autoJudgeGetUpgradeV10ToV11,
          // `effective` gains the `fallback` arm over 1.0, which is response
          // VALUE growth, and `blocked` loses its `no-default` member, a
          // replaced arm of the nullable union. Both are emission-gated:
          // host dispatch serves a 1.0 caller
          // `projectAutoJudgeGetResponseToV10`, which maps a fallback answer
          // to "no judge can run" (`effective: null`, `provider-disabled`),
          // never to the Traycer pocket a 1.0 desktop would bill it to.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: autoJudgeGetV12,
          upgradeFromPreviousVersion: autoJudgeGetUpgradeV11ToV12,
          // No `responseGrowthProjectionGated`: `lastSelection` is a new
          // KEY, not value growth, so a 1.1 caller's within-major re-parse
          // strips it, as it does `providers.list@9.1`'s `autoJudge`. A 1.0
          // caller still gets the 1.1 projection, which builds its answer
          // field by field and so never copies the key.
        },
        3: {
          contract: autoJudgeGetV13,
          upgradeFromPreviousVersion: autoJudgeGetUpgradeV12ToV13,
          // `selection` / `lastSelection` gain the `reasoningEffort` KEY (the
          // judge's effort). A new key is structural growth, not value
          // growth: a <=1.2 caller's non-strict decode drops it, and the 1.0
          // projection strips it on its way down, so no gate is declared.
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "autoJudge.set": {
    degrade: { kind: "unsupported" },
    1: {
      // Same line, same reasons, as `autoJudge.get`: the echo reports the
      // judge the new selection resolves to, (@1.2) the last pick this write
      // left, and (@1.3) the effort the selection carries.
      latestMinor: 3,
      versions: {
        0: {
          contract: autoJudgeSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: autoJudgeSetV11,
          upgradeFromPreviousVersion: autoJudgeSetUpgradeV10ToV11,
          // See `autoJudge.get@1.1`; the projection is
          // `projectAutoJudgeSetResponseToV10`.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: autoJudgeSetV12,
          upgradeFromPreviousVersion: autoJudgeSetUpgradeV11ToV12,
          // See `autoJudge.get@1.2`: `lastSelection` is a new key.
        },
        3: {
          contract: autoJudgeSetV13,
          upgradeFromPreviousVersion: autoJudgeSetUpgradeV12ToV13,
          // See `autoJudge.get@1.3`. The request grows by the same key: a
          // <=1.2 save is upgraded with `reasoningEffort: null`, the host's
          // default for the model.
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The host's recent judge decisions (the Permissions > Activity tab).
  // Read-only and host-scoped; a host that predates the log advertises
  // nothing, and the tab renders its unsupported state.
  "autoJudge.listRecent": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: autoJudgeListRecentV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "autoPolicy.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: autoPolicyGetV10,
          upgradeFromPreviousVersion: null,
        },
        // The team policy's state and version.
        1: {
          contract: autoPolicyGetV11,
          upgradeFromPreviousVersion: autoPolicyGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "autoPolicy.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: autoPolicySetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The host's live "Allow in this chat" passes (Permissions > Allowed).
  // Optional capabilities, never floor methods - see
  // `permission-allows/contracts.ts`.
  "permissionAllows.list": {
    degrade: { kind: "unsupported" },
    1: {
      // @1.0 is RELEASED with a strict one-arm union, so the "Always allow"
      // rule row opens @1.1 rather than widening it in place. @1.1 is
      // RELEASED too (every host tag from `host-v2.0.0-staging.507` on), so
      // the rule's `synced` opens @1.2. A new optional KEY, not value growth:
      // a 1.1 caller's schema strips it and its code never reads it, so @1.2
      // needs no projection or `responseGrowthProjectionGated`.
      latestMinor: 2,
      versions: {
        0: {
          contract: permissionAllowsListV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: permissionAllowsListV11,
          upgradeFromPreviousVersion: permissionAllowsListUpgradeV10ToV11,
          // `allows` gains the `rule` arm, response VALUE growth a 1.0
          // caller cannot parse. Emission-gated: host dispatch serves a 1.0
          // caller `projectPermissionAllowsListResponseToV10`, which drops
          // the rule rows.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: permissionAllowsListV12,
          upgradeFromPreviousVersion: permissionAllowsListUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "permissionAllows.remove": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: permissionAllowsRemoveV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "permissionAllows.removeRule": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: permissionAllowsRemoveRuleV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "sandboxSetup.recordTaskStarted": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: sandboxSetupRecordTaskStartedV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configShellGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellGetV11,
          upgradeFromPreviousVersion: configShellGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: configShellSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellSetV11,
          upgradeFromPreviousVersion: configShellSetUpgradeV10ToV11,
        },
        2: {
          contract: configShellSetV12,
          upgradeFromPreviousVersion: configShellSetUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.reset": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configShellResetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellResetV11,
          upgradeFromPreviousVersion: configShellResetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.add": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: configShellAddV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellAddV11,
          upgradeFromPreviousVersion: configShellAddUpgradeV10ToV11,
        },
        2: {
          contract: configShellAddV12,
          upgradeFromPreviousVersion: configShellAddUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.remove": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: configShellRemoveV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellRemoveV11,
          upgradeFromPreviousVersion: configShellRemoveUpgradeV10ToV11,
        },
        2: {
          contract: configShellRemoveV12,
          upgradeFromPreviousVersion: configShellRemoveUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.revertArgs": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: configShellRevertArgsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellRevertArgsV11,
          upgradeFromPreviousVersion: configShellRevertArgsUpgradeV10ToV11,
        },
        2: {
          contract: configShellRevertArgsV12,
          upgradeFromPreviousVersion: configShellRevertArgsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.listDetected": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configShellListDetectedV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configShellListDetectedV11,
          upgradeFromPreviousVersion: configShellListDetectedUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.shell.probe": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configShellProbeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.env.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configEnvListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.env.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configEnvSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configEnvSetV11,
          upgradeFromPreviousVersion: configEnvSetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.env.delete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configEnvDeleteV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.logLevels.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configLogLevelsGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.logLevels.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configLogLevelsSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.browser.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configBrowserGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.browser.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configBrowserSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.sessionNames.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configSessionNamesGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.sessionNames.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: configSessionNamesSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The simulator domain (iOS Simulator / Android Emulator panel). Optional
  // like `config.browser.*`: a host that predates it, or one whose machine
  // can run neither platform, does not advertise these at all, and a client
  // reads that absence as "no simulators here" rather than as a failure.
  "config.simulator.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configSimulatorGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configSimulatorGetV11,
          upgradeFromPreviousVersion: configSimulatorGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.simulator.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configSimulatorSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configSimulatorSetV11,
          upgradeFromPreviousVersion: configSimulatorSetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: simulatorListV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: simulatorListV11,
          upgradeFromPreviousVersion: simulatorListUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.open": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: simulatorOpenV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: simulatorOpenV11,
          upgradeFromPreviousVersion: simulatorOpenUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.close": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: simulatorCloseV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: simulatorCloseV11,
          upgradeFromPreviousVersion: simulatorCloseUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.shutdown": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorShutdownV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.screenshot": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorScreenshotV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: simulatorStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: simulatorStatusV11,
          upgradeFromPreviousVersion: simulatorStatusUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.removeTools": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorRemoveToolsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.detail": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorDetailV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.action": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorActionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Host-wide instance verbs and the catalog relay, new with the `@1.1`
  // simulator minors: optional like the rest, so an older host reports them
  // missing and the client hides what needs them.
  "simulator.instances": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorInstancesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.powerOff": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorPowerOffV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.setKeepRunning": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorSetKeepRunningV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "simulator.catalog.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorCatalogReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.worktrees.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configWorktreesGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configWorktreesGetV11,
          upgradeFromPreviousVersion: configWorktreesGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.worktrees.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configWorktreesSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configWorktreesSetV11,
          upgradeFromPreviousVersion: configWorktreesSetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // 1.1: per-provider values (`overrides`) and the scoped set. The Providers
  // CLI & Args rows render only when BOTH methods negotiate 1.1.
  "config.catalog.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configCatalogGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configCatalogGetV11,
          upgradeFromPreviousVersion: configCatalogGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "config.catalog.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: configCatalogSetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: configCatalogSetV11,
          upgradeFromPreviousVersion: configCatalogSetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "diagnostics.logs.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: diagnosticsLogsListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "diagnostics.logs.tail": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: diagnosticsLogsTailV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.restart": {
    // Restart authority is meaningful only on hosts that can atomically close
    // work admission before testing drain state; older hosts must not emulate
    // it with a racy activity read.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: hostRestartV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostRestartV11,
          upgradeFromPreviousVersion: hostRestartUpgradeV10ToV11,
        },
        2: {
          contract: hostRestartV12,
          upgradeFromPreviousVersion: hostRestartUpgradeV11ToV12,
        },
        3: {
          contract: hostRestartV13,
          upgradeFromPreviousVersion: hostRestartUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.identity.get": {
    // The host is the master copy of its own name. An older host has no reader
    // for `host-name.json` at all, so there is nothing to degrade to on-box -
    // clients fall back to the registry `displayName` instead.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostIdentityGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.identity.set": {
    // Renaming over RPC requires the host-side writer; on an older host the
    // desktop's direct-file path is the only writer, and it is local-only.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostIdentitySetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.doctor": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostDoctorV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // v1.1 adds the tri-state catalog override and the resolved-inclusion +
  // provenance the Settings copy reads. A minor, not a major: the request
  // only grows a third (absent) state on an already-optional key and the `ok`
  // response only gains fields, so `upgradeFromPreviousVersion` is the whole
  // bridge and no `downgradePathsFromLatest` entry is warranted - those cross
  // majors. A v1.0 peer keeps stable-only default semantics; provenance is
  // reported only where v1.1 is negotiated.
  "host.update.check": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: hostUpdateCheckV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostUpdateCheckV11,
          upgradeFromPreviousVersion: hostUpdateCheckUpgradeV10ToV11,
        },
        2: {
          contract: hostUpdateCheckV12,
          upgradeFromPreviousVersion: hostUpdateCheckUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.update.install": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: hostUpdateInstallV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostUpdateInstallV11,
          upgradeFromPreviousVersion: hostUpdateInstallUpgradeV10ToV11,
          // The `dispatch-indeterminate` arm is response VALUE growth: a `@1.0`
          // peer parses with its own schema, and a discriminated union refuses
          // an unknown discriminator outright rather than ignoring it. So the
          // arm is only safe if the host never sends it to such a peer, and
          // this annotation is the reviewed claim that it does not.
          //
          // ⚠ TODAY THE CLAIM IS TRIVIALLY TRUE AND TOMORROW IT IS AN
          // OBLIGATION. Nothing emits this arm yet — Ticket 06 added the
          // decoder only, so that no `@1.1` peer generation exists that knows
          // `attemptId` and cannot decode "there is no attempt id for this
          // dispatch". When Ticket 07 wires the executor ACK and starts
          // EMITTING it, that resolver must derive the arm from the version the
          // caller negotiated and emit `cli-failed` (or whatever the ruling
          // settles) to a `@1.0` caller. A post-hoc filter is not sufficient
          // and neither is "we only call it from new clients": the validator
          // cannot check this, which is exactly why it is written down here.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: hostUpdateInstallV12,
          upgradeFromPreviousVersion: hostUpdateInstallUpgradeV11ToV12,
        },
        3: {
          contract: hostUpdateInstallV13,
          upgradeFromPreviousVersion: hostUpdateInstallUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The two BOUND update dispatches: brand-new v1.0, outside
  // `RELEASED_FLOOR_METHOD_NAMES`, `unsupported` degrade — the same shape as
  // the OS-service methods below, and here the degrade arm is the whole
  // authorization story. A host that predates these simply lacks them, the
  // client feature-detects at handshake and keeps the legacy Restart / Force
  // update routes, and no request is ever projected onto an older shape that
  // would drop the intent and run a plain install instead.
  //
  // Registered as two methods rather than one taking an intent verb for the
  // reason the OS-service trio is: they are two different authorizations
  // ("restart into bytes already placed" vs "carry on with whatever this
  // attempt was authorized to do"), and one capability answer over both would
  // make a host's support for either indistinguishable from support for both.
  //
  // `@1.1` adds the OPTIONAL `expected {generation, sequence}` to both, so the
  // caller can say which position of the attempt it observed. A minor, on
  // `host.update.check@1.1`'s reasoning: the request only grows an optional
  // key and the response is untouched, so `upgradeFromPreviousVersion` is the
  // whole bridge (and here it is the identity) and no
  // `downgradePathsFromLatest` entry is warranted — those cross majors. `@1.0`
  // binds the FROZEN request shape, which is what makes the key structurally
  // absent for a released peer rather than filtered out after the fact.
  "host.update.activate": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostUpdateActivateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostUpdateActivateV11,
          upgradeFromPreviousVersion: hostUpdateActivateUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.update.continue": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostUpdateContinueV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostUpdateContinueV11,
          upgradeFromPreviousVersion: hostUpdateContinueUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.getInstallationInfo": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostGetInstallationInfoV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostGetInstallationInfoV11,
          upgradeFromPreviousVersion: hostGetInstallationInfoUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The three OS-service methods: brand-new v1.0, outside
  // `RELEASED_FLOOR_METHOD_NAMES`, `unsupported` degrade. A host that predates
  // them simply lacks them and the client hides the OS service section on the
  // handshake answer rather than offering buttons that cannot land. Registered
  // separately rather than as one `host.service` method taking a verb, because
  // the read is safe to run whenever the section is open and the two writes
  // stop the host — collapsing them would put one capability answer, and one
  // degrade decision, over three very different risks.
  "host.service.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostServiceStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.service.register": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostServiceRegisterV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.service.deregister": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostServiceDeregisterV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.usage.sandboxResources": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostSandboxResourcesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.usage.summary": {
    // Off `RELEASED_FLOOR_METHOD_NAMES` because it is OPTIONAL, not because
    // it is unreleased: `host.usage.summary` is in
    // `released-baseline-surface.json`, so `@1.0` is frozen. (This said
    // "brand-new v1.0 method ... this whole usage-summary surface is
    // unreleased" until `@2.0` needed the truth.) Registered like
    // `snapshots.getLocalStorageSize` above: an old host simply lacks it,
    // and the client feature-detects at handshake and hides the usage
    // surface instead of hitting a fatal mismatch.
    //
    // Each request field opens a major, because the request is `.strict()`
    // and cannot grow within a line: `@2.0` the `plane` selector, `@3.0` the
    // `owner` scope - see `usage-analytics/contracts.ts` and the refusing
    // downgrades registered below.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostUsageSummaryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // A MAJOR rather than a minor, forced by `@1.0`'s request being
    // `.strict()`: an older peer REJECTS an unknown key instead of stripping
    // it, so the additivity gate refuses `plane` as a minor. The `2 -> 1`
    // downgrade REFUSES a request that carries the selector rather than
    // dropping it - dropping would restore the cloud round trip the selector
    // exists to prevent, and the answer would be indistinguishable from a
    // real one.
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostUsageSummaryV20,
          upgradeFromPreviousVersion: hostUsageSummaryUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: hostUsageSummaryDowngradeV20ToV10,
      },
    },
    // The `owner` scope, a MAJOR for the same `.strict()` reason. Both
    // downgrades REFUSE a request naming an environment: an older host files
    // every fact under a person and would answer with the caller's own usage
    // under the environment's name.
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostUsageSummaryV30,
          upgradeFromPreviousVersion: hostUsageSummaryUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        1: hostUsageSummaryDowngradeV30ToV10,
        2: hostUsageSummaryDowngradeV30ToV20,
      },
    },
    4: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostUsageSummaryV40,
          upgradeFromPreviousVersion: hostUsageSummaryUpgradeV30ToV40,
        },
        1: {
          contract: hostUsageSummaryV41,
          upgradeFromPreviousVersion: hostUsageSummaryUpgradeV40ToV41,
        },
      },
      downgradePathsFromLatest: {
        1: hostUsageSummaryDowngradeV41ToV10,
        2: hostUsageSummaryDowngradeV41ToV20,
        3: hostUsageSummaryDowngradeV41ToV30,
      },
    },
  },
  "lifecycle.claimShutdown": {
    // Hosts predating the lifecycle layer cannot safely emulate a shutdown
    // claim, so reconciliation must re-probe and use its legacy-safe path.
    degrade: { kind: "unsupported" },
    1: {
      // @1.1 adds the additive `intent`, which is how a coordinator tells the
      // host a start follows the stop - the only way the host can know, and
      // what lets it publish its restart tombstone (D5/M1). @1.0 stays
      // installed: its requests upgrade to `intent: "shutdown"`, reproducing
      // today's no-tombstone behaviour exactly.
      latestMinor: 3,
      versions: {
        0: {
          contract: lifecycleClaimShutdownV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: lifecycleClaimShutdownV11,
          upgradeFromPreviousVersion: lifecycleClaimShutdownUpgradeV10ToV11,
        },
        2: {
          contract: lifecycleClaimShutdownV12,
          upgradeFromPreviousVersion: lifecycleClaimShutdownUpgradeV11ToV12,
        },
        // `update-unverified` and `update-unchecked` are refusals @1.2 and
        // below cannot carry: the host answers those callers `busy` instead.
        3: {
          contract: lifecycleClaimShutdownV13,
          upgradeFromPreviousVersion: lifecycleClaimShutdownUpgradeV12ToV13,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "lifecycle.commitShutdown": {
    // A commit token has authority only on the host that granted it; there is
    // no meaningful fallback on an older host.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: lifecycleCommitShutdownV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "lifecycle.releaseShutdown": {
    // Release authority is meaningful only to the host that minted the token;
    // an older host cannot emulate this recovery arm safely.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: lifecycleReleaseShutdownV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.rebindLocalStore": {
    // A pre-durability host cannot repair a refused local WAL safely, so this
    // button is simply absent when its optional protocol method is unsupported.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostRebindLocalStoreV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.consumeRateLimitResetCredit": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersConsumeRateLimitResetCreditV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.readModelRoutes": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersReadModelRoutesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.accountSettings.refresh": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostAccountSettingsRefreshV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.previousAccount.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostPreviousAccountReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.previousAccount.remove": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostPreviousAccountRemoveV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.watch": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsWatch,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.markRead": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsMarkRead,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `@1.1` adds the `home: "local"` partition selector, completing the set a
  // mixed-plane renderer needs: `list@2.2`, `markAllRead@1.1`,
  // `indicatorState@1.1` and now this. The gap mattered because an `@1.0`
  // peer STRIPS the selector and answers plausibly - a clear the caller
  // scoped to the local partition reached the whole origin, and unlike the
  // other three there is nothing to re-read afterwards.
  "host.notifications.clearAll": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostNotificationsClearAll,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostNotificationsClearAllV11,
          upgradeFromPreviousVersion: hostNotificationsClearAllUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.cloudFeed.markRead": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedMarkRead,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.cloudFeed.resolve": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedResolve,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.cloudFeed.markAllRead": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedMarkAllRead,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.cloudFeed.clear": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedClear,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.cloudFeed.clearAll": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedClearAll,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },

  "comments.listThreads": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 6,
      versions: {
        0: {
          contract: commentsListThreadsV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: commentsListThreadsV11,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV10ToV11,
          // The host filters new-kind entries for 1.0 (resolve-by-path answers not-found).
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: commentsListThreadsV12,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV11ToV12,
        },
        // 1.3's `anchorKind` gains `canvas-point` over 1.2's frozen enum,
        // which is response VALUE growth: host dispatch projects a point
        // thread to a whole-artifact anchor for pre-1.3 callers.
        3: {
          contract: commentsListThreadsV13,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV12ToV13,
          responseGrowthProjectionGated: true,
        },
        4: {
          contract: commentsListThreadsV14,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV13ToV14,
        },
        5: {
          contract: commentsListThreadsV15,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV14ToV15,
        },
        6: {
          contract: commentsListThreadsV16,
          upgradeFromPreviousVersion: commentsListThreadsUpgradeV15ToV16,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "comments.setThreadStatus": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: commentsSetThreadStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "snapshots.getLocalStorageSize": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: snapshotsGetLocalStorageSizeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "snapshots.readSnapshotDiff": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: snapshotsReadSnapshotDiffV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "snapshots.clearLocalSnapshots": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: snapshotsClearLocalSnapshotsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.chatFork.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: chatForkGetV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The contents behind an accumulated-change summary on the windowed
  // `chat.subscribe` line, which ships summaries and leaves the file bodies to
  // be fetched on demand. Off-floor, so a GUI meeting an older host falls back
  // to its legacy full-contents-in-snapshot path instead of losing the diff.
  //
  // Registered AHEAD of `chatSubscribeV18`, and that ordering was not an
  // oversight: a stream minor negotiates to the highest the peers share, so
  // registering that one IS the switch to windowed frames - it waited until
  // the renderer could draw placeholder rows and drive viewport hydration. A
  // unary method flips no negotiation - a client that never calls it cannot
  // tell it exists.
  "chat.readAccumulatedFileChange": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatReadAccumulatedFileChangeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.listWaitingRequests": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatListWaitingRequestsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.settleWaitingRequest": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatSettleWaitingRequestV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Older hosts leave the app counting the replies in its loaded rows.
  "chat.unreadReplies": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: chatUnreadRepliesV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Where a cross-tile jump target sits, for the two target kinds a client
  // identifies by walking rendered models - which a COLD row does not have.
  // Off-floor for the same reason as the read above: a GUI meeting an older
  // host degrades to waiting for the row, which on a non-windowed host always
  // arrives because that host serves the whole transcript.
  "chat.locateRow": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: { contract: chatLocateRowV10, upgradeFromPreviousVersion: null },
        // An answer in the positions of Focused view's own index.
        1: {
          contract: chatLocateRowV11,
          upgradeFromPreviousVersion: chatLocateRowUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The messages of one open chat that contain a text. Off-floor: without it
  // find covers the messages the client holds.
  "chat.find": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: { contract: chatFindV10, upgradeFromPreviousVersion: null },
        // A request names the text to match.
        1: {
          contract: chatFindV11,
          upgradeFromPreviousVersion: chatFindUpgradeV10ToV11,
        },
        // A request can name ids to match too.
        2: {
          contract: chatFindV12,
          upgradeFromPreviousVersion: chatFindUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Full-text search over this host's chats. Off-floor: a host without the
  // search index does not advertise it, and the client hides search.
  "chat.search": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 5,
      versions: {
        0: { contract: chatSearchV10, upgradeFromPreviousVersion: null },
        // The `reply` tier and the `person` role filter. Response growth is
        // emission-gated: a 1.0 request cannot name `reply` and the default
        // corpus does not hold it, so no 1.0 caller is sent a `reply` hit.
        1: {
          contract: chatSearchV11,
          upgradeFromPreviousVersion: chatSearchUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
        // A request can leave out either list.
        2: {
          contract: chatSearchV12,
          upgradeFromPreviousVersion: chatSearchUpgradeV11ToV12,
        },
        // Each match says what kind of chat it is in, and of which bot.
        3: {
          contract: chatSearchV13,
          upgradeFromPreviousVersion: chatSearchUpgradeV12ToV13,
        },
        4: {
          contract: chatSearchV14,
          upgradeFromPreviousVersion: chatSearchUpgradeV13ToV14,
        },
        5: {
          contract: chatSearchV15,
          upgradeFromPreviousVersion: chatSearchUpgradeV14ToV15,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Move a chat to this host from another host of its environment, or from a
  // computer in no environment. Off-floor: the client does not offer a host
  // known to lack it as a destination.
  "chat.continueHere": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        2: { contract: chatContinueHereV12, upgradeFromPreviousVersion: null },
        3: {
          contract: chatContinueHereV13,
          upgradeFromPreviousVersion: chatContinueHereUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.give": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: chatGiveV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The five external fallback actions. All off-floor: a client meeting a host
  // without the fallback engine must simply not render the affordance, which is
  // exactly what `unsupported` degradation gives it. Unary rather than stream
  // actions because they name a traversal rather than a subscription - the two
  // that DO need to name their subscription (`fallback.holdForChoice` /
  // `fallback.releaseChoice`) are stream actions for that reason, and the lease
  // token these carry is the bridge between the two transports.
  "chat.fallback.cancel": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackCancelV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.fallback.chooseTarget": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackChooseTargetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `1.1` adds the refusal `detail` beside `rung_unavailable` /
  // `rung_target_unavailable`. A `1.0` client is served by reparsing through
  // the `1.0` response, which strips it; a `1.1` client on a `1.0` host is
  // lifted to `detail: null` by the upgrade path.
  "chat.fallback.runManualRung": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: chatFallbackRunManualRungV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: chatFallbackRunManualRungV11,
          upgradeFromPreviousVersion: chatFallbackRunManualRungUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.fallback.returnToPreferred": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackReturnToPreferredV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // End the hold through the expiry path so the planned step runs and the
  // ladder continues. The countdown card sends it from "Switch now", on a
  // switch plan only: a wait plan draws no "now" button (the countdown flows
  // into waiting by itself; its buttons are "Choose another model…" and "Don't
  // wait"), and a countdown never plans a retry. `unsupported` like its
  // siblings: a client meeting a host without it draws no "Switch now", which
  // is the card that host already renders.
  "chat.fallback.proceed": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackProceedV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Read-only, and the only fallback method that is: it computes what a menu
  // may offer and changes nothing. `unsupported` like its four siblings, so a
  // client meeting an older host renders no destination menu rather than
  // failing - the affordance is absent, not broken.
  "chat.fallback.listTargets": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackListTargetsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFallbackListTargetsV20,
          upgradeFromPreviousVersion: chatFallbackListTargetsUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: chatFallbackListTargetsDowngradeV20ToV10,
      },
    },
  },
} as const;

// Keep each inferred literal below the declaration emitter's serialization
// limit (TS7056). The split preserves every method's exact contract type.
const HOST_RPC_REGISTRY_BASE_MIDDLE_DEFINITION = {
  "agent.gui.listModels": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentGuiListModelsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: agentGuiListModelsV11,
          upgradeFromPreviousVersion: agentGuiListModelsUpgradeV10ToV11,
        },
        2: {
          contract: agentGuiListModelsV12,
          upgradeFromPreviousVersion: agentGuiListModelsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional (non-floor): the Model routing page falls back to the local
  // sign-in's own list on a computer without it.
  "agent.gui.listProviderModels": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListProviderModelsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.gui.listCommands": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentGuiListCommandsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: agentGuiListCommandsV11,
          upgradeFromPreviousVersion: agentGuiListCommandsUpgradeV10ToV11,
        },
        2: {
          contract: agentGuiListCommandsV12,
          upgradeFromPreviousVersion: agentGuiListCommandsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.gui.listAgentSkills": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListAgentSkillsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.gui.getPlan": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiGetPlanV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentCreateV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentCreateV20,
          upgradeFromPreviousVersion: agentCreateUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: { 1: agentCreateDowngradeV20ToV10 },
    },
    3: {
      latestMinor: 3,
      versions: {
        0: {
          contract: agentCreateV30,
          upgradeFromPreviousVersion: agentCreateUpgradeV20ToV30,
        },
        1: {
          contract: agentCreateV31,
          upgradeFromPreviousVersion: agentCreateUpgradeV30ToV31,
        },
        2: {
          contract: agentCreateV32,
          upgradeFromPreviousVersion: agentCreateUpgradeV31ToV32,
        },
        3: {
          contract: agentCreateV33,
          upgradeFromPreviousVersion: agentCreateUpgradeV32ToV33,
        },
      },
      downgradePathsFromLatest: {
        1: agentCreateDowngradeV33ToV10,
        2: agentCreateDowngradeV33ToV20,
      },
    },
  },
  "agent.selectionGuide": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentSelectionGuideV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.selectionGuide.getGlobal": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentSelectionGuideGlobalGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.selectionGuide.getGlobalOnboardingDraft": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentSelectionGuideGlobalOnboardingDraftGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.selectionGuide.setGlobal": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentSelectionGuideGlobalSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.selectionGuide.resetGlobalToDefault": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentSelectionGuideGlobalResetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.listHarnessModels": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListHarnessModelsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 3,
      versions: {
        0: {
          contract: agentListHarnessModelsV20,
          upgradeFromPreviousVersion: agentListHarnessModelsUpgradeV1ToV2,
        },
        1: {
          contract: agentListHarnessModelsV21,
          upgradeFromPreviousVersion: agentListHarnessModelsUpgradeV20ToV21,
        },
        2: {
          contract: agentListHarnessModelsV22,
          upgradeFromPreviousVersion: agentListHarnessModelsUpgradeV21ToV22,
        },
        3: {
          contract: agentListHarnessModelsV23,
          upgradeFromPreviousVersion: agentListHarnessModelsUpgradeV22ToV23,
        },
      },
      downgradePathsFromLatest: {
        1: agentListHarnessModelsDowngradeV2ToV1,
      },
    },
  },
  "agent.resolveMessagePeer": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentResolveMessagePeerV10,
          upgradeFromPreviousVersion: null,
        },
        // @1.1 names the bot of a bot session peer (Tracy Bots T107).
        1: {
          contract: agentResolveMessagePeerV11,
          upgradeFromPreviousVersion: agentResolveMessagePeerUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.resolveReference": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentResolveReferenceV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.sendMessage": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: agentSendMessageV10,
          upgradeFromPreviousVersion: null,
        },
        // @1.1 adds the optional receiving-host `workspace` that binds an
        // unbound receiver (traycer#2421).
        1: {
          contract: agentSendMessageV11,
          upgradeFromPreviousVersion: agentSendMessageUpgradeV10ToV11,
        },
        // @1.2 adds `attachments`: images from the sender's own transcript,
        // named by file name.
        2: {
          contract: agentSendMessageV12,
          upgradeFromPreviousVersion: agentSendMessageUpgradeV11ToV12,
        },
        // @1.3 adds `screening` to the response: a message held for a
        // receiving team's review, with its review id. A caller below 1.3 is
        // refused such a send before anything is held, never answered "sent".
        3: {
          contract: agentSendMessageV13,
          upgradeFromPreviousVersion: agentSendMessageUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.getTranscript": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetTranscriptV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.inbox.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentInboxReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentInboxReadV20,
          upgradeFromPreviousVersion: agentInboxReadUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: { 1: agentInboxReadDowngradeV20ToV10 },
    },
  },
  "agent.stop": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentStopV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Brand-new v1.0 method on the same `degrade: unsupported` channel as
  // `terminal.readOutput` above: a host predating the wrapper fork RPC simply
  // lacks it, so a caller (the CLI) gets per-call upgrade guidance instead of
  // a fatal handshake mismatch.
  "agent.fork": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentForkV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: agentForkV11,
          upgradeFromPreviousVersion: agentForkUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.archive": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentArchiveV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: agentArchiveV11,
          upgradeFromPreviousVersion: agentArchiveUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.listTasks": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 13,
      versions: {
        11: {
          contract: epicListTasksV111,
          upgradeFromPreviousVersion: null,
        },
        12: {
          contract: epicListTasksV112,
          upgradeFromPreviousVersion: epicListTasksUpgradeV111ToV112,
        },
        13: {
          contract: epicListTasksV113,
          upgradeFromPreviousVersion: epicListTasksUpgradeV112ToV113,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.openAssistant": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicOpenAssistantV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.setTaskKind": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicSetTaskKindV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The task move's facts. Optional (non-floor): the overview names a computer
  // without it, and its agents move from their last synced copy.
  "epic.move.sourceFacts": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMoveSourceFactsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.listPinned": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicListPinnedV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.reorderPinned": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicReorderPinnedV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.setPinned": {
    1: {
      // `@1.1`'s `home` is an ADDED OPTIONAL KEY, not value growth over a
      // released enum, so a `@1.0` peer's frozen response schema strips it at
      // parse time and the minor needs no `responseGrowthProjectionGated`.
      // The host still gates emission on the negotiated minor rather than
      // trusting the strip.
      latestMinor: 1,
      versions: {
        0: {
          contract: epicSetPinnedV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicSetPinnedV11,
          upgradeFromPreviousVersion: epicSetPinnedUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.recordViewed": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRecordViewedV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor): batch task-context by id for title resolution.
  // Old peers lack it in their optional manifest; callers get
  // E_HOST_UNSUPPORTED for this call only and degrade to cache-only titles.
  "epic.getTaskContexts": {
    1: {
      latestMinor: 7,
      versions: {
        5: {
          contract: epicGetTaskContextsV15,
          upgradeFromPreviousVersion: null,
        },
        6: {
          contract: epicGetTaskContextsV16,
          upgradeFromPreviousVersion: epicGetTaskContextsUpgradeV15ToV16,
        },
        7: {
          contract: epicGetTaskContextsV17,
          upgradeFromPreviousVersion: epicGetTaskContextsUpgradeV16ToV17,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // `@1.1` carries the local-store create refusal as DATA (`refusal`: kind +
  // message + remedy) instead of throwing it as an `RPC_ERROR` string the
  // client cannot branch on. Added optional KEY, so a `@1.0` peer's frozen
  // response schema strips it - and because a stripped refusal would read as
  // a successful create with a null room, the host gates EMISSION on the
  // negotiated minor and still throws below `@1.1`.
  // `@1.2` carries images BY REFERENCE and the worktree off the response path:
  // two optional request fields on new instances forked down to the
  // initial-message leaf (`attachmentsByHash`, `deferWorktreeProvisioning`),
  // and a refusal enum widened by `missing-attachment-bytes` on this minor's
  // own response instance. A `@1.1` peer's frozen request schema STRIPS both
  // fields - which is why the host resolves hashes only on
  // `(negotiated minor >= 2 AND the flag)`, never on the content alone - and
  // its frozen response enum is the reason the new kind could not be added in
  // place: an unknown `kind` fails that peer's whole response parse.
  "epic.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 7,
      versions: {
        0: {
          contract: epicCreateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicCreateV11,
          upgradeFromPreviousVersion: epicCreateUpgradeV10ToV11,
        },
        2: {
          contract: epicCreateV12,
          upgradeFromPreviousVersion: epicCreateUpgradeV11ToV12,
          // The refusal enum GROWS on the response (`missing-attachment-bytes`),
          // which the validator rejects by default because a `@1.1` peer's
          // frozen enum refuses the value and fails the whole response parse.
          // The claim this flag makes is about the EMITTER and it is the same
          // one `@1.1`'s own refusal already lives under: the resolver emits a
          // refusal only when `ctx.schemaVersion.minor` can carry it
          // (`CREATE_ATTACHMENT_REFUSAL_MINOR = 2` for this kind) and throws
          // for every older peer.
          responseGrowthProjectionGated: true,
        },
        // `owner`: an additive request key a `@1.2`
        // host strips, so a caller sending a team owner requires `@1.3`.
        3: {
          contract: epicCreateV13,
          upgradeFromPreviousVersion: epicCreateUpgradeV12ToV13,
        },
        4: {
          contract: epicCreateV14,
          upgradeFromPreviousVersion: epicCreateUpgradeV13ToV14,
        },
        // v1.5: the folded chat's first message carries the browser-annotation
        // sidecar. A `@1.4` host strips it, so a caller sending one needs `@1.5`.
        5: {
          contract: epicCreateV15,
          upgradeFromPreviousVersion: epicCreateUpgradeV14ToV15,
        },
        6: {
          contract: epicCreateV16,
          upgradeFromPreviousVersion: epicCreateUpgradeV15ToV16,
          // The host throws on a mismatched opening below this minor.
          responseGrowthProjectionGated: true,
        },
        // `@1.7` adds the optional `intent` key; a `< 1.7` peer strips it, and
        // the host throws on uncommitted pre-chat intents below 1.7 instead of
        // returning a stripped `{ roomInfo: null }`.
        7: {
          contract: epicCreateV17,
          upgradeFromPreviousVersion: epicCreateUpgradeV16ToV17,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `@1.1` adds the per-id `home` marker so a client can scope each
  // tombstone the way the deletion was actually scoped. Added optional KEY,
  // not value growth, so a `@1.0` peer's frozen row strips it at parse time.
  "epic.batchDelete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicBatchDeleteV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicBatchDeleteV11,
          upgradeFromPreviousVersion: epicBatchDeleteUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.prepareFolders": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 4,
      versions: {
        0: {
          contract: workspacePrepareFoldersV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: workspacePrepareFoldersV11,
          upgradeFromPreviousVersion: workspacePrepareFoldersUpgradeV10ToV11,
        },
        2: {
          contract: workspacePrepareFoldersV12,
          upgradeFromPreviousVersion: workspacePrepareFoldersUpgradeV11ToV12,
          responseGrowthProjectionGated: true,
        },
        3: {
          contract: workspacePrepareFoldersV13,
          upgradeFromPreviousVersion: workspacePrepareFoldersUpgradeV12ToV13,
          responseGrowthProjectionGated: true,
        },
        4: {
          contract: workspacePrepareFoldersV14,
          upgradeFromPreviousVersion: workspacePrepareFoldersUpgradeV13ToV14,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Additive, post-v1.0.0 optional method: pre-workspace folder browsing for
  // the remote folder picker. A host that predates it simply lacks it: the
  // picker's browse request degrades to E_HOST_UNSUPPORTED and the picker
  // shows update-the-host guidance. It rides the optional-capability channel
  // (`degrade: unsupported`) and stays out of the released floor / baseline
  // surface.
  "workspace.browseFolders": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: workspaceBrowseFoldersV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: workspaceBrowseFoldersV11,
          upgradeFromPreviousVersion: workspaceBrowseFoldersUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.readFile": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceReadFileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Additive, post-v1.0.0 optional method: a host that predates it simply lacks
  // it and the renderer falls back to its local file-tree filter, so it rides
  // the optional-capability channel (`degrade: unsupported`) and stays out of
  // the released floor / baseline surface.
  "workspace.searchPaths": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceSearchPathsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Additive, post-v1.0.0 optional method: scoped code TEXT search. A host that
  // predates it simply lacks it and the renderer disables the text-search flow,
  // so it rides the optional-capability channel (`degrade: unsupported`) and
  // stays out of the released floor / baseline surface.
  "workspace.searchText": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceSearchTextV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionFiles": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionFilesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionFolders": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionFoldersV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionWorktrees": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionWorktreesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionGitRoot": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionGitRootV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionGitBranches": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionGitBranchesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.mentionGitCommits": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceMentionGitCommitsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspace.resolvePathsByRepoIdentifiers": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceResolvePathsByRepoIdentifiersV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.removeRepo": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRemoveRepoV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.mentionEpics": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionEpicsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.mentionSpecs": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionSpecsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.mentionTickets": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionTicketsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.mentionStories": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionStoriesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.mentionReviews": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionReviewsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Added after the released floor was frozen: a host without it lists no
  // HTML artifacts, canvases or files in the picker, and nothing else changes.
  "epic.mentionArtifacts": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMentionArtifactsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.listCollaborators": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicListCollaboratorsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicListCollaboratorsV11,
          upgradeFromPreviousVersion: epicListCollaboratorsUpgradeV10ToV11,
        },
        2: {
          contract: epicListCollaboratorsV12,
          upgradeFromPreviousVersion: epicListCollaboratorsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.createArtifact": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicCreateArtifactV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicCreateArtifactV11,
          upgradeFromPreviousVersion: epicCreateArtifactUpgradeV10ToV11,
        },
        2: {
          contract: epicCreateArtifactV12,
          upgradeFromPreviousVersion: epicCreateArtifactUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.deleteArtifact": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicDeleteArtifactV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicDeleteArtifactV11,
          upgradeFromPreviousVersion: epicDeleteArtifactUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.updateArtifactStatus": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicUpdateArtifactStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicUpdateArtifactStatusV11,
          upgradeFromPreviousVersion: epicUpdateArtifactStatusUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.renameArtifact": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicRenameArtifactV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicRenameArtifactV11,
          upgradeFromPreviousVersion: epicRenameArtifactUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.reparentArtifact": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicReparentArtifactV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicReparentArtifactV11,
          upgradeFromPreviousVersion: epicReparentArtifactUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.continueSubagent": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicContinueSubagentV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicContinueSubagentV11,
          upgradeFromPreviousVersion: epicContinueSubagentUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    // Optional: a host without it cannot continue a subagent at all, and
    // there is no older verb that could stand in. The GUI reads the host's
    // manifest and does not offer the control there.
    degrade: { kind: "unsupported" },
  },
  "epic.createChat": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 9,
      versions: {
        0: {
          contract: epicCreateChatV10,
          upgradeFromPreviousVersion: null,
        },
        // v1.1: `forkSource` widened to name a latest-checkpoint boundary
        // alongside the existing precise one (chat-sync-v2 ticket 34B1), and
        // the PRECISE-boundary variant carries the `sourceOwnerUserId` hint so
        // a cross-host fork's target host can satisfy the cloud tier's owner
        // check for a chat it holds no registry facts about (cross-host fork
        // ticket A1).
        1: {
          contract: epicCreateChatV11,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV10ToV11,
        },
        // v1.2: the `epic.create@1.2` pair of request fields
        // (`initialMessage.attachmentsByHash`, `deferWorktreeProvisioning`) and
        // the first `refusal` this method has carried, over the same `@1.2`
        // refusal instance. `@1.0`/`@1.1` have NO refusal key, so a stripped
        // one would read as a created chat - the host emits it only at a
        // negotiated minor that can carry it.
        2: {
          contract: epicCreateChatV12,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV11ToV12,
        },
        // v1.3: `opencodeLine`, the line "Continue on OpenCode 2" binds the new
        // chat to at creation. A new optional request key; nothing else moves.
        3: {
          contract: epicCreateChatV13,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV12ToV13,
        },
        4: {
          contract: epicCreateChatV14,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV13ToV14,
        },
        // v1.5: the first message carries the browser-annotation sidecar, as a
        // `send` frame does. A `@1.4` host strips it, so a caller sending one
        // needs `@1.5`.
        5: {
          contract: epicCreateChatV15,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV14ToV15,
        },
        // v1.6: `thread`, which opens the chat as a thread of a bot chat in
        // the same task. A `@1.5` host strips it and creates a plain chat, so a
        // caller sending one needs `@1.6`.
        6: {
          contract: epicCreateChatV16,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV15ToV16,
        },
        7: {
          contract: epicCreateChatV17,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV16ToV17,
          // The host throws on a mismatched opening below this minor.
          responseGrowthProjectionGated: true,
        },
        // First Send: inherit unmasked settings. `resolution` is a new key,
        // stripped on projection to older minors, not growth of an old value.
        8: {
          contract: epicCreateChatV18,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV17ToV18,
        },
        // v1.9: the same shapes. A first Send's thread may run on another
        // computer than its bot, and may name its own folders. A `@1.8` host
        // refuses both, so a caller sending either needs `@1.9`.
        9: {
          contract: epicCreateChatV19,
          upgradeFromPreviousVersion: epicCreateChatUpgradeV18ToV19,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.renameChat": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRenameChatV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional (non-floor) capability: settings-only chat update, no send.
  // Old peers lack it in their optional manifest; callers get
  // E_HOST_UNSUPPORTED for this call only and degrade to the legacy
  // persist-on-next-send behavior.
  "epic.updateChatRunSettings": {
    1: {
      latestMinor: 3,
      versions: {
        3: {
          contract: epicUpdateChatRunSettingsV13,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
} as const;

const HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION = {
  "organization.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: { contract: organizationReadV10, upgradeFromPreviousVersion: null },
        1: {
          contract: organizationReadV11,
          upgradeFromPreviousVersion: organizationReadUpgradeV10ToV11,
        },
        2: {
          contract: organizationReadV12,
          upgradeFromPreviousVersion: organizationReadUpgradeV11ToV12,
        },
        3: {
          contract: organizationReadV13,
          upgradeFromPreviousVersion: organizationReadUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "organization.refresh": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: organizationRefreshV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: organizationRefreshV11,
          upgradeFromPreviousVersion: organizationRefreshUpgradeV10ToV11,
        },
        2: {
          contract: organizationRefreshV12,
          upgradeFromPreviousVersion: organizationRefreshUpgradeV11ToV12,
        },
        3: {
          contract: organizationRefreshV13,
          upgradeFromPreviousVersion: organizationRefreshUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "organization.command": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: organizationCommandV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: organizationCommandV11,
          upgradeFromPreviousVersion: organizationCommandUpgradeV10ToV11,
        },
        2: {
          contract: organizationCommandV12,
          upgradeFromPreviousVersion: organizationCommandUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "organization.history": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 4,
      versions: {
        0: {
          contract: organizationHistoryV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: organizationHistoryV11,
          upgradeFromPreviousVersion: organizationHistoryUpgradeV10ToV11,
        },
        2: {
          contract: organizationHistoryV12,
          upgradeFromPreviousVersion: organizationHistoryUpgradeV11ToV12,
        },
        3: {
          contract: organizationHistoryV13,
          upgradeFromPreviousVersion: organizationHistoryUpgradeV12ToV13,
        },
        4: {
          contract: organizationHistoryV14,
          upgradeFromPreviousVersion: organizationHistoryUpgradeV13ToV14,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The signed-in user's environments, personal first then each team,
  // proxied from the cloud. An optional capability, never a floor method -
  // see `environment/contracts.ts`.
  "environment.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentListV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentListV11,
          upgradeFromPreviousVersion: environmentListUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // This host's binding. Optional like `environment.list`.
  "environment.host.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentHostReadV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentHostReadV11,
          upgradeFromPreviousVersion: environmentHostReadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // A named host's binding recorded by authn; `environment.host.read`
  // answers for the serving host.
  "environment.binding.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: environmentBindingReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The hosts of an environment the caller may see. Optional like its
  // siblings.
  "environment.host.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: environmentHostListV10,
          upgradeFromPreviousVersion: null,
        },
        // `enrolledByUserId` and `boundAt` gain null, which `@1.0` cannot
        // carry: the resolver leaves such rows out of a `@1.0` answer.
        1: {
          contract: environmentHostListV11,
          upgradeFromPreviousVersion: environmentHostListUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
        // `hasLocalRow` is a new key: an older caller's reparse strips it.
        2: {
          contract: environmentHostListV12,
          upgradeFromPreviousVersion: environmentHostListUpgradeV11ToV12,
        },
        // Inventory fields (`appVersion`, `desiredVersion`, `updatePolicy`,
        // `updatesExternallyManaged`, `sandboxState`, `overrideCount`,
        // `latestAvailableVersion`) are new optional keys: an older caller's
        // reparse strips them.
        3: {
          contract: environmentHostListV13,
          upgradeFromPreviousVersion: environmentHostListUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The people in an environment, by name and avatar. Optional like its
  // siblings.
  "environment.members": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: environmentMembersV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentMembersV11,
          upgradeFromPreviousVersion: environmentMembersUpgradeV10ToV11,
        },
        2: {
          contract: environmentMembersV12,
          upgradeFromPreviousVersion: environmentMembersUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat.codexGoal": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatCodexGoalV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.prestartRuntime": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatPrestartRuntimeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Served only by a host whose person channel is on: any other host
  // advertises none of it, and the bot list previews from what it holds.
  "courier.lastSends": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: courierLastSendsV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional (non-floor) capability: narrow profile-only update of a chat's
  // persisted run settings - the host patches its own authoritative tuple, so
  // clients never rebuild (and stale-patch) the full tuple to move a chat's
  // profile. Old peers lack it; callers get E_HOST_UNSUPPORTED for this call
  // only and degrade to persist-on-next-send.
  "epic.updateChatProfile": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicUpdateChatProfileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: the only way to ask whether a session
  // import is in flight without subscribing to `sessionImport.run` and thereby
  // attaching to (or starting) one. `unsupported` degrade because a host that
  // predates session import cannot be running an import, and the surface that
  // reads this is hidden anyway when the stream methods are missing.
  "sessionImport.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: sessionImportStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.deleteChat": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicDeleteChatV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicDeleteChatV11,
          upgradeFromPreviousVersion: epicDeleteChatUpgradeV10ToV11,
        },
        2: {
          contract: epicDeleteChatV12,
          upgradeFromPreviousVersion: epicDeleteChatUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Off the released floor, as every new method is: a host without it answers
  // E_HOST_UNSUPPORTED for this call and deletes nothing.
  "epic.deleteChatGroup": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicDeleteChatGroupV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.reparentChat": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicReparentChatV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicReparentChatV11,
          upgradeFromPreviousVersion: epicReparentChatUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional (non-floor) capabilities: making a chat a bot, a worker or a
  // thread (`epic/chat-role-change.ts`). Names of their own rather than a
  // minor of `epic.reparentChat`: a host states the versions of the protocol
  // it is built with, and an optional name only when it has code for it.
  "epic.previewChatRoleChange": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicPreviewChatRoleChangeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.changeChatRole": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicChangeChatRoleV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: on-demand publication coverage for a chat
  // this host OWNS, so the fork dialog can tell a user BEFORE they fork that a
  // cross-host target could not read the transcript. Registered exactly like
  // `epic.setChatArchived` below and for the same reason: decision #15/R4-D2
  // says a new capability must ride a `{major, minor}` bump of an EXISTING
  // method, never a new NAME, because the floor handshake is fail-closed on the
  // method-name SET - a name only one peer knows is fatal for the WHOLE
  // connection, not just for this call. The `degrade: unsupported` strategy is
  // what makes a new name landable at all: it keeps the method OFF
  // `RELEASED_FLOOR_METHOD_NAMES` and OUT of the frozen released-method-names
  // snapshot, so an old peer simply does not advertise it and the caller gets
  // E_HOST_UNSUPPORTED for this call alone. That refusal IS the gate's
  // "unknown" row - the dialog then allows the fork and lets the host-side
  // refusal backstop it, rather than asserting a publication fact it could not
  // read.
  "epic.chatPublicationState": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicChatPublicationStateV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: attaching a task to a team environment
  // before a chat continues on that team's host. A host that predates it
  // answers E_HOST_UNSUPPORTED for this call alone.
  "epic.attachEnvironment": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicAttachEnvironmentV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // No downgrade to `@1.0`: a prepare cannot be sent as an attachment, nor an
    // attachment answered as a prepare.
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicAttachEnvironmentV20,
          upgradeFromPreviousVersion: epicAttachEnvironmentUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor): the host's local History contribution, which the app
  // composes into the server pool's History pages. A host that predates it
  // refuses this call alone; the app then states reduced coverage.
  "epic.localHistory.read": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicLocalHistoryReadV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicLocalHistoryReadV11,
          upgradeFromPreviousVersion: epicLocalHistoryReadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: a chat's appearance, owner only. An old
  // peer answers E_HOST_UNSUPPORTED for this call alone and the caller keeps
  // the appearance it derives from the chat's id.
  "epic.setChatAppearance": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicSetChatAppearanceV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: a bot's description, owner only. An old
  // peer answers E_HOST_UNSUPPORTED and the app leaves the field disabled.
  "epic.setChatDescription": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicSetChatDescriptionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: whether threads' starting messages are
  // still in their bots' chats, answered by the host that owns the bot. An
  // old peer answers E_HOST_UNSUPPORTED and the app claims nothing either way.
  "epic.readThreadStarts": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicReadThreadStartsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicReadThreadStartsV11,
          upgradeFromPreviousVersion: epicReadThreadStartsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional read from the task's selected artifact index.
  "epic.index.read": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capabilities: the artifact index questions
  // (`epic/index-questions.ts`), answered by the computer serving the task's
  // index. An old peer answers E_HOST_UNSUPPORTED and still serves the whole
  // index on `epic.state.subscribe@1`.
  "epic.index.resolvePaths": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexResolvePathsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.index.searchTitles": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexSearchTitlesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.index.summarizeSubtrees": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexSummarizeSubtreesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.index.canExportSelection": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexCanExportSelectionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.index.firstOpenable": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexFirstOpenableV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor): the checked delete (`epic/index-delete.ts`). An old
  // peer answers E_HOST_UNSUPPORTED; it is never stood in for by
  // `epic.deleteArtifact`, which deletes unchecked.
  "epic.index.deleteSubtree": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicIndexDeleteSubtreeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capability: durable host-backed archive toggle for a
  // chat OR terminal-agent record (single method keyed by id). The
  // `degrade: unsupported` strategy EXCLUDES it from the released floor and the
  // released-method-names snapshot - adding it to the floor would be
  // handshake-fatal for existing clients. Old peers lack it in their optional
  // manifest; the caller gets E_HOST_UNSUPPORTED for this call only and hides
  // the archive affordance.
  "epic.setChatArchived": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicSetChatArchivedV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicSetChatArchivedV11,
          upgradeFromPreviousVersion: epicSetChatArchivedUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.prepareArtifactImage": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicPrepareArtifactImageV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.finishArtifactImage": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicFinishArtifactImageV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.updateTitle": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicUpdateTitleV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.grantAccess": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicGrantAccessV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicGrantAccessV11,
          upgradeFromPreviousVersion: epicGrantAccessUpgradeV10ToV11,
        },
        2: {
          contract: epicGrantAccessV12,
          upgradeFromPreviousVersion: epicGrantAccessUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.batchUpdateRoles": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicBatchUpdateRolesV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicBatchUpdateRolesV11,
          upgradeFromPreviousVersion: epicBatchUpdateRolesUpgradeV10ToV11,
        },
        2: {
          contract: epicBatchUpdateRolesV12,
          upgradeFromPreviousVersion: epicBatchUpdateRolesUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.revokeCollaborator": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: epicRevokeCollaboratorV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicRevokeCollaboratorV11,
          upgradeFromPreviousVersion: epicRevokeCollaboratorUpgradeV10ToV11,
        },
        2: {
          contract: epicRevokeCollaboratorV12,
          upgradeFromPreviousVersion: epicRevokeCollaboratorUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.getArtifactShare": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicGetArtifactShareV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.updateArtifactShare": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicUpdateArtifactShareV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.createCommentThread": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 5,
      versions: {
        0: {
          contract: epicCreateCommentThreadV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicCreateCommentThreadV11,
          upgradeFromPreviousVersion: epicCreateCommentThreadUpgradeV10ToV11,
        },
        2: {
          contract: epicCreateCommentThreadV12,
          upgradeFromPreviousVersion: epicCreateCommentThreadUpgradeV11ToV12,
        },
        // 1.3 adds the canvas-point anchor, REQUEST growth only: the GUI
        // refuses a point draft below 1.3, so no projection is needed.
        3: {
          contract: epicCreateCommentThreadV13,
          upgradeFromPreviousVersion: epicCreateCommentThreadUpgradeV12ToV13,
        },
        // 1.4 adds the caller's ids and the element id insert. An older host
        // drops `ids` and mints its own. It drops `insert` but keeps
        // `anchor.elementId` (1.2 and 1.3; below that the whole anchor goes),
        // so it saves a comment on an id it never wrote to the page.
        4: {
          contract: epicCreateCommentThreadV14,
          upgradeFromPreviousVersion: epicCreateCommentThreadUpgradeV13ToV14,
        },
        // 1.5 adds the drawn item a point is on. An older host drops it and
        // saves a comment on the spot, so the app needs no check.
        5: {
          contract: epicCreateCommentThreadV15,
          upgradeFromPreviousVersion: epicCreateCommentThreadUpgradeV14ToV15,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.replyToCommentThread": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicReplyToCommentThreadV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicReplyToCommentThreadV11,
          upgradeFromPreviousVersion: epicReplyToCommentThreadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.editComment": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicEditCommentV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicEditCommentV11,
          upgradeFromPreviousVersion: epicEditCommentUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.deleteComment": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicDeleteCommentV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicDeleteCommentV11,
          upgradeFromPreviousVersion: epicDeleteCommentUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.setCommentThreadResolved": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicSetCommentThreadResolvedV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicSetCommentThreadResolvedV11,
          upgradeFromPreviousVersion:
            epicSetCommentThreadResolvedUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.deleteCommentThread": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicDeleteCommentThreadV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicDeleteCommentThreadV11,
          upgradeFromPreviousVersion: epicDeleteCommentThreadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.listCommentThreads": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 6,
      versions: {
        0: {
          contract: epicListCommentThreadsV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicListCommentThreadsV11,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV10ToV11,
        },
        2: {
          contract: epicListCommentThreadsV12,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV11ToV12,
        },
        // 1.3's `anchorKind` gains `canvas-point` over 1.2's frozen enum,
        // which is response VALUE growth: host dispatch projects a point
        // thread to a whole-artifact anchor for pre-1.3 callers.
        3: {
          contract: epicListCommentThreadsV13,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV12ToV13,
          responseGrowthProjectionGated: true,
        },
        4: {
          contract: epicListCommentThreadsV14,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV13ToV14,
        },
        5: {
          contract: epicListCommentThreadsV15,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV14ToV15,
        },
        6: {
          contract: epicListCommentThreadsV16,
          upgradeFromPreviousVersion: epicListCommentThreadsUpgradeV15ToV16,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "epic.resolveArtifactByPath": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicResolveArtifactByPathV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicResolveArtifactByPathV11,
          upgradeFromPreviousVersion: epicResolveArtifactByPathUpgradeV10ToV11,
          // The host filters new-kind entries for 1.0 (resolve-by-path answers not-found).
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional (non-floor) capability: Epic-scoped artifact search. An old peer
  // lacks it in its optional manifest; callers get E_HOST_UNSUPPORTED for this
  // call only and the sidebar degrades to no search (no cross-Epic fallback).
  "epic.searchArtifacts": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicSearchArtifactsV10,
          upgradeFromPreviousVersion: null,
        },
        // 1.1 adds new artifact kinds; 1.0 is frozen.
        1: {
          contract: epicSearchArtifactsV11,
          upgradeFromPreviousVersion: epicSearchArtifactsUpgradeV10ToV11,
          // The host filters new-kind entries for 1.0 (resolve-by-path answers not-found).
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersions.list": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionsListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersions.getBlob": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionsGetBlobV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersions.restore": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionsRestoreV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.deletedArtifacts.list": {
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicDeletedArtifactsListV20,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.deletedArtifacts.read": {
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicDeletedArtifactsReadV20,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.deletedArtifacts.revive": {
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicDeletedArtifactsReviveV20,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicDeletedArtifactsReviveV21,
          upgradeFromPreviousVersion: epicDeletedArtifactsReviveUpgradeV20ToV21,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.refusedChanges.dismiss": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRefusedChangesDismissV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersionSettings.get": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionSettingsGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersionSettings.setEnabled": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionSettingsSetEnabledV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersionSettings.setRetentionPolicy": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionSettingsSetRetentionPolicyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.artifactVersionSettings.clearHistory": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicArtifactVersionSettingsClearHistoryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) cloud-chat READ surface: the host is a byte pipe and
  // the client does every interpretation. See `epic/cloud-chat.ts` for the whole
  // argument; the short version is that the head is opaque to the server AND to
  // the host, so gating, digest verification, assembly and caching all belong to
  // the only party that parses it.
  //
  // All five degrade `unsupported` together, and the client hides the cloud-chat
  // surface rather than rendering a failure - a host that predates the surface
  // has nothing a user can do about except update it.,
  // @1.4 adds `firstMessageAt` and `anchorMessageId` to each row, optional
  // keys; a @1.3 peer's rows upgrade with both absent, which reads as not
  // known. @1.5 adds positive evidence of writing without a known time. @1.6
  // adds optional `ownVisibility` per row and `sharingDefault` beside them; a
  // @1.5 peer's answer upgrades with both absent, a server that does not say.
  // @1.7 states each row's `publicId`; a @1.6 peer's rows upgrade to `null`.
  "epic.listCloudChats": {
    1: {
      latestMinor: 7,
      versions: {
        3: {
          contract: epicListCloudChatsV13,
          upgradeFromPreviousVersion: null,
        },
        4: {
          contract: epicListCloudChatsV14,
          upgradeFromPreviousVersion: epicListCloudChatsUpgradeV13ToV14,
          // No `responseGrowthProjectionGated`: zod strips both keys for a 1.3 peer.
        },
        5: {
          contract: epicListCloudChatsV15,
          upgradeFromPreviousVersion: epicListCloudChatsUpgradeV14ToV15,
        },
        6: {
          contract: epicListCloudChatsV16,
          upgradeFromPreviousVersion: epicListCloudChatsUpgradeV15ToV16,
          // No `responseGrowthProjectionGated`: zod strips both keys for a 1.5 peer.
        },
        7: {
          contract: epicListCloudChatsV17,
          upgradeFromPreviousVersion: epicListCloudChatsUpgradeV16ToV17,
          // No `responseGrowthProjectionGated`: zod strips the key for a 1.6 peer.
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The task's host list. Optional (non-floor):
  // an older host answers `unsupported` and the client shows no host list.
  "epic.listTaskHosts": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicListTaskHostsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // One page of the messages two sides of a task sent each other, read from
  // cloud history. Optional (non-floor): a host or pool without it answers
  // `unsupported`, and the conversation view reads the whole feed as before.
  "host.communicationGraph.readPairPage": {
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostCommunicationGraphReadPairPageV20,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostCommunicationGraphReadPairPageV21,
          upgradeFromPreviousVersion:
            hostCommunicationGraphReadPairPageUpgradeV20ToV21,
          // Only a receipt lookup can return not-found. It requires this minor.
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The same page of a team environment's feed. Only the pool serves it.
  "environment.communicationGraph.readPairPage": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: environmentCommunicationGraphReadPairPageV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: environmentCommunicationGraphReadPairPageV11,
          upgradeFromPreviousVersion:
            environmentCommunicationGraphReadPairPageUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // One page of a task's cloud feed, before or after a position. Optional
  // (non-floor), with nothing read in its place on a peer without it.
  "host.communicationGraph.readPage": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostCommunicationGraphReadPageV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The same page of a team environment's feed. Only the pool serves it.
  "environment.communicationGraph.readPage": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: environmentCommunicationGraphReadPageV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The text and origin a page leaves out of its rows. Optional (non-floor), as
  // the pages are.
  "host.communicationGraph.readDetails": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostCommunicationGraphReadDetailsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The same read of a team environment's events. Only the pool serves it.
  "environment.communicationGraph.readDetails": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: environmentCommunicationGraphReadDetailsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.resolveCloudChatHead": {
    1: {
      latestMinor: 3,
      versions: {
        2: {
          contract: epicResolveCloudChatHeadV12,
          upgradeFromPreviousVersion: null,
        },
        3: {
          contract: epicResolveCloudChatHeadV13,
          upgradeFromPreviousVersion: epicResolveCloudChatHeadUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.getChatTitle": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicGetChatTitleV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.readDeletedChats": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicReadDeletedChatsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.readCloudChatPart": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicReadCloudChatPartV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.listCloudChatPayloads": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicListCloudChatPayloadsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.readCloudChatPayload": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicReadCloudChatPayloadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Visibility mutations. Same optional-channel / hide-the-affordance rule as
  // the five reads above (new names, so they must not enter the released
  // floor). A host that predates them answers E_HOST_UNSUPPORTED and the
  // client hides Share / Mark-all-private rather than rendering a failure.
  // @1.2 answers the chat as a list row and adds `changedChats`; a @1.1
  // peer's schema strips both.
  "epic.setCloudChatVisibility": {
    1: {
      latestMinor: 2,
      versions: {
        1: {
          contract: epicSetCloudChatVisibilityV11,
          upgradeFromPreviousVersion: null,
        },
        2: {
          contract: epicSetCloudChatVisibilityV12,
          upgradeFromPreviousVersion: epicSetCloudChatVisibilityUpgradeV11ToV12,
          // No `responseGrowthProjectionGated`: zod strips the new keys for a 1.1 peer.
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.setChatSharingDefault": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicSetChatSharingDefaultV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor), and deliberately NOT part of the byte-pipe set above:
  // this one reads the host's OWN fork-redirect rows, so it exists only where a
  // chat-sync publisher is installed and has to degrade on its own. A client
  // without it folds a task's cloud list on `chatId` equality, which is exactly
  // right until a chat forks and exactly wrong afterwards - see
  // `epic/chat-publication-identity.ts`.
  "epic.listChatPublicationTargets": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicListChatPublicationTargetsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional local observability. Older hosts omit the quiet sidebar signal;
  // there is no cloud fallback because publication lag belongs to the machine
  // whose durable store and publisher are being compared.
  // @1.1 names only the chats that are behind or halted, and says when each was
  // last written (`updatedAt`).
  "epic.chatBackupStatus": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicChatBackupStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicChatBackupStatusV11,
          upgradeFromPreviousVersion: epicChatBackupStatusUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Doc-replica fallback for the unreachable-owner view (chat-sync-v2 ticket
  // 34A). Local-only, same reasoning as `epic.chatBackupStatus` immediately
  // above: an older host omits it and the client keeps the notice it already
  // renders.
  "epic.chatReplicaRead": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicChatReplicaReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The store-backed chat RECORD channel (chat-sync-v2 ticket 49). Optional and
  // host-LOCAL for the same reason as the two above: it answers out of this
  // host's own chat registry, which is the only place those rows exist.
  // @1.7 is the only installed minor. It adds `pendingMove` to each row, and
  // @1.0-@1.6 are retired with it: every client at compatibility epoch 4
  // speaks @1.7, a client below that epoch is refused before it reaches this
  // method, and an older minor would serve a terminal agent's pending row as
  // a chat it could open.
  // @1.8 says on each row the chat's public id when the host knows it
  // (`publicId`, required and nullable); a @1.7 peer's rows upgrade with null.
  // @1.10 says on each row what the chat is as a bot (appearance, thread
  // origin, its kind), optional added keys; a @1.9 peer's rows upgrade
  // unchanged. @1.11 adds the bot's description and @1.12 the external
  // conversation of a thread, each an optional added key. @1.13 adds each
  // row's transfer watermark; a @1.12 peer's rows upgrade with `null`, which
  // the app records nothing from. @1.14 adds `firstMessageAt`, an optional
  // key; a @1.13 peer's rows upgrade with it absent, which reads as written.
  // @1.15 adds positive evidence of writing without a known time.
  // @1.16 says on each row what the chat's parent is (`parentKind`,
  // required); a @1.15 peer's rows upgrade with `unconfirmed`.
  // @1.17 adds the request's `select`, which reads chats by id, and the reply
  // arm that answers it.
  // @1.18 adds the select of the list without agents, and `appliedSelect` on
  // the reply that answers it.
  "epic.listChatRecords": {
    1: {
      latestMinor: 18,
      versions: {
        7: {
          contract: epicListChatRecordsV17,
          upgradeFromPreviousVersion: null,
        },
        8: {
          contract: epicListChatRecordsV18,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV17ToV18,
          // No `responseGrowthProjectionGated`: zod strips `publicId` for a 1.7 peer.
        },
        9: {
          contract: epicListChatRecordsV19,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV18ToV19,
        },
        10: {
          contract: epicListChatRecordsV110,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV19ToV110,
          // No `responseGrowthProjectionGated`: zod strips the optional bot facts for a 1.9 peer.
        },
        11: {
          contract: epicListChatRecordsV111,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV110ToV111,
          // No `responseGrowthProjectionGated`: zod strips the optional description for a 1.10 peer.
        },
        12: {
          contract: epicListChatRecordsV112,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV111ToV112,
          // No `responseGrowthProjectionGated`: zod strips the optional external conversation for a 1.11 peer.
        },
        13: {
          contract: epicListChatRecordsV113,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV112ToV113,
          // No `responseGrowthProjectionGated`: zod strips the watermark for a 1.12 peer.
        },
        14: {
          contract: epicListChatRecordsV114,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV113ToV114,
          // No `responseGrowthProjectionGated`: zod strips `firstMessageAt` for a 1.13 peer.
        },
        15: {
          contract: epicListChatRecordsV115,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV114ToV115,
        },
        16: {
          contract: epicListChatRecordsV116,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV115ToV116,
          // No `responseGrowthProjectionGated`: zod strips the parent kind for a 1.15 peer.
        },
        17: {
          contract: epicListChatRecordsV117,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV116ToV117,
          // The added arm answers a request carrying `select`, which only a
          // 1.17 caller can send: an older caller's request upgrades with none,
          // and is answered `snapshot` or `unchanged`.
          responseGrowthProjectionGated: true,
        },
        18: {
          contract: epicListChatRecordsV118,
          upgradeFromPreviousVersion: epicListChatRecordsUpgradeV117ToV118,
          // No `responseGrowthProjectionGated`: `appliedSelect` answers a
          // select that only a 1.18 caller can send.
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.hydrateChat": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicHydrateChatV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The workspace context a tab needs before any lane can answer - repos,
  // workspaces, repo mapping, resolved folders, `epicLight`, permission role.
  // Exactly the payload `epic.subscribe@1`'s `earlyMeta` frame carried, and a
  // unary because that is what it always was: a read the host can serve from
  // `resolveWorkspaceContext` before a cloud room exists.
  //
  // Optional and never on the released floor (a new floor name is
  // handshake-fatal against every released peer). A host that predates this is
  // by definition one still serving `epic.subscribe@1`, whose `earlyMeta` frame
  // IS this payload - so the degrade arm is the legacy adapter that is already
  // there, not a blank surface. The refetch obligation (reconnect, and every
  // control-lane migration/permission frame) is documented on the contract.
  "epic.getWorkspaceContext": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicGetWorkspaceContextV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Re-run a failed major migration. Replaces the monolith's `retryMigration`
  // CLIENT FRAME, which could not answer the caller at all - "the host refused"
  // and "the host never received it" were the same observation from the modal's
  // Retry button. Progress still arrives on `epic.status.subscribe`; this call
  // starts the work, it does not report it.
  //
  // Optional, off the released floor, same degrade story as the read above: an
  // older host still understands the frame, so the legacy adapter covers it and
  // a client must not surface a dead Retry button.
  "epic.retryMigration": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRetryMigrationV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Try again on the chat migration: starts or joins the task's run, whose
  // result arrives on `epic.status.subscribe@1.3`. Optional and off the
  // released floor; a host without it answers unsupported, and the client
  // hides Try again. Its presence is also how the app tells a host that labels
  // its chats from an older one (`gui-app` `older-computer.ts`): a chat on an
  // older computer is read-only there. Removing it would make every host read
  // as older.
  "epic.retryChatMigration": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRetryChatMigrationV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional (non-floor) capabilities: the lesson of a migrated task, closed
  // for good, and the person's own setting for it. An app shows no lesson and
  // no card for it on a peer that does not serve them.
  "epic.closeMigrationLesson": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicCloseMigrationLessonV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.migrationLessonSettings": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicMigrationLessonSettingsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional and off the released floor: a person's own chats on this computer
  // while their task's data is migrating (`epic/chats-during-migration.ts`). A
  // host without it leaves the client with the server's list alone.
  "epic.listChatsDuringMigration": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicListChatsDuringMigrationV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Optional and off the released floor: the first role a person chooses for
  // their old chats while their task's data migrates (`epic/chat-choices.ts`).
  // On a host without it every chat gets the role the migration works out.
  "epic.chatChoices": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicChatChoicesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // One chat image attachment's bytes off the CHAT plane, resolved by the
  // viewer's tab host (its own disk store, else a bearer pass-through to the
  // published cloud blob). Optional for the usual reason - a new method name is
  // handshake-fatal against a released peer - and the degrade needs no surface
  // at all: a host without it is a host whose images only ever lived in the
  // epic doc, and the client's doc-replica fallback is exactly what it already
  // did. `chatId` rides the request so a LOCAL hit can be gated by the same
  // per-chat visibility rule as live viewing; see `epic/chat-attachment.ts`.
  // `@1.1` adds the `plane: "local-only"` request selector. Request-only
  // growth: a `@1.0` peer's frozen request schema strips it and runs the
  // released disk-then-cloud chain, which is what that host would do anyway.
  "epic.readChatAttachment": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicReadChatAttachmentV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicReadChatAttachmentV11,
          upgradeFromPreviousVersion: epicReadChatAttachmentUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // One chat FILE attachment's bytes, the non-image sibling of the read above:
  // same request, same chat gate, same `missing` arm, but it returns the bytes
  // alone and sniffs nothing; the node carries the name and media type.
  // Optional and off the floor because a new method name is handshake-fatal against a released
  // peer; a host without it has no file attachments to serve.
  "epic.readChatFile": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicReadChatFileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.editArtboard": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicEditArtboardV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.listHtmlArtifactVersions": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: epicListHtmlArtifactVersionsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: epicListHtmlArtifactVersionsV11,
          upgradeFromPreviousVersion:
            epicListHtmlArtifactVersionsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "epic.listFileArtifactVersions": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicListFileArtifactVersionsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // A peer without this method has no sha-addressed artifact read. Clients
  // treat its bytes as unavailable; a path-based read is not a substitute.
  "epic.readArtifactObject": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicReadArtifactObjectV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
} as const;

// Keep the rest of the base methods below the same TS7056 declaration limit.
const HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION = {
  // An MCP App's requests (`chat/mcp-app.ts`), served through the harness's
  // own MCP connection behind the host's gate. Optional and off the released
  // floor: an old host answers `E_HOST_UNSUPPORTED` and the app row renders
  // read-only from its stored result.
  "chat.mcpApp.callTool": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatMcpAppCallToolV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.mcpApp.readResource": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatMcpAppReadResourceV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.mcpApp.updateModelContext": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatMcpAppUpdateModelContextV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The feedback-draft card (`chat/feedback-draft.ts`). A host without them
  // leaves the card read-only.
  "chat.feedbackDraft.decide": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFeedbackDraftDecideV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Try again and ✕ under a post that did not go out. A host without it draws
  // no such line.
  "chat.connectorPost": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatConnectorPostV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.connectorProposal": {
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: chatConnectorProposalV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: chatConnectorProposalV11,
          upgradeFromPreviousVersion: chatConnectorProposalUpgradeV10ToV11,
        },
        2: {
          contract: chatConnectorProposalV12,
          upgradeFromPreviousVersion: chatConnectorProposalUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.triggerProposal": {
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: chatTriggerProposalV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: chatTriggerProposalV11,
          upgradeFromPreviousVersion: chatTriggerProposalUpgradeV10ToV11,
          // The `webhook` answer is one a 1.0 caller cannot parse. Host
          // dispatch serves that caller
          // `projectChatTriggerProposalResponseToV10`.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: chatTriggerProposalV12,
          upgradeFromPreviousVersion: chatTriggerProposalUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "chat.feedbackDraft.preview": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: chatFeedbackDraftPreviewV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // Artifact attachment bytes still live in the root-doc attachment map, but
  // @2 does not replicate that map to clients. This optional read keeps the
  // artifact/epic authorization subject on the request; a hash alone is never
  // a capability. Older hosts continue serving attachments through their @1
  // root-doc replicas, so absence degrades cleanly to that existing path.
  "epic.fetchArtifactAttachment": {
    1: {
      latestMinor: 1,
      versions: {
        1: {
          contract: epicFetchArtifactAttachmentV11,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // The per-chat run-settings tuple the record row above summarises down to a
  // harness id. Optional and host-LOCAL for the same reason as the list - it
  // answers out of this host's own chat store, the only place the tuple lives
  // once the single-write pivot stopped writing doc chat entries. A client
  // talking to a host without it renders the harness mark alone, which is what
  // that host's client already showed.
  "epic.getChatRunSettings": {
    4: {
      latestMinor: 2,
      versions: {
        2: {
          contract: epicGetChatRunSettingsV42,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  // N-chat counterpart of the unary above. Same owner-scoped nulls, same
  // store-first precedence, one round trip. Optional for the same reason:
  // an old host answers `E_HOST_UNSUPPORTED` and the client falls back to
  // N singles of `epic.getChatRunSettings`.
  "epic.getChatRunSettingsBatch": {
    2: {
      latestMinor: 2,
      versions: {
        2: {
          contract: epicGetChatRunSettingsBatchV22,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    degrade: { kind: "unsupported" },
  },
  "editor.openPaths": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: editorOpenPathsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: editorOpenPathsV11,
          upgradeFromPreviousVersion: editorOpenPathsUpgradeV10ToV11,
        },
        2: {
          contract: editorOpenPathsV12,
          upgradeFromPreviousVersion: editorOpenPathsUpgradeV11ToV12,
        },
        3: {
          contract: editorOpenPathsV13,
          upgradeFromPreviousVersion: editorOpenPathsUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "git.listChangedFiles": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: gitListChangedFilesV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: gitListChangedFilesV11,
          upgradeFromPreviousVersion: gitListChangedFilesUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `getFileDiff` / `getFileDiffs` stay v1.0-only: the submodule work needs no
  // request changes (working-tree files diff stage-based against the submodule
  // repo root), so there is no v1.1 for these methods.
  "git.getFileDiff": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: gitGetFileDiffV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "git.getFileDiffs": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: gitGetFileDiffsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "git.getCapabilities": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: gitGetCapabilitiesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "terminal.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalCreateV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: terminalCreateV20,
          upgradeFromPreviousVersion: terminalCreateUpgradeV10ToV20,
        },
        1: {
          contract: terminalCreateV21,
          upgradeFromPreviousVersion: terminalCreateUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: { 1: terminalCreateDowngradeV21ToV10 },
    },
  },
  "terminal.kill": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalKillV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Brand-new v1.0 method (not on `RELEASED_FLOOR_METHOD_NAMES`): an old host
  // simply lacks it, so callers get per-call upgrade guidance instead of a
  // fatal handshake mismatch. Same pattern as `providers.submitLoginCode`.
  "resources.kill": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: resourcesKillV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "resources.listLocalServers": {
    degrade: { kind: "unsupported" },
    1: {
      // Shipped in the v1.3.0 release naming an epic; frozen, and served for
      // that peer.
      latestMinor: 0,
      versions: {
        0: {
          contract: resourcesListLocalServersV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      // Addressed by the shared host-resource scope, so the Start Page can
      // list the ports its own epic-less terminals own. A v2.0 caller asking a
      // v1.0 host for that inventory gets `DOWNGRADE_UNSUPPORTED`: the old
      // host has no way to name it.
      latestMinor: 0,
      versions: {
        0: {
          contract: resourcesListLocalServersV20,
          upgradeFromPreviousVersion: resourcesListLocalServersUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: resourcesListLocalServersDowngradeV20ToV10,
      },
    },
  },
  // The human lifecycle controls for monitors and shells. Brand-new v1.0
  // methods on the same `degrade: unsupported` channel as `resources.kill`
  // above: a host without the managed-command subsystem simply lacks them.
  // `1.1` on start/stop returns the command with `relaunchOnHostRestart`;
  // the shipped `1.0` stays pinned to the pre-relaunch command shape (see
  // `managedCommandSchemaPreRelaunch`).
  "managedCommand.start": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: managedCommandStartV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: managedCommandStartV11,
          upgradeFromPreviousVersion: managedCommandStartUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.stop": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: managedCommandStopV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: managedCommandStopV11,
          upgradeFromPreviousVersion: managedCommandStopUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.delete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandDeleteV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: managedCommandCreateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: managedCommandCreateV11,
          upgradeFromPreviousVersion: managedCommandCreateUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.view": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandViewV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The agent's own configure. Distinct from the human `managedCommand.configure`
  // below: the agent edits the settings it authored and reads back the wider
  // agent view, so the two cannot share one contract.
  "managedCommand.configureAgentShell": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandConfigureAgentShellV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.restart": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: managedCommandRestartV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: managedCommandRestartV11,
          upgradeFromPreviousVersion: managedCommandRestartUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.stopForAgent": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandStopForAgentV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.stopRemote": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandStopRemoteV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "managedCommand.readBack": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandReadBackV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The one human-editable setting: relaunch after a host restart. Same
  // channel as the lifecycle three; a host too old to have the flag lacks the
  // method, so the GUI hides the switch (`useHostSupportsMethod`), and its
  // commands read `relaunchOnHostRestart: true` by default - which is what
  // such a host does (it respawns every survivor; it never offered the
  // choice).
  "managedCommand.configure": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandConfigureV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Releasing a Stop fence's durable holds. `degrade: unsupported` like its
  // siblings, and the degrade matters more here than for the other three: a
  // host without it is not merely missing a button, it is holding output that
  // has no other way out. The client renders the held rows (they ride
  // `chat.subscribe`, which negotiates separately) with the action disabled
  // rather than offering one that cannot be served.
  "managedCommand.deliverHeld": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: managedCommandDeliverHeldV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.resolveRepoPaths": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostResolveRepoPathsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileCopy.start": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileCopyStartV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileCopy.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFileCopyStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostFileCopyStatusV11,
          upgradeFromPreviousVersion: hostFileCopyStatusUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileCopy.cancel": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileCopyCancelV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.enumerate": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFileTransferEnumerateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostFileTransferEnumerateV11,
          upgradeFromPreviousVersion: hostFileTransferEnumerateUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.open": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileTransferOpenV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileTransferReadV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.readChunk": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileTransferReadChunkV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.digest": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileTransferDigestV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.fileTransfer.close": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFileTransferCloseV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.portForward.acquireLease": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostPortForwardAcquireLeaseV10,
          upgradeFromPreviousVersion: null,
        },
        // @1.1 carries ports from 1. The answer's port widens: a 1.0 caller is
        // never answered one below 1024 (the host's acquireLease resolver
        // releases that lease and refuses it). A 1.1 owner asking a 1.0 peer
        // for such a port is refused on its own machine, before sending.
        1: {
          contract: hostPortForwardAcquireLeaseV11,
          upgradeFromPreviousVersion:
            hostPortForwardAcquireLeaseUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.portForward.releaseLease": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostPortForwardReleaseLeaseV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.portForward.leaseEnded": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostPortForwardLeaseEndedV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "portForward.listForHost": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: portForwardListForHostV10,
          upgradeFromPreviousVersion: null,
        },
        // @1.1 lists rows on ports from 1. Emission-gated: host dispatch
        // serves a 1.0 caller `projectPortForwardListForHostResponseToV10`,
        // which leaves those rows out.
        1: {
          contract: portForwardListForHostV11,
          upgradeFromPreviousVersion: portForwardListForHostUpgradeV10ToV11,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "portForward.stop": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: portForwardStopV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "portForward.cutLease": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: portForwardCutLeaseV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.oneOffShell.run": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostOneOffShellRunV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional and off the released floor: 1.0 repairs only the guest; 1.1
  // also retries environment settings. The resolver honors the caller version.
  "host.sandbox.repairGuestConfiguration": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: sandboxRepairGuestConfigurationV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: sandboxRepairGuestConfigurationV11,
          upgradeFromPreviousVersion:
            sandboxRepairGuestConfigurationUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Dial-only, like every other host-agent verb: a host that predates the
  // routed browser realm simply lacks these, and the agent's host answers the
  // typed guidance and keeps the realm on its own machine rather than failing
  // the cell.
  "browser.repl.runCell": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserReplRunCellV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "browser.repl.releaseRealm": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserReplReleaseRealmV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "browser.repl.stopCell": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserReplStopCellV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The dial back, from the browser's host to the agent's host. An agent's
  // host that predates it lacks it, and the browser's host answers the cell
  // with a typed "could not ask" rather than a fabricated decision.
  "browser.repl.requestApproval": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserReplRequestApprovalV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Dial-only: a host that predates cross-host `create_agent` simply lacks it,
  // and the caller gets per-call upgrade guidance rather than a fatal
  // handshake mismatch - the same `degrade: unsupported` channel every other
  // host-agent verb rides.
  "host.agent.createFromRemoteSender": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        3: {
          contract: hostAgentCreateFromRemoteSenderV13,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "terminal.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 3,
      versions: {
        0: {
          contract: terminalListV20,
          upgradeFromPreviousVersion: terminalListUpgradeV10ToV20,
        },
        1: {
          contract: terminalListV21,
          upgradeFromPreviousVersion: terminalListUpgradeV20ToV21,
        },
        2: {
          contract: terminalListV22,
          upgradeFromPreviousVersion: terminalListUpgradeV21ToV22,
        },
        3: {
          contract: terminalListV23,
          upgradeFromPreviousVersion: terminalListUpgradeV22ToV23,
        },
      },
      downgradePathsFromLatest: { 1: terminalListDowngradeV23ToV10 },
    },
  },
  // Brand-new v1.0 method on the same `degrade: unsupported` channel as
  // `resources.kill` above: a host predating agent terminal reads simply
  // lacks it, so the CLI gets per-call upgrade guidance instead of a fatal
  // handshake mismatch.
  "terminal.readOutput": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalReadOutputV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "terminal.rename": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalRenameV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // v1.0 is the frozen local-only RC family; v2.1 is the fleet family. They
  // negotiate as a whole so callers never compose incompatible topologies.
  "terminal.plain.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainCreateV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainCreateV21,
          upgradeFromPreviousVersion: terminalPlainCreateUpgradeV10ToV21,
          semanticMajorBreakFromPreviousMajor: true,
        },
      },
      downgradePathsFromLatest: { 1: terminalPlainCreateDowngradeV21ToV10 },
    },
  },
  "terminal.plain.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainListV21,
          upgradeFromPreviousVersion: terminalPlainListUpgradeV10ToV21,
        },
      },
      downgradePathsFromLatest: { 1: terminalPlainListDowngradeV21ToV10 },
    },
  },
  "terminal.plain.rename": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainRenameV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainRenameV21,
          upgradeFromPreviousVersion: terminalPlainRenameUpgradeV10ToV21,
        },
      },
      downgradePathsFromLatest: { 1: terminalPlainRenameDowngradeV21ToV10 },
    },
  },
  "terminal.plain.ensureRunning": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainEnsureRunningV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainEnsureRunningV21,
          upgradeFromPreviousVersion: terminalPlainEnsureRunningUpgradeV10ToV21,
          semanticMajorBreakFromPreviousMajor: true,
        },
      },
      downgradePathsFromLatest: {
        1: terminalPlainEnsureRunningDowngradeV21ToV10,
      },
    },
  },
  "terminal.plain.close": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainCloseV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainCloseV21,
          upgradeFromPreviousVersion: terminalPlainCloseUpgradeV10ToV21,
          semanticMajorBreakFromPreviousMajor: true,
        },
      },
      downgradePathsFromLatest: { 1: terminalPlainCloseDowngradeV21ToV10 },
    },
  },
  "terminal.plain.importLegacy": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainImportLegacyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainImportLegacyV21,
          upgradeFromPreviousVersion: terminalPlainImportLegacyUpgradeV10ToV21,
          semanticMajorBreakFromPreviousMajor: true,
        },
      },
      downgradePathsFromLatest: {
        1: terminalPlainImportLegacyDowngradeV21ToV10,
      },
    },
  },
  "worktree.listByWorkspacePaths": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 4,
      versions: {
        0: {
          contract: worktreeListByWorkspacePathsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeListByWorkspacePathsV11,
          upgradeFromPreviousVersion:
            worktreeListByWorkspacePathsUpgradeV10ToV11,
        },
        2: {
          contract: worktreeListByWorkspacePathsV12,
          upgradeFromPreviousVersion:
            worktreeListByWorkspacePathsUpgradeV11ToV12,
        },
        3: {
          contract: worktreeListByWorkspacePathsV13,
          upgradeFromPreviousVersion:
            worktreeListByWorkspacePathsUpgradeV12ToV13,
        },
        4: {
          contract: worktreeListByWorkspacePathsV14,
          upgradeFromPreviousVersion:
            worktreeListByWorkspacePathsUpgradeV13ToV14,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.listBranches": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeListBranchesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.create": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeCreateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeCreateV11,
          upgradeFromPreviousVersion: worktreeCreateUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.createPaths": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeCreatePathsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeCreatePathsV11,
          upgradeFromPreviousVersion: worktreeCreatePathsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.import": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeImportV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.setEntryMode": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeSetEntryModeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "workspaceBinding.removeEntry": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceBindingRemoveEntryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.retrySetup": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeRetrySetupV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.delete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: worktreeDeleteV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeDeleteV11,
          upgradeFromPreviousVersion: worktreeDeleteUpgradeV10ToV11,
        },
        2: {
          contract: worktreeDeleteV12,
          upgradeFromPreviousVersion: worktreeDeleteUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.listHolders": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeListHoldersV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeListHoldersV11,
          upgradeFromPreviousVersion: worktreeListHoldersUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.listAllForHost": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 7,
      versions: {
        0: {
          contract: worktreeListAllForHostV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeListAllForHostV11,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV10ToV11,
        },
        2: {
          contract: worktreeListAllForHostV12,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV11ToV12,
        },
        3: {
          contract: worktreeListAllForHostV13,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV12ToV13,
        },
        4: {
          contract: worktreeListAllForHostV14,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV13ToV14,
        },
        5: {
          contract: worktreeListAllForHostV15,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV14ToV15,
        },
        6: {
          contract: worktreeListAllForHostV16,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV15ToV16,
        },
        7: {
          contract: worktreeListAllForHostV17,
          upgradeFromPreviousVersion: worktreeListAllForHostUpgradeV16ToV17,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.setRepoScripts": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: worktreeSetRepoScriptsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeSetRepoScriptsV11,
          upgradeFromPreviousVersion: worktreeSetRepoScriptsUpgradeV10ToV11,
        },
        2: {
          contract: worktreeSetRepoScriptsV12,
          upgradeFromPreviousVersion: worktreeSetRepoScriptsUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.setRepoBranchPrefix": {
    // Not on the released floor (added after it was frozen) and has no
    // sensible fallback target, so an old host simply lacks the affordance -
    // the GUI gates it with `useHostSupportsMethod` before offering the edit.
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeSetRepoBranchPrefixV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.getBinding": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeGetBindingV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.listBindingsForEpic": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: worktreeListBindingsForEpicV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeListBindingsForEpicV11,
          upgradeFromPreviousVersion:
            worktreeListBindingsForEpicUpgradeV10ToV11,
        },
        2: {
          contract: worktreeListBindingsForEpicV12,
          upgradeFromPreviousVersion:
            worktreeListBindingsForEpicUpgradeV11ToV12,
        },
        3: {
          contract: worktreeListBindingsForEpicV13,
          upgradeFromPreviousVersion:
            worktreeListBindingsForEpicUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `speech.*@1.0` - on-device dictation model lifecycle. The live audio
  // stream rides `speech.dictate` in `hostStreamRpcRegistry` below; these
  // unary methods only manage the recognizer's model files. Schemas live in
  // `protocol/host/speech/`.
  "speech.getModelStatus": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: speechGetModelStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "speech.ensureModel": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: speechEnsureModelV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "agent.listProviderProfiles": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV20,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV20ToV10,
      },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV30,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV30ToV10,
        2: agentListProviderProfilesDowngradeV30ToV20,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV40,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV30ToV40,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV40ToV10,
        2: agentListProviderProfilesDowngradeV40ToV20,
        3: agentListProviderProfilesDowngradeV40ToV30,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV50,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV40ToV50,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV50ToV10,
        2: agentListProviderProfilesDowngradeV50ToV20,
        3: agentListProviderProfilesDowngradeV50ToV30,
        4: agentListProviderProfilesDowngradeV50ToV40,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListProviderProfilesV60,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV50ToV60,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV60ToV10,
        2: agentListProviderProfilesDowngradeV60ToV20,
        3: agentListProviderProfilesDowngradeV60ToV30,
        4: agentListProviderProfilesDowngradeV60ToV40,
        5: agentListProviderProfilesDowngradeV60ToV50,
      },
    },
    7: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentListProviderProfilesV70,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV60ToV70,
        },
        1: {
          contract: agentListProviderProfilesV71,
          upgradeFromPreviousVersion: agentListProviderProfilesUpgradeV70ToV71,
        },
      },
      downgradePathsFromLatest: {
        1: agentListProviderProfilesDowngradeV71ToV10,
        2: agentListProviderProfilesDowngradeV71ToV20,
        3: agentListProviderProfilesDowngradeV71ToV30,
        4: agentListProviderProfilesDowngradeV71ToV40,
        5: agentListProviderProfilesDowngradeV71ToV50,
        6: agentListProviderProfilesDowngradeV71ToV60,
      },
    },
  },
  "agent.configure": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV20,
          upgradeFromPreviousVersion: agentConfigureUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: { 1: agentConfigureDowngradeV20ToV10 },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV30,
          upgradeFromPreviousVersion: agentConfigureUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        1: agentConfigureDowngradeV30ToV10,
        2: agentConfigureDowngradeV30ToV20,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV40,
          upgradeFromPreviousVersion: agentConfigureUpgradeV30ToV40,
        },
      },
      downgradePathsFromLatest: {
        1: agentConfigureDowngradeV40ToV10,
        2: agentConfigureDowngradeV40ToV20,
        3: agentConfigureDowngradeV40ToV30,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV50,
          upgradeFromPreviousVersion: agentConfigureUpgradeV40ToV50,
        },
      },
      downgradePathsFromLatest: {
        1: agentConfigureDowngradeV50ToV10,
        2: agentConfigureDowngradeV50ToV20,
        3: agentConfigureDowngradeV50ToV30,
        4: agentConfigureDowngradeV50ToV40,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentConfigureV60,
          upgradeFromPreviousVersion: agentConfigureUpgradeV50ToV60,
        },
      },
      downgradePathsFromLatest: {
        1: agentConfigureDowngradeV60ToV10,
        2: agentConfigureDowngradeV60ToV20,
        3: agentConfigureDowngradeV60ToV30,
        4: agentConfigureDowngradeV60ToV40,
        5: agentConfigureDowngradeV60ToV50,
      },
    },
    7: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentConfigureV70,
          upgradeFromPreviousVersion: agentConfigureUpgradeV60ToV70,
        },
        1: {
          contract: agentConfigureV71,
          upgradeFromPreviousVersion: agentConfigureUpgradeV70ToV71,
        },
        2: {
          contract: agentConfigureV72,
          upgradeFromPreviousVersion: agentConfigureUpgradeV71ToV72,
        },
      },
      downgradePathsFromLatest: {
        1: agentConfigureDowngradeV72ToV10,
        2: agentConfigureDowngradeV72ToV20,
        3: agentConfigureDowngradeV72ToV30,
        4: agentConfigureDowngradeV72ToV40,
        5: agentConfigureDowngradeV72ToV50,
        6: agentConfigureDowngradeV72ToV60,
      },
    },
  },
  // Additive, post-v1.0.0 optional method: a PR's patch read from the local
  // checkout. A host that predates it simply lacks it and the PR view falls
  // back to the GitHub-sourced file list (which is all the detail stream ever
  // carried), so it rides the optional-capability channel
  // (`degrade: unsupported`) and stays out of the released floor / baseline
  // surface.
  "pr.getLocalDiff": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: prGetLocalDiffV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The split form of `pr.getLocalDiff` - a cheap metadata frame plus one
  // patch per file, fetched per visible row. Same optional-capability posture
  // as the monolith above (and always registered together with it): a client
  // that finds these missing calls `pr.getLocalDiff` instead, so neither
  // touches the released floor / baseline surface.
  "pr.getLocalDiffSummary": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        // Byte-path sidecars (`pathBytes`/`previousPathBytes`) ride the only
        // minor: non-UTF-8 paths survive the summary -> per-file round trip
        // for every peer, because no peer predates them.
        0: {
          contract: prGetLocalDiffSummaryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "pr.getLocalFileDiff": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        // The request echoes the summary row's byte-path sidecars per side on
        // the only minor; a `null` still means "clean path", never "legacy".
        0: {
          contract: prGetLocalFileDiffV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Additive post-v1.0 unary methods. An older host lacks the GitHub mention
  // picker surface entirely, so callers feature-detect and degrade per call.
  "mention.githubCatalog": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: mentionGithubCatalogV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "mention.githubSearch": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: mentionGithubSearchV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Automatic worktree cleanup: the per-host policy plus its local run history.
  // All four are optional capabilities - a host that predates them has no
  // scheduler, and `unsupported` is the ONLY honest degrade. There is no
  // fallback target on purpose: the client-side alternative would be the GUI
  // scheduling deletions itself, without the host's freshness proof and only
  // while a window is open. The controls go unavailable instead.
  "worktree.getAutoCleanupPolicy": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeGetAutoCleanupPolicyV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeGetAutoCleanupPolicyV11,
          upgradeFromPreviousVersion:
            worktreeGetAutoCleanupPolicyUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.setAutoCleanupPolicy": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeSetAutoCleanupPolicyV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeSetAutoCleanupPolicyV11,
          upgradeFromPreviousVersion:
            worktreeSetAutoCleanupPolicyUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.listAutoCleanupRuns": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: worktreeListAutoCleanupRunsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "worktree.getAutoCleanupRun": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeGetAutoCleanupRunV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: worktreeGetAutoCleanupRunV11,
          upgradeFromPreviousVersion: worktreeGetAutoCleanupRunUpgradeV10ToV11,
          // `review` is response value growth; the dispatcher serves a 1.0
          // caller `projectAutoCleanupRunResponseToV10`.
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

// These three post-v1 notification minors carry the large protocol Zod unions
// that tip declaration emit over TS7056's serialization ceiling. Keep the
// authoring literal separate so the exported registry can widen only their
// storage slots while `defineFloorAwareVersionedRpcRegistry` still validates
// every precise version and bridge at this call site.
const HOST_RPC_NOTIFICATION_METHODS = {
  "host.notifications.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 8,
      versions: {
        0: {
          contract: hostNotificationsListV20,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV10ToV20,
        },
        1: {
          contract: hostNotificationsListV21,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV20ToV21,
          // The `host.operation.finished` arm added in 2.1 is emission-gated
          // by design: the resolver derives arm inclusion from the version
          // the caller negotiated, and the entry union's own contract
          // (host-notifications.ts) mandates "a host-side projection that
          // keeps the arm out of every older version's rows ... never a
          // post-query filter". See host-notifications-resolvers.ts.
          responseGrowthProjectionGated: true,
        },
        // 2.2 carries two independent bumps merged onto one minor (see the
        // contract's note): the local durable-home request variants, and
        // `browser.human.needed` joining the entry union under the same
        // projection gate as 2.1. It is a new minor rather than a widening of
        // 2.1 because 2.1 has shipped.
        2: {
          contract: hostNotificationsListV22,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV21ToV22,
          responseGrowthProjectionGated: true,
        },
        // 2.3 adds `secret.grant.requested` and `secret.export.minted` to the
        // entry union under the same projection gate as 2.1 and 2.2. A new
        // minor rather than a widening of 2.2 because 2.2 has shipped
        // (`host-v1.5.1`).
        3: {
          contract: hostNotificationsListV23,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV22ToV23,
          responseGrowthProjectionGated: true,
        },
        // 2.4 adds the five environments-redesign kinds under the same
        // projection gate. A new minor rather than a widening of 2.3 because
        // 2.3 is on staging hosts.
        4: {
          contract: hostNotificationsListV24,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV23ToV24,
          responseGrowthProjectionGated: true,
        },
        5: {
          contract: hostNotificationsListV25,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV24ToV25,
          responseGrowthProjectionGated: true,
        },
        // 2.6 adds `feedback.drafted` under the same projection gate. A new
        // minor rather than a widening of 2.5 because 2.5 is on staging hosts.
        6: {
          contract: hostNotificationsListV26,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV25ToV26,
          responseGrowthProjectionGated: true,
        },
        // 2.7 adds `request.opened` under the same projection gate.
        7: {
          contract: hostNotificationsListV27,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV26ToV27,
          responseGrowthProjectionGated: true,
        },
        // 2.8 adds `bot.service` and `bot.told` under the same projection gate.
        8: {
          contract: hostNotificationsListV28,
          upgradeFromPreviousVersion: hostNotificationsListUpgradeV27ToV28,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {
        1: hostNotificationsListDowngradeV28ToV10,
      },
    },
  },
  "host.notifications.markAllRead": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostNotificationsMarkAllRead,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostNotificationsMarkAllReadV11,
          upgradeFromPreviousVersion:
            hostNotificationsMarkAllReadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.notifications.indicatorState": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: hostNotificationsIndicatorStateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostNotificationsIndicatorStateV11,
          upgradeFromPreviousVersion:
            hostNotificationsIndicatorStateUpgradeV10ToV11,
        },
        2: {
          contract: hostNotificationsIndicatorStateV12,
          upgradeFromPreviousVersion:
            hostNotificationsIndicatorStateUpgradeV11ToV12,
        },
        3: {
          contract: hostNotificationsIndicatorStateV13,
          upgradeFromPreviousVersion:
            hostNotificationsIndicatorStateUpgradeV12ToV13,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

/**
 * The `providers.*` family, split out of the base definition purely to keep
 * declaration emit under `tsc`'s serialization ceiling (TS7056) - the same
 * reason `HOST_RPC_EDITING_REGISTRY_DEFINITION` exists. `providers.list`
 * alone carried seven majors and their bridges when this literal was cut, and
 * the inferred type of one object literal holding every method crossed the
 * limit as this family grew. It has since grown past this literal too:
 * `providers.list` lives in `HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION` and
 * the `providers.fallbackPolicy.*` methods in
 * `HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION`.
 *
 * Purely a compile-time seam: the definitions are intersected into one
 * `HostRpcRegistryDefinition` below, so nothing about registration, ordering
 * or negotiation changes.
 */
const HOST_RPC_PROVIDERS_REGISTRY_DEFINITION = {
  "providers.setSelection": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetSelectionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 4,
      versions: {
        0: {
          contract: providersSetSelectionV20,
          upgradeFromPreviousVersion: providersSetSelectionUpgradeV1ToV2,
        },
        1: {
          contract: providersSetSelectionV21,
          upgradeFromPreviousVersion: providersSetSelectionUpgradeV20ToV21,
        },
        2: {
          contract: providersSetSelectionV22,
          upgradeFromPreviousVersion: providersSetSelectionUpgradeV21ToV22,
        },
        3: {
          contract: providersSetSelectionV23,
          upgradeFromPreviousVersion: providersSetSelectionUpgradeV22ToV23,
        },
        4: {
          contract: providersSetSelectionV24,
          upgradeFromPreviousVersion: providersSetSelectionUpgradeV23ToV24,
        },
      },
      downgradePathsFromLatest: {
        1: providersSetSelectionDowngradeV24ToV10,
      },
    },
  },
  "providers.addCustomPath": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersAddCustomPathV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersAddCustomPathV20,
          upgradeFromPreviousVersion: providersAddCustomPathUpgradeV1ToV2,
        },
        1: {
          contract: providersAddCustomPathV21,
          upgradeFromPreviousVersion: providersAddCustomPathUpgradeV20ToV21,
        },
        2: {
          contract: providersAddCustomPathV22,
          upgradeFromPreviousVersion: providersAddCustomPathUpgradeV21ToV22,
        },
      },
      downgradePathsFromLatest: {
        1: providersAddCustomPathDowngradeV22ToV10,
      },
    },
  },
  "providers.removeCustomPath": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRemoveCustomPathV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersRemoveCustomPathV20,
          upgradeFromPreviousVersion: providersRemoveCustomPathUpgradeV1ToV2,
        },
        1: {
          contract: providersRemoveCustomPathV21,
          upgradeFromPreviousVersion: providersRemoveCustomPathUpgradeV20ToV21,
        },
        2: {
          contract: providersRemoveCustomPathV22,
          upgradeFromPreviousVersion: providersRemoveCustomPathUpgradeV21ToV22,
        },
      },
      downgradePathsFromLatest: {
        1: providersRemoveCustomPathDowngradeV22ToV10,
      },
    },
  },
  "providers.detectVersion": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersDetectVersionV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersDetectVersionV11,
          upgradeFromPreviousVersion: providersDetectVersionUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.startLogin": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 8,
      versions: {
        0: {
          contract: providersStartLoginV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersStartLoginV11,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV10ToV11,
        },
        2: {
          contract: providersStartLoginV12,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV11ToV12,
        },
        3: {
          contract: providersStartLoginV13,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV12ToV13,
        },
        4: {
          contract: providersStartLoginV14,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV13ToV14,
        },
        5: {
          contract: providersStartLoginV15,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV14ToV15,
        },
        6: {
          contract: providersStartLoginV16,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV15ToV16,
        },
        7: {
          contract: providersStartLoginV17,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV16ToV17,
        },
        8: {
          contract: providersStartLoginV18,
          upgradeFromPreviousVersion: providersStartLoginUpgradeV17ToV18,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.awaitLogin": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersAwaitLoginV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 7,
      versions: {
        0: {
          contract: providersAwaitLoginV20,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV1ToV2,
        },
        1: {
          contract: providersAwaitLoginV21,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV20ToV21,
        },
        2: {
          contract: providersAwaitLoginV22,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV21ToV22,
        },
        3: {
          contract: providersAwaitLoginV23,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV22ToV23,
        },
        4: {
          contract: providersAwaitLoginV24,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV23ToV24,
        },
        5: {
          contract: providersAwaitLoginV25,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV24ToV25,
        },
        6: {
          contract: providersAwaitLoginV26,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV25ToV26,
        },
        7: {
          contract: providersAwaitLoginV27,
          upgradeFromPreviousVersion: providersAwaitLoginUpgradeV26ToV27,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {
        1: providersAwaitLoginDowngradeV27ToV10,
      },
    },
  },
  "providers.cancelLogin": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersCancelLoginV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersCancelLoginV11,
          upgradeFromPreviousVersion: providersCancelLoginUpgradeV10ToV11,
        },
        2: {
          contract: providersCancelLoginV12,
          upgradeFromPreviousVersion: providersCancelLoginUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.signOutProfile": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSignOutProfileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.answerProfileName": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersAnswerProfileNameV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setProfileEnabled": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersSetProfileEnabledV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersSetProfileEnabledV11,
          upgradeFromPreviousVersion: providersSetProfileEnabledUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setProfileApiKey": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetProfileApiKeyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.clearProfileApiKey": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClearProfileApiKeyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.mcpAuth": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersMcpAuthV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.awaitMcpAuth": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersAwaitMcpAuthV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.nativeMutate": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 7,
      versions: {
        0: {
          contract: providersNativeMutateV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersNativeMutateV11,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV10ToV11,
        },
        2: {
          contract: providersNativeMutateV12,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV11ToV12,
          responseGrowthProjectionGated: true,
        },
        3: {
          contract: providersNativeMutateV13,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV12ToV13,
        },
        // `environment_mismatch` is a code `@1.3` cannot carry: the host
        // never answers it to a `@1.3` caller.
        4: {
          contract: providersNativeMutateV14,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV13ToV14,
          responseGrowthProjectionGated: true,
        },
        // The promote arm's seven codes are codes `@1.4` cannot carry: the
        // host never answers them to a `@1.4` caller.
        5: {
          contract: providersNativeMutateV15,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV14ToV15,
          responseGrowthProjectionGated: true,
        },
        6: {
          contract: providersNativeMutateV16,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV15ToV16,
        },
        7: {
          contract: providersNativeMutateV17,
          upgradeFromPreviousVersion: providersNativeMutateUpgradeV16ToV17,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.listModelProviders": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersListModelProvidersV10,
          upgradeFromPreviousVersion: null,
        },
        // `origin` is a new optional key on `ModelProviderEntry`: a `@1.0`
        // caller's reparse strips it.
        1: {
          contract: providersListModelProvidersV11,
          upgradeFromPreviousVersion:
            providersListModelProvidersUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.modelProviderAuth": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersModelProviderAuthV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.awaitModelProviderAuth": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersAwaitModelProviderAuthV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.cancelModelProviderAuth": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersCancelModelProviderAuthV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The four per-pack version-manager methods. All `degrade: unsupported`:
  // they are new names outside `RELEASED_FLOOR_METHOD_NAMES`, so a host that
  // predates them must fail these calls individually rather than refuse the
  // connection. `providers.ensurePack` above keeps its own name and shape.
  "providers.installPackVersion": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersInstallPackVersionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.removePackVersion": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRemovePackVersionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.usePackVersion": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersUsePackVersionV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersUsePackVersionV11,
          upgradeFromPreviousVersion: providersUsePackVersionUpgradeV10ToV11,
          // Host dispatch projects the new refusal for a 1.0 peer.
          responseGrowthProjectionGated: true,
        },
        2: {
          contract: providersUsePackVersionV12,
          upgradeFromPreviousVersion: providersUsePackVersionUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setPackPolicy": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersSetPackPolicyV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersSetPackPolicyV11,
          upgradeFromPreviousVersion: providersSetPackPolicyUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // The on-demand discovery poll the version popover's check button drives.
  // Not one of the four above - it reads a head instead of writing the store -
  // but a new name outside the floor all the same, so it degrades identically.
  "providers.refreshPackDiscovery": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRefreshPackDiscoveryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.submitLoginCode": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSubmitLoginCodeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.touchLogin": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersTouchLoginV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.createKiroProfile": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersCreateKiroProfileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.startTerminalLogin": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersStartTerminalLoginV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersStartTerminalLoginV20,
          upgradeFromPreviousVersion:
            providersStartTerminalLoginUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersStartTerminalLoginDowngradeV20ToV10,
      },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersStartTerminalLoginV30,
          upgradeFromPreviousVersion:
            providersStartTerminalLoginUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        2: providersStartTerminalLoginDowngradeV30ToV20,
        1: defineDowngradePath<
          typeof providersStartTerminalLoginV30,
          typeof providersStartTerminalLoginV10
        >({
          from: providersStartTerminalLoginV30.schemaVersion,
          to: providersStartTerminalLoginV10.schemaVersion,
          downgradeRequest: (request) => {
            const down =
              providersStartTerminalLoginDowngradeV30ToV20.downgradeRequest(
                request,
              );
            return down.ok
              ? providersStartTerminalLoginDowngradeV20ToV10.downgradeRequest(
                  down.value,
                )
              : down;
          },
          downgradeResponse: (response) => ({ ok: true, value: response }),
        }),
      },
    },
  },
  "providers.ensurePack": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersEnsurePackV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersEnsurePackV11,
          upgradeFromPreviousVersion: providersEnsurePackUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.beginApiKeyChange": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersBeginApiKeyChangeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.settleApiKeyChange": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSettleApiKeyChangeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setApiKey": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetApiKeyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersSetApiKeyV20,
          upgradeFromPreviousVersion: providersSetApiKeyUpgradeV1ToV2,
        },
        1: {
          contract: providersSetApiKeyV21,
          upgradeFromPreviousVersion: providersSetApiKeyUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: providersSetApiKeyDowngradeV21ToV10,
      },
    },
  },
  "providers.clearApiKey": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClearApiKeyV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersClearApiKeyV20,
          upgradeFromPreviousVersion: providersClearApiKeyUpgradeV1ToV2,
        },
        1: {
          contract: providersClearApiKeyV21,
          upgradeFromPreviousVersion: providersClearApiKeyUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: providersClearApiKeyDowngradeV21ToV10,
      },
    },
  },
  "providers.setAutoJudge": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetAutoJudgeV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setNativeSubagents": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetNativeSubagentsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.claudeAgentLaunch.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClaudeAgentLaunchGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.claudeAgentLaunch.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClaudeAgentLaunchSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.claudeArtifacts.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClaudeArtifactsGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.claudeArtifacts.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersClaudeArtifactsSetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setNativeMemory": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetNativeMemoryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setModelProviderHidden": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetModelProviderHiddenV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Whether the whole provider settings document is unreadable (and, from
  // 1.1, which single provider rows are), the explicit reset that sets it
  // aside unchanged, and the per-provider reset of one unreadable row.
  // Optional capabilities: a host without them offers no reset (see
  // `provider-settings-file/contracts.ts`).
  "providers.settingsFile.status": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersSettingsFileStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersSettingsFileStatusV11,
          upgradeFromPreviousVersion:
            providersSettingsFileStatusUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.settingsFile.reset": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSettingsFileResetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.settingsFile.resetProvider": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSettingsFileResetProviderV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "providers.setEnvOverride": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetEnvOverrideV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersSetEnvOverrideV20,
          upgradeFromPreviousVersion: providersSetEnvOverrideUpgradeV1ToV2,
        },
        1: {
          contract: providersSetEnvOverrideV21,
          upgradeFromPreviousVersion: providersSetEnvOverrideUpgradeV20ToV21,
        },
        2: {
          contract: providersSetEnvOverrideV22,
          upgradeFromPreviousVersion: providersSetEnvOverrideUpgradeV21ToV22,
        },
      },
      downgradePathsFromLatest: {
        1: providersSetEnvOverrideDowngradeV22ToV10,
      },
    },
  },
  "providers.deleteEnvOverride": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersDeleteEnvOverrideV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersDeleteEnvOverrideV20,
          upgradeFromPreviousVersion: providersDeleteEnvOverrideUpgradeV1ToV2,
        },
        1: {
          contract: providersDeleteEnvOverrideV21,
          upgradeFromPreviousVersion: providersDeleteEnvOverrideUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: providersDeleteEnvOverrideDowngradeV21ToV10,
      },
    },
  },
  "providers.setEnabled": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersSetEnabledV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 3,
      versions: {
        0: {
          contract: providersSetEnabledV20,
          upgradeFromPreviousVersion: providersSetEnabledUpgradeV1ToV2,
        },
        1: {
          contract: providersSetEnabledV21,
          upgradeFromPreviousVersion: providersSetEnabledUpgradeV20ToV21,
        },
        2: {
          contract: providersSetEnabledV22,
          upgradeFromPreviousVersion: providersSetEnabledUpgradeV21ToV22,
        },
        3: {
          contract: providersSetEnabledV23,
          upgradeFromPreviousVersion: providersSetEnabledUpgradeV22ToV23,
        },
      },
      downgradePathsFromLatest: {
        1: providersSetEnabledDowngradeV23ToV10,
      },
    },
  },
} as const;

/**
 * Drafts unary family, split out of the base/tail literals for the same
 * TS7056 declaration-emit reason as `HOST_RPC_PROVIDERS_REGISTRY_DEFINITION`
 * and `HOST_RPC_EDITING_REGISTRY_DEFINITION`. All are optional
 * methods outside the released floor.
 */
const HOST_RPC_DRAFTS_REGISTRY_DEFINITION = {
  "drafts.listForHost": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: draftsListForHostV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.saveForHost": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: draftsSaveForHostV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.deleteForHost": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsDeleteForHostV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.mutateWhole": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: draftsMutateWholeV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.upsert": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsUpsertV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: draftsUpsertV20,
          upgradeFromPreviousVersion: draftsUpsertUpgradeV10ToV20,
          // The latest response is now a union. Its success arm still permits
          // harness IDs (e.g. commandcode) that the 1.0 echo cannot decode.
          semanticMajorBreakFromPreviousMajor: true,
        },
        1: {
          contract: draftsUpsertV21,
          upgradeFromPreviousVersion: draftsUpsertUpgradeV20ToV21,
          // Only a 2.1 request can supply both checks and receive a refusal.
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {
        1: draftsUpsertDowngradeV21ToV10,
      },
    },
  },
  "drafts.deleteChecked": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: draftsDeleteCheckedV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: draftsDeleteCheckedV11,
          upgradeFromPreviousVersion: draftsDeleteCheckedUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.delete": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsDeleteV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 2,
      versions: {
        0: {
          contract: draftsListV20,
          upgradeFromPreviousVersion: draftsListUpgradeV10ToV20,
        },
        1: {
          contract: draftsListV21,
          upgradeFromPreviousVersion: draftsListUpgradeV20ToV21,
        },
        2: {
          contract: draftsListV22,
          upgradeFromPreviousVersion: draftsListUpgradeV21ToV22,
        },
      },
      downgradePathsFromLatest: {
        1: draftsListDowngradeV22ToV10,
      },
    },
  },
  "drafts.retract": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsRetractV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // `@1.1` declares the 5 MiB decoded ceiling as a wire cap on `bytesBase64` -
  // on the request here, on the response for `readBlob` below. NARROWING, so
  // each takes its own instance and the `@1.0` pair stays byte-identical: a
  // released peer keeps sending and accepting exactly what it does today, and
  // the cap only binds where both sides negotiate `>= 1.1`. It is a
  // declaration, not the enforcement - the upgrade path does not re-parse, so
  // an over-cap `@1.0` body still reaches the resolver and is refused by the
  // host store's own version-independent decoded cap.
  // `@1.2` adds `kind: "file"` (absent `kind` is still an image): a file may
  // carry 64 MiB with its declared name and media type, and a stored file is
  // answered with its path on the host. Request growth plus one optional
  // response key, which an older peer's frozen response strips; both upgrades
  // are identity.
  "drafts.putBlob": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: draftsPutBlobV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: draftsPutBlobV11,
          upgradeFromPreviousVersion: draftsPutBlobUpgradeV10ToV11,
        },
        2: {
          contract: draftsPutBlobV12,
          upgradeFromPreviousVersion: draftsPutBlobUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.readBlob": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: draftsReadBlobV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: draftsReadBlobV11,
          upgradeFromPreviousVersion: draftsReadBlobUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.findFiles": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsFindFilesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "drafts.readFile": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: draftsReadFileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

/**
 * A third cut for the TS7056 declaration-emit reason given on
 * `HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION`: the base literal and the
 * `providers.*` one each crossed the ceiling when the first harness id after
 * 1.5.0 opened a new major on every released line that carries a harness or
 * provider id. Where the cut falls carries no meaning; these seven methods are
 * among the ones whose slots grew the most. `host.status` moved here when its
 * 1.9 minor took the base literal over the ceiling again.
 */
const HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION = {
  "agent.gui.listHarnesses": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentGuiListHarnessesV20,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV1ToV2,
        },
        1: {
          contract: agentGuiListHarnessesV21,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: { 1: agentGuiListHarnessesDowngradeV2ToV1 },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV30,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV2ToV3,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV3ToV1,
        2: agentGuiListHarnessesDowngradeV3ToV2,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV40,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV3ToV4,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV4ToV1,
        2: agentGuiListHarnessesDowngradeV4ToV2,
        3: agentGuiListHarnessesDowngradeV4ToV3,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV50,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV4ToV5,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV5ToV1,
        2: agentGuiListHarnessesDowngradeV5ToV2,
        3: agentGuiListHarnessesDowngradeV5ToV3,
        4: agentGuiListHarnessesDowngradeV5ToV4,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV60,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV5ToV6,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV6ToV1,
        2: agentGuiListHarnessesDowngradeV6ToV2,
        3: agentGuiListHarnessesDowngradeV6ToV3,
        4: agentGuiListHarnessesDowngradeV6ToV4,
        5: agentGuiListHarnessesDowngradeV6ToV5,
      },
    },
    7: {
      latestMinor: 1,
      versions: {
        0: {
          contract: agentGuiListHarnessesV70,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV6ToV7,
        },
        1: {
          contract: agentGuiListHarnessesV71,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV70ToV71,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV7ToV1,
        2: agentGuiListHarnessesDowngradeV7ToV2,
        3: agentGuiListHarnessesDowngradeV7ToV3,
        4: agentGuiListHarnessesDowngradeV7ToV4,
        5: agentGuiListHarnessesDowngradeV7ToV5,
        6: agentGuiListHarnessesDowngradeV7ToV6,
      },
    },
    8: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGuiListHarnessesV80,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV71ToV80,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV8ToV1,
        2: agentGuiListHarnessesDowngradeV8ToV2,
        3: agentGuiListHarnessesDowngradeV8ToV3,
        4: agentGuiListHarnessesDowngradeV8ToV4,
        5: agentGuiListHarnessesDowngradeV8ToV5,
        6: agentGuiListHarnessesDowngradeV8ToV6,
        7: agentGuiListHarnessesDowngradeV8ToV7,
      },
    },
    9: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentGuiListHarnessesV90,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV80ToV90,
        },
        1: {
          contract: agentGuiListHarnessesV91,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV90ToV91,
          // `supportedPermissionModes` gains `auto` over 9.0, which is response
          // VALUE growth - refused by default, because a response value is
          // normally decided by shared state and would poison every 9.0 peer's
          // projection with no opt-out. Here it is genuinely emission-gated:
          // the host resolves the catalog against the negotiated minor and
          // serves a 9.0 peer the pre-`auto` array. `nativeAutoJudge` and
          // `unavailableReason` need no annotation - each new KEY is stripped
          // by the within-major re-parse. The reason widened 9.1 in place
          // before it shipped; the 9.0 -> 9.1 bridge fills null for old hosts.
          responseGrowthProjectionGated: true,
        },
        // `judgeDefaultModel` on the row. A new KEY, stripped for a 9.0/9.1
        // peer by the within-major re-parse, so no annotation (the
        // `providers.list@9.2` precedent). 9.1 is released and is frozen at
        // `guiHarnessOptionSchemaV91`.
        2: {
          contract: agentGuiListHarnessesV92,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV91ToV92,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV9ToV1,
        2: agentGuiListHarnessesDowngradeV9ToV2,
        3: agentGuiListHarnessesDowngradeV9ToV3,
        4: agentGuiListHarnessesDowngradeV9ToV4,
        5: agentGuiListHarnessesDowngradeV9ToV5,
        6: agentGuiListHarnessesDowngradeV9ToV6,
        7: agentGuiListHarnessesDowngradeV9ToV7,
        8: agentGuiListHarnessesDowngradeV9ToV8,
      },
    },
    // Major 10 carries the harness ids added since `1.5.0` shipped major 9.
    // Every minor of major 9 is frozen at the twenty-one ids that release
    // negotiated; the v10 bridges drop what a lower major cannot spell.
    10: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentGuiListHarnessesV100,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV92ToV100,
        },
        // `sandboxCredentialMode` and `sandboxCredentialNote` on the row. New
        // KEYS, stripped for a 10.0 peer by the within-major re-parse, so no
        // annotation (the 9.2 precedent). 10.0 is released and is frozen at
        // `guiHarnessOptionSchemaV100`.
        1: {
          contract: agentGuiListHarnessesV101,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV100ToV101,
        },
        // `canJudge` on the row. A new KEY, stripped for a 10.0 or 10.1 peer
        // by the within-major re-parse. 10.1 is frozen at
        // `guiHarnessOptionSchemaV101`.
        2: {
          contract: agentGuiListHarnessesV102,
          upgradeFromPreviousVersion: agentGuiListHarnessesUpgradeV101ToV102,
        },
      },
      downgradePathsFromLatest: {
        1: agentGuiListHarnessesDowngradeV10ToV1,
        2: agentGuiListHarnessesDowngradeV10ToV2,
        3: agentGuiListHarnessesDowngradeV10ToV3,
        4: agentGuiListHarnessesDowngradeV10ToV4,
        5: agentGuiListHarnessesDowngradeV10ToV5,
        6: agentGuiListHarnessesDowngradeV10ToV6,
        7: agentGuiListHarnessesDowngradeV10ToV7,
        8: agentGuiListHarnessesDowngradeV10ToV8,
        9: agentGuiListHarnessesDowngradeV10ToV9,
      },
    },
  },
  "agent.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV20,
          upgradeFromPreviousVersion: agentListUpgradeV1ToV2,
        },
      },
      downgradePathsFromLatest: { 1: agentListDowngradeV2ToV1 },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV30,
          upgradeFromPreviousVersion: agentListUpgradeV2ToV3,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV3ToV1,
        2: agentListDowngradeV3ToV2,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV40,
          upgradeFromPreviousVersion: agentListUpgradeV3ToV4,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV4ToV1,
        2: agentListDowngradeV4ToV2,
        3: agentListDowngradeV4ToV3,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV50,
          upgradeFromPreviousVersion: agentListUpgradeV4ToV5,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV5ToV1,
        2: agentListDowngradeV5ToV2,
        3: agentListDowngradeV5ToV3,
        4: agentListDowngradeV5ToV4,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV60,
          upgradeFromPreviousVersion: agentListUpgradeV5ToV6,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV6ToV1,
        2: agentListDowngradeV6ToV2,
        3: agentListDowngradeV6ToV3,
        4: agentListDowngradeV6ToV4,
        5: agentListDowngradeV6ToV5,
      },
    },
    7: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV70,
          upgradeFromPreviousVersion: agentListUpgradeV6ToV7,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV7ToV1,
        2: agentListDowngradeV7ToV2,
        3: agentListDowngradeV7ToV3,
        4: agentListDowngradeV7ToV4,
        5: agentListDowngradeV7ToV5,
        6: agentListDowngradeV7ToV6,
      },
    },
    8: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentListV80,
          upgradeFromPreviousVersion: agentListUpgradeV7ToV8,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV8ToV1,
        2: agentListDowngradeV8ToV2,
        3: agentListDowngradeV8ToV3,
        4: agentListDowngradeV8ToV4,
        5: agentListDowngradeV8ToV5,
        6: agentListDowngradeV8ToV6,
        7: agentListDowngradeV8ToV7,
      },
    },
    // @9.1 adds the terminal-agent session facet (`sessionState` /
    // `lastExit`) to the row, so an orchestrator can tell a peer that is
    // asleep and resumable from one that is over. Two plain added keys, which
    // a @9.0 peer's schema strips - no growth to gate - and the eight
    // downgrade bridges below now start at 9.1 because they must originate at
    // the line's LATEST minor. Each still parses through its frozen summary,
    // which drops the keys on the way out.
    //
    // @9.2 adds `archived` to the row, the flag the host already marked on the
    // direct A2A tool listing and the wire had no key for. One more plain
    // added key: a @9.1 or @9.0 peer's schema strips it, an older host is
    // upgraded to `null` ("never asked", not "not archived"), and the eight
    // bridges move their origin to 9.2 for the same LATEST-minor reason.
    9: {
      latestMinor: 2,
      versions: {
        0: {
          contract: agentListV90,
          upgradeFromPreviousVersion: agentListUpgradeV8ToV9,
        },
        1: {
          contract: agentListV91,
          upgradeFromPreviousVersion: agentListUpgradeV90ToV91,
        },
        2: {
          contract: agentListV92,
          upgradeFromPreviousVersion: agentListUpgradeV91ToV92,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV9ToV1,
        2: agentListDowngradeV9ToV2,
        3: agentListDowngradeV9ToV3,
        4: agentListDowngradeV9ToV4,
        5: agentListDowngradeV9ToV5,
        6: agentListDowngradeV9ToV6,
        7: agentListDowngradeV9ToV7,
        8: agentListDowngradeV9ToV8,
      },
    },
    // Major 10 carries agents on the harness ids added since `1.5.0` shipped
    // major 9, whose three minors are frozen at the set that release
    // negotiated.
    //
    // @10.1 adds the run tuple (`profile` / `permissionMode`) to the row, the
    // two halves `agent.configure` requires a caller to restate. Two plain
    // added keys: a @10.0 peer's schema strips them, an older host is
    // upgraded to `null` ("never asked", not "ambient" or `full_access`), and
    // the nine bridges move their origin to 10.1 for the same LATEST-minor
    // reason major 9's did.
    //
    // @10.2 adds `reach` and `hostConnectivity`. A @10.1 peer's schema strips
    // both, an older host is upgraded to `null` and `unknown` ("never asked",
    // not "unreachable" or "offline"), and the nine bridges move their origin
    // to 10.2.
    //
    // @10.3 adds the concrete service tier inside `runConfig`; the upgrade
    // fills null for older hosts and the nine downgrade origins move with it.
    //
    // @10.4 adds the `screened` reach value: value growth, so the entry is
    // projection-gated. The host answers `other_principal` in its place to a
    // caller below 10.4 (`agent-list-resolver.ts`); the upgrade is the
    // identity, and the nine downgrade origins move to 10.4.
    10: {
      latestMinor: 4,
      versions: {
        0: {
          contract: agentListV100,
          upgradeFromPreviousVersion: agentListUpgradeV92ToV100,
        },
        1: {
          contract: agentListV101,
          upgradeFromPreviousVersion: agentListUpgradeV100ToV101,
        },
        2: {
          contract: agentListV102,
          upgradeFromPreviousVersion: agentListUpgradeV101ToV102,
        },
        3: {
          contract: agentListV103,
          upgradeFromPreviousVersion: agentListUpgradeV102ToV103,
        },
        4: {
          contract: agentListV104,
          upgradeFromPreviousVersion: agentListUpgradeV103ToV104,
          responseGrowthProjectionGated: true,
        },
      },
      downgradePathsFromLatest: {
        1: agentListDowngradeV10ToV1,
        2: agentListDowngradeV10ToV2,
        3: agentListDowngradeV10ToV3,
        4: agentListDowngradeV10ToV4,
        5: agentListDowngradeV10ToV5,
        6: agentListDowngradeV10ToV6,
        7: agentListDowngradeV10ToV7,
        8: agentListDowngradeV10ToV8,
        9: agentListDowngradeV10ToV9,
      },
    },
  },
  "providers.fallbackPolicy.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersFallbackPolicyGetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersFallbackPolicyGetV11,
          upgradeFromPreviousVersion: providersFallbackPolicyGetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersFallbackPolicyGetV20,
          upgradeFromPreviousVersion: providersFallbackPolicyGetUpgradeV11ToV20,
        },
        1: {
          contract: providersFallbackPolicyGetV21,
          upgradeFromPreviousVersion: providersFallbackPolicyGetUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: providersFallbackPolicyGetDowngradeV21ToV11,
      },
    },
  },
  "providers.fallbackPolicy.set": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersFallbackPolicySetV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersFallbackPolicySetV11,
          upgradeFromPreviousVersion: providersFallbackPolicySetUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicySetV20,
          upgradeFromPreviousVersion: providersFallbackPolicySetUpgradeV11ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersFallbackPolicySetDowngradeV20ToV11,
      },
    },
  },
  "providers.fallbackPolicy.restoreTierGroups": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicyRestoreTierGroupsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicyRestoreTierGroupsV20,
          upgradeFromPreviousVersion:
            providersFallbackPolicyRestoreTierGroupsUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersFallbackPolicyRestoreTierGroupsDowngradeV20ToV10,
      },
    },
  },
  "providers.fallbackPolicy.reset": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicyResetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicyResetV20,
          upgradeFromPreviousVersion:
            providersFallbackPolicyResetUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersFallbackPolicyResetDowngradeV20ToV10,
      },
    },
  },
  "providers.fallbackPolicy.previewTierGroups": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: providersFallbackPolicyPreviewTierGroupsV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: providersFallbackPolicyPreviewTierGroupsV11,
          upgradeFromPreviousVersion:
            providersFallbackPolicyPreviewTierGroupsUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersFallbackPolicyPreviewTierGroupsV20,
          upgradeFromPreviousVersion:
            providersFallbackPolicyPreviewTierGroupsUpgradeV11ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersFallbackPolicyPreviewTierGroupsDowngradeV20ToV11,
      },
    },
  },
  "host.status": {
    1: {
      latestMinor: 12,
      versions: {
        0: {
          contract: hostStatusV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostStatusV11,
          upgradeFromPreviousVersion: hostStatusUpgradeV10ToV11,
        },
        2: {
          contract: hostStatusV12,
          upgradeFromPreviousVersion: hostStatusUpgradeV11ToV12,
        },
        3: {
          contract: hostStatusV13,
          upgradeFromPreviousVersion: hostStatusUpgradeV12ToV13,
        },
        4: {
          contract: hostStatusV14,
          upgradeFromPreviousVersion: hostStatusUpgradeV13ToV14,
        },
        5: {
          contract: hostStatusV15,
          upgradeFromPreviousVersion: hostStatusUpgradeV14ToV15,
        },
        6: {
          contract: hostStatusV16,
          upgradeFromPreviousVersion: hostStatusUpgradeV15ToV16,
        },
        7: {
          contract: hostStatusV17,
          upgradeFromPreviousVersion: hostStatusUpgradeV16ToV17,
        },
        // @1.8 adds `crossHostMessaging`: whether messages to and from agents
        // on the account's other hosts are flowing (traycer#2421).
        8: {
          contract: hostStatusV18,
          upgradeFromPreviousVersion: hostStatusUpgradeV17ToV18,
        },
        // @1.9 adds `sessions`: every running agent and open terminal, named
        // for the session's owner only (the Sandboxes row's pills).
        9: {
          contract: hostStatusV19,
          upgradeFromPreviousVersion: hostStatusUpgradeV18ToV19,
        },
        // @1.10 adds `updatesExternallyManaged`: whether something other than
        // the host's own CLI owns its version, read before a version list is
        // offered.
        10: {
          contract: hostStatusV110,
          upgradeFromPreviousVersion: hostStatusUpgradeV19ToV110,
        },
        // @1.11 adds `previousExit`: how the host that ran before this one
        // ended, from the supervisor's record (an out-of-memory abort above
        // all, traycerai/traycer#2366).
        11: {
          contract: hostStatusV111,
          upgradeFromPreviousVersion: hostStatusUpgradeV110ToV111,
        },
        // @1.12 carries the canvas capability for older apps.
        12: {
          contract: hostStatusV112,
          upgradeFromPreviousVersion: hostStatusUpgradeV111ToV112,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

/**
 * `providers.list` major 10, named. Its minors and nine bridges inline
 * push `HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION` over TS7056's
 * declaration-serialization ceiling; a named slot type is emitted by name,
 * as `HostRpcNotificationMethodMap` is. The literal below is checked against
 * it, so the slot keeps every exact contract and bridge.
 */
type ProvidersListMajor10 = {
  readonly latestMinor: 25;
  readonly versions: {
    readonly 0: {
      readonly contract: typeof providersListV100;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV92ToV100;
    };
    readonly 1: {
      readonly contract: typeof providersListV101;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV100ToV101;
    };
    readonly 2: {
      readonly contract: typeof providersListV102;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV101ToV102;
    };
    readonly 3: {
      readonly contract: typeof providersListV103;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV102ToV103;
      /** See `VersionEntry.responseGrowthProjectionGated`. */
      readonly responseGrowthProjectionGated: true;
    };
    readonly 4: {
      readonly contract: typeof providersListV104;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV103ToV104;
    };
    readonly 5: {
      readonly contract: typeof providersListV105;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV104ToV105;
    };
    readonly 6: {
      readonly contract: typeof providersListV106;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV105ToV106;
    };
    readonly 7: {
      readonly contract: typeof providersListV107;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV106ToV107;
    };
    readonly 8: {
      readonly contract: typeof providersListV108;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV107ToV108;
    };
    readonly 9: {
      readonly contract: typeof providersListV109;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV108ToV109;
    };
    readonly 10: {
      readonly contract: typeof providersListV1010;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV109ToV1010;
    };
    readonly 11: {
      readonly contract: typeof providersListV1011;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1010ToV1011;
    };
    readonly 12: {
      readonly contract: typeof providersListV1012;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1011ToV1012;
    };
    readonly 13: {
      readonly contract: typeof providersListV1013;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1012ToV1013;
    };
    readonly 14: {
      readonly contract: typeof providersListV1014;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1013ToV1014;
    };
    readonly 15: {
      readonly contract: typeof providersListV1015;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1014ToV1015;
    };
    readonly 16: {
      readonly contract: typeof providersListV1016;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1015ToV1016;
    };
    readonly 17: {
      readonly contract: typeof providersListV1017;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1016ToV1017;
    };
    readonly 18: {
      readonly contract: typeof providersListV1018;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1017ToV1018;
    };
    readonly 19: {
      readonly contract: typeof providersListV1019;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1018ToV1019;
    };
    readonly 20: {
      readonly contract: typeof providersListV1020;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1019ToV1020;
    };
    readonly 21: {
      readonly contract: typeof providersListV1021;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1020ToV1021;
    };
    readonly 22: {
      readonly contract: typeof providersListV1022;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1021ToV1022;
    };
    readonly 23: {
      readonly contract: typeof providersListV1023;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1022ToV1023;
    };
    readonly 24: {
      readonly contract: typeof providersListV1024;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1023ToV1024;
    };
    readonly 25: {
      readonly contract: typeof providersListV1025;
      readonly upgradeFromPreviousVersion: typeof providersListUpgradeV1024ToV1025;
    };
  };
  readonly downgradePathsFromLatest: {
    readonly 1: typeof providersListDowngradeV10ToV1;
    readonly 2: typeof providersListDowngradeV10ToV2;
    readonly 3: typeof providersListDowngradeV10ToV3;
    readonly 4: typeof providersListDowngradeV10ToV4;
    readonly 5: typeof providersListDowngradeV10ToV5;
    readonly 6: typeof providersListDowngradeV10ToV6;
    readonly 7: typeof providersListDowngradeV10ToV7;
    readonly 8: typeof providersListDowngradeV10ToV8;
    readonly 9: typeof providersListDowngradeV10ToV9;
  };
};

const PROVIDERS_LIST_MAJOR_10: ProvidersListMajor10 = {
  latestMinor: 25,
  versions: {
    0: {
      contract: providersListV100,
      upgradeFromPreviousVersion: providersListUpgradeV92ToV100,
    },
    1: {
      contract: providersListV101,
      upgradeFromPreviousVersion: providersListUpgradeV100ToV101,
    },
    2: {
      contract: providersListV102,
      upgradeFromPreviousVersion: providersListUpgradeV101ToV102,
      // A new key; no response value-growth projection gate is needed.
    },
    3: {
      contract: providersListV103,
      upgradeFromPreviousVersion: providersListUpgradeV102ToV103,
      responseGrowthProjectionGated: true,
    },
    4: {
      contract: providersListV104,
      upgradeFromPreviousVersion: providersListUpgradeV103ToV104,
      // A new optional key; no response value-growth gate is needed.
    },
    // `credentialsManagedInAccount`, `scope` and `onHostOnly` on the envelope.
    // New KEYS, stripped for an older peer by the within-major re-parse, so
    // no annotation.
    5: {
      contract: providersListV105,
      upgradeFromPreviousVersion: providersListUpgradeV104ToV105,
    },
    // `managedLines` on the row and `line` on the selection: new KEYS again.
    6: {
      contract: providersListV106,
      upgradeFromPreviousVersion: providersListUpgradeV105ToV106,
    },
    // `chatsFollow` on the row: a new KEY again.
    7: {
      contract: providersListV107,
      upgradeFromPreviousVersion: providersListUpgradeV106ToV107,
    },
    // `nativeMemory` / `nativeMemorySupported` on the row: new KEYS again.
    8: {
      contract: providersListV108,
      upgradeFromPreviousVersion: providersListUpgradeV107ToV108,
    },
    // Credential bindings, home facts and unreadable projections: new keys.
    9: {
      contract: providersListV109,
      upgradeFromPreviousVersion: providersListUpgradeV108ToV109,
    },
    // `hiddenModelProviders` on the row: a new KEY again.
    10: {
      contract: providersListV1010,
      upgradeFromPreviousVersion: providersListUpgradeV109ToV1010,
    },
    // Four keys on the profile row and `removedProfiles` on the envelope: new
    // KEYS again.
    11: {
      contract: providersListV1011,
      upgradeFromPreviousVersion: providersListUpgradeV1010ToV1011,
    },
    // `offersSignIns` on the envelope: a new KEY again.
    12: {
      contract: providersListV1012,
      upgradeFromPreviousVersion: providersListUpgradeV1011ToV1012,
    },
    13: {
      contract: providersListV1013,
      upgradeFromPreviousVersion: providersListUpgradeV1012ToV1013,
    },
    14: {
      contract: providersListV1014,
      upgradeFromPreviousVersion: providersListUpgradeV1013ToV1014,
    },
    15: {
      contract: providersListV1015,
      upgradeFromPreviousVersion: providersListUpgradeV1014ToV1015,
    },
    16: {
      contract: providersListV1016,
      upgradeFromPreviousVersion: providersListUpgradeV1015ToV1016,
    },
    17: {
      contract: providersListV1017,
      upgradeFromPreviousVersion: providersListUpgradeV1016ToV1017,
    },
    18: {
      contract: providersListV1018,
      upgradeFromPreviousVersion: providersListUpgradeV1017ToV1018,
    },
    19: {
      contract: providersListV1019,
      upgradeFromPreviousVersion: providersListUpgradeV1018ToV1019,
    },
    20: {
      contract: providersListV1020,
      upgradeFromPreviousVersion: providersListUpgradeV1019ToV1020,
    },
    21: {
      contract: providersListV1021,
      upgradeFromPreviousVersion: providersListUpgradeV1020ToV1021,
    },
    22: {
      contract: providersListV1022,
      upgradeFromPreviousVersion: providersListUpgradeV1021ToV1022,
    },
    23: {
      contract: providersListV1023,
      upgradeFromPreviousVersion: providersListUpgradeV1022ToV1023,
    },
    24: {
      contract: providersListV1024,
      upgradeFromPreviousVersion: providersListUpgradeV1023ToV1024,
    },
    25: {
      contract: providersListV1025,
      upgradeFromPreviousVersion: providersListUpgradeV1024ToV1025,
    },
  },
  downgradePathsFromLatest: {
    1: providersListDowngradeV10ToV1,
    2: providersListDowngradeV10ToV2,
    3: providersListDowngradeV10ToV3,
    4: providersListDowngradeV10ToV4,
    5: providersListDowngradeV10ToV5,
    6: providersListDowngradeV10ToV6,
    7: providersListDowngradeV10ToV7,
    8: providersListDowngradeV10ToV8,
    9: providersListDowngradeV10ToV9,
  },
};

/**
 * `providers.list` on its own, for the same TS7056 reason: ten majors and
 * their bridges are more than any literal it shares can hold under the
 * ceiling.
 */
const HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION = {
  "providers.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV20,
          upgradeFromPreviousVersion: providersListUpgradeV1ToV2,
        },
      },
      downgradePathsFromLatest: { 1: providersListDowngradeV2ToV1 },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV30,
          upgradeFromPreviousVersion: providersListUpgradeV2ToV3,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV3ToV1,
        2: providersListDowngradeV3ToV2,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV40,
          upgradeFromPreviousVersion: providersListUpgradeV3ToV4,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV4ToV1,
        2: providersListDowngradeV4ToV2,
        3: providersListDowngradeV4ToV3,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV50,
          upgradeFromPreviousVersion: providersListUpgradeV4ToV5,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV5ToV1,
        2: providersListDowngradeV5ToV2,
        3: providersListDowngradeV5ToV3,
        4: providersListDowngradeV5ToV4,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV60,
          upgradeFromPreviousVersion: providersListUpgradeV5ToV6,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV6ToV1,
        2: providersListDowngradeV6ToV2,
        3: providersListDowngradeV6ToV3,
        4: providersListDowngradeV6ToV4,
        5: providersListDowngradeV6ToV5,
      },
    },
    7: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV70,
          upgradeFromPreviousVersion: providersListUpgradeV6ToV7,
        },
      },
      // Every older major needs its own entry: `downgradePathsFromLatest` is
      // keyed by TARGET major and the framework applies exactly one hop, so a
      // missing key is not a slower path, it is an unbridgeable peer.
      // `two-sided-release-invariant.test.ts` is what catches an omission.
      downgradePathsFromLatest: {
        1: providersListDowngradeV7ToV1,
        2: providersListDowngradeV7ToV2,
        3: providersListDowngradeV7ToV3,
        4: providersListDowngradeV7ToV4,
        5: providersListDowngradeV7ToV5,
        6: providersListDowngradeV7ToV6,
      },
    },
    8: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersListV80,
          upgradeFromPreviousVersion: providersListUpgradeV70ToV80,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV8ToV1,
        2: providersListDowngradeV8ToV2,
        3: providersListDowngradeV8ToV3,
        4: providersListDowngradeV8ToV4,
        5: providersListDowngradeV8ToV5,
        6: providersListDowngradeV8ToV6,
        7: providersListDowngradeV8ToV7,
      },
    },
    9: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersListV90,
          upgradeFromPreviousVersion: providersListUpgradeV80ToV90,
        },
        1: {
          contract: providersListV91,
          upgradeFromPreviousVersion: providersListUpgradeV90ToV91,
        },
        2: {
          contract: providersListV92,
          upgradeFromPreviousVersion: providersListUpgradeV91ToV92,
        },
      },
      downgradePathsFromLatest: {
        1: providersListDowngradeV9ToV1,
        2: providersListDowngradeV9ToV2,
        3: providersListDowngradeV9ToV3,
        4: providersListDowngradeV9ToV4,
        5: providersListDowngradeV9ToV5,
        6: providersListDowngradeV9ToV6,
        7: providersListDowngradeV9ToV7,
        8: providersListDowngradeV9ToV8,
      },
    },
    // Major 10 carries the provider ids added since `1.5.0` shipped major 9,
    // whose three minors are frozen at the twenty-one ids that release
    // negotiated.
    10: PROVIDERS_LIST_MAJOR_10,
  },
} as const;

/**
 * A fifth cut for the TS7056 declaration-emit reason given on
 * `HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION`: the base literal crossed the
 * ceiling when the task dashboard opened `@2` lines. These are the task and
 * factory dashboard's methods, all optional: an older host lacks them and the
 * client hides what they answer.
 */
const HOST_RPC_DASHBOARD_REGISTRY_DEFINITION = {
  "host.factory.metrics": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryMetricsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.metrics.publish": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryMetricsPublishV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.metrics.custom": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryMetricsCustomV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.dashboard.get": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryDashboardGetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // Every tab. `@1` stays the Work tab alone, without the new sources.
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFactoryDashboardGetV20,
          upgradeFromPreviousVersion: hostFactoryDashboardGetUpgradeV10ToV20,
        },
        1: {
          contract: hostFactoryDashboardGetV21,
          upgradeFromPreviousVersion: hostFactoryDashboardGetUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: hostFactoryDashboardGetDowngradeV21ToV10,
      },
    },
  },
  "host.factory.dashboard.reset": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryDashboardResetV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // A MAJOR: the request is `.strict()`. `@1` resets the Work tab.
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFactoryDashboardResetV20,
          upgradeFromPreviousVersion: hostFactoryDashboardResetUpgradeV10ToV20,
        },
        1: {
          contract: hostFactoryDashboardResetV21,
          upgradeFromPreviousVersion: hostFactoryDashboardResetUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: hostFactoryDashboardResetDowngradeV21ToV10,
      },
    },
  },
  "host.work.items.list": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostWorkItemsListV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // A MAJOR: the request is `.strict()`. The downgrade refuses a new filter.
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostWorkItemsListV20,
          upgradeFromPreviousVersion: hostWorkItemsListUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: hostWorkItemsListDowngradeV20ToV10,
      },
    },
  },
  "host.work.items.attention": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostWorkItemsAttentionV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.work.items.read": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostWorkItemsReadV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostWorkItemsReadV11,
          upgradeFromPreviousVersion: hostWorkItemsReadUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

/** The rest of the dashboard's methods, cut once more for TS7056. */
const HOST_RPC_DASHBOARD_CHANGES_REGISTRY_DEFINITION = {
  "host.factory.dashboard.edit": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFactoryDashboardEditV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostFactoryDashboardEditV11,
          upgradeFromPreviousVersion: hostFactoryDashboardEditUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.dashboard.undo": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFactoryDashboardUndoV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostFactoryDashboardUndoV11,
          upgradeFromPreviousVersion: hostFactoryDashboardUndoUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.dashboard.request": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostFactoryDashboardRequestV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostFactoryDashboardRequestV11,
          upgradeFromPreviousVersion:
            hostFactoryDashboardRequestUpgradeV10ToV11,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.dashboard.copyLayout": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryDashboardCopyLayoutV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.factory.dashboard.layoutDefault": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostFactoryDashboardLayoutDefaultV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.work.agents": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostWorkAgentsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.usage.sandboxSummary": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostSandboxUsageSummaryV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    // A MAJOR: the request is `.strict()`. The downgrade refuses a page by time awake.
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostSandboxUsageSummaryV20,
          upgradeFromPreviousVersion: hostSandboxUsageSummaryUpgradeV10ToV20,
        },
        1: {
          contract: hostSandboxUsageSummaryV21,
          upgradeFromPreviousVersion: hostSandboxUsageSummaryUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: {
        1: hostSandboxUsageSummaryDowngradeV21ToV10,
      },
    },
  },
} as const;

/**
 * A fourth cut for the TS7056 declaration-emit reason given on
 * `HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION`: the base literal crossed the
 * ceiling again when the Kimi rate-limit arm opened a new major on the three
 * released lines that carry the provider rate-limit union. Where the cut falls
 * carries no meaning; these are those three methods.
 */
const HOST_RPC_RATE_LIMIT_REGISTRY_DEFINITION = {
  "host.getRateLimitUsage": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV10,
          upgradeFromPreviousVersion: null,
        },
        1: {
          contract: hostGetRateLimitUsageV11,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV10ToV11,
        },
        2: {
          contract: hostGetRateLimitUsageV12,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV11ToV12,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV20,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV12ToV20,
        },
        1: {
          contract: hostGetRateLimitUsageV21,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV20ToV21,
        },
      },
      downgradePathsFromLatest: { 1: hostGetRateLimitUsageDowngradeV2ToV1 },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV30,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV21ToV30,
        },
      },
      downgradePathsFromLatest: {
        2: hostGetRateLimitUsageDowngradeV3ToV2,
        1: hostGetRateLimitUsageDowngradeV3ToV1,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV40,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV30ToV40,
        },
      },
      downgradePathsFromLatest: {
        1: hostGetRateLimitUsageDowngradeV4ToV1,
        2: hostGetRateLimitUsageDowngradeV4ToV2,
        3: hostGetRateLimitUsageDowngradeV4ToV3,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV50,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV40ToV50,
        },
      },
      downgradePathsFromLatest: {
        1: hostGetRateLimitUsageDowngradeV5ToV1,
        2: hostGetRateLimitUsageDowngradeV5ToV2,
        3: hostGetRateLimitUsageDowngradeV5ToV3,
        4: hostGetRateLimitUsageDowngradeV5ToV4,
      },
    },
    6: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostGetRateLimitUsageV60,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV50ToV60,
        },
        1: {
          contract: hostGetRateLimitUsageV61,
          upgradeFromPreviousVersion: hostGetRateLimitUsageUpgradeV60ToV61,
        },
      },
      downgradePathsFromLatest: {
        1: hostGetRateLimitUsageDowngradeV6ToV1,
        2: hostGetRateLimitUsageDowngradeV6ToV2,
        3: hostGetRateLimitUsageDowngradeV6ToV3,
        4: hostGetRateLimitUsageDowngradeV6ToV4,
        5: hostGetRateLimitUsageDowngradeV6ToV5,
      },
    },
  },
  "providers.refreshProfileStatus": {
    degrade: { kind: "unsupported" },
    // v1.0 is frozen at the twenty provider ids `1.3.0` shipped, v2.0 at the
    // twenty-one `1.5.0` shipped and v3.0 at the union `1.5.1` shipped; v4.0
    // carries the live union (Kimi). Every 4.0 bridge degrades a Kimi reading
    // to the `unsupported_provider` row and fails closed for any other
    // snapshot the older line cannot represent (one provider per response, so
    // there is nothing to filter).
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRefreshProfileStatusV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRefreshProfileStatusV20,
          upgradeFromPreviousVersion:
            providersRefreshProfileStatusUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: providersRefreshProfileStatusDowngradeV20ToV10,
      },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRefreshProfileStatusV30,
          upgradeFromPreviousVersion:
            providersRefreshProfileStatusUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        1: providersRefreshProfileStatusDowngradeV30ToV10,
        2: providersRefreshProfileStatusDowngradeV30ToV20,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: providersRefreshProfileStatusV40,
          upgradeFromPreviousVersion:
            providersRefreshProfileStatusUpgradeV30ToV40,
        },
      },
      downgradePathsFromLatest: {
        1: providersRefreshProfileStatusDowngradeV40ToV10,
        2: providersRefreshProfileStatusDowngradeV40ToV20,
        3: providersRefreshProfileStatusDowngradeV40ToV30,
      },
    },
  },
  "agent.getProviderProfileRateLimits": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
    2: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV20,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV10ToV20,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV20ToV10,
      },
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV30,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV20ToV30,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV30ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV30ToV20,
      },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV40,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV30ToV40,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV40ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV40ToV20,
        3: agentGetProviderProfileRateLimitsDowngradeV40ToV30,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV50,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV40ToV50,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV50ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV50ToV20,
        3: agentGetProviderProfileRateLimitsDowngradeV50ToV30,
        4: agentGetProviderProfileRateLimitsDowngradeV50ToV40,
      },
    },
    6: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV60,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV50ToV60,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV60ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV60ToV20,
        3: agentGetProviderProfileRateLimitsDowngradeV60ToV30,
        4: agentGetProviderProfileRateLimitsDowngradeV60ToV40,
        5: agentGetProviderProfileRateLimitsDowngradeV60ToV50,
      },
    },
    7: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV70,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV60ToV70,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV70ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV70ToV20,
        3: agentGetProviderProfileRateLimitsDowngradeV70ToV30,
        4: agentGetProviderProfileRateLimitsDowngradeV70ToV40,
        5: agentGetProviderProfileRateLimitsDowngradeV70ToV50,
        6: agentGetProviderProfileRateLimitsDowngradeV70ToV60,
      },
    },
    8: {
      latestMinor: 0,
      versions: {
        0: {
          contract: agentGetProviderProfileRateLimitsV80,
          upgradeFromPreviousVersion:
            agentGetProviderProfileRateLimitsUpgradeV70ToV80,
        },
      },
      downgradePathsFromLatest: {
        1: agentGetProviderProfileRateLimitsDowngradeV80ToV10,
        2: agentGetProviderProfileRateLimitsDowngradeV80ToV20,
        3: agentGetProviderProfileRateLimitsDowngradeV80ToV30,
        4: agentGetProviderProfileRateLimitsDowngradeV80ToV40,
        5: agentGetProviderProfileRateLimitsDowngradeV80ToV50,
        6: agentGetProviderProfileRateLimitsDowngradeV80ToV60,
        7: agentGetProviderProfileRateLimitsDowngradeV80ToV70,
      },
    },
  },
} as const;

const HOST_RPC_EDITING_REGISTRY_DEFINITION = {
  // Additive, post-v1.0.0 optional method. Older hosts render the same file
  // surfaces read-only; newer hosts provide conflict-safe in-place saves.
  "workspace.writeFile": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceWriteFileV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  // Optional edit hydration: full old/new/worktree text is fetched only when
  // the user enters edit mode. Older hosts keep Git diffs read-only.
  "git.getFileContents": {
    degrade: { kind: "unsupported" },
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: gitGetFileContentsV10,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

type HostRpcNotificationMethodMap = {
  readonly "host.notifications.list": {
    readonly degrade: { readonly kind: "unsupported" };
    readonly 1: {
      readonly latestMinor: 0;
      readonly versions: {
        readonly 0: {
          readonly contract: typeof hostNotificationsListV10;
          readonly upgradeFromPreviousVersion: null;
        };
      };
      readonly downgradePathsFromLatest: Record<never, never>;
    };
    readonly 2: {
      readonly latestMinor: 8;
      readonly versions: {
        readonly 0: {
          readonly contract: typeof hostNotificationsListV20;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV10ToV20;
        };
        readonly 1: {
          readonly contract: typeof hostNotificationsListV21;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV20ToV21;
          /** See `VersionEntry.responseGrowthProjectionGated`. */
          readonly responseGrowthProjectionGated: true;
        };
        readonly 2: {
          readonly contract: typeof hostNotificationsListV22;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV21ToV22;
        };
        readonly 3: {
          readonly contract: typeof hostNotificationsListV23;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV22ToV23;
        };
        readonly 4: {
          readonly contract: typeof hostNotificationsListV24;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV23ToV24;
        };
        readonly 5: {
          readonly contract: typeof hostNotificationsListV25;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV24ToV25;
          readonly responseGrowthProjectionGated: true;
        };
        readonly 6: {
          readonly contract: typeof hostNotificationsListV26;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV25ToV26;
          readonly responseGrowthProjectionGated: true;
        };
        readonly 7: {
          readonly contract: typeof hostNotificationsListV27;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV26ToV27;
          readonly responseGrowthProjectionGated: true;
        };
        readonly 8: {
          readonly contract: typeof hostNotificationsListV28;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsListUpgradeV27ToV28;
          readonly responseGrowthProjectionGated: true;
        };
      };
      readonly downgradePathsFromLatest: {
        readonly 1: typeof hostNotificationsListDowngradeV28ToV10;
      };
    };
  };
  readonly "host.notifications.markAllRead": {
    readonly degrade: { readonly kind: "unsupported" };
    readonly 1: {
      readonly latestMinor: 1;
      readonly versions: {
        readonly 0: {
          readonly contract: typeof hostNotificationsMarkAllRead;
          readonly upgradeFromPreviousVersion: null;
        };
        readonly 1: {
          readonly contract: typeof hostNotificationsMarkAllReadV11;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsMarkAllReadUpgradeV10ToV11;
        };
      };
      readonly downgradePathsFromLatest: Record<never, never>;
    };
  };
  readonly "host.notifications.indicatorState": {
    readonly degrade: { readonly kind: "unsupported" };
    readonly 1: {
      readonly latestMinor: 3;
      readonly versions: {
        readonly 0: {
          readonly contract: typeof hostNotificationsIndicatorStateV10;
          readonly upgradeFromPreviousVersion: null;
        };
        readonly 1: {
          readonly contract: typeof hostNotificationsIndicatorStateV11;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsIndicatorStateUpgradeV10ToV11;
        };
        readonly 2: {
          readonly contract: typeof hostNotificationsIndicatorStateV12;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsIndicatorStateUpgradeV11ToV12;
        };
        readonly 3: {
          readonly contract: typeof hostNotificationsIndicatorStateV13;
          readonly upgradeFromPreviousVersion: typeof hostNotificationsIndicatorStateUpgradeV12ToV13;
        };
      };
      readonly downgradePathsFromLatest: Record<never, never>;
    };
  };
};

// A duplicate method would let the last spread silently override an earlier
// definition while the intersection type still promises both contracts.
//
// `AssertNever` fails the moment this resolves to anything but `never`, and the
// error names the offending method. It is consumed by
// `HostRpcRegistryDefinition` rather than left as a standalone alias so it
// cannot be dropped as unused (`tsc -b` reports TS6196 for one).
type AssertNever<T extends never> = T;

// The environment family, kept out of the large tail literal so its
// versioned schemas do not push its declaration emission over TS7056.
type HostRpcEnvironmentMethods = typeof ENVIRONMENT_RPC_METHODS;

// The environments redesign's methods, a second environment slot.
type HostRpcEnvironmentRedesignMethods =
  typeof ENVIRONMENT_REDESIGN_RPC_METHODS;

type HostRpcBaseMethods = typeof HOST_RPC_REGISTRY_BASE_DEFINITION &
  typeof HOST_RPC_REGISTRY_BASE_MIDDLE_DEFINITION &
  typeof HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION &
  typeof HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION;

type HostRpcDashboardMethods = typeof HOST_RPC_DASHBOARD_REGISTRY_DEFINITION &
  typeof HOST_RPC_DASHBOARD_CHANGES_REGISTRY_DEFINITION;

type DuplicateHostRpcMethodNames =
  | Extract<
      keyof typeof HOST_RPC_REGISTRY_BASE_DEFINITION,
      | keyof typeof HOST_RPC_REGISTRY_BASE_MIDDLE_DEFINITION
      | keyof typeof HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION
      | keyof typeof HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_REGISTRY_BASE_MIDDLE_DEFINITION,
      | keyof typeof HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION
      | keyof typeof HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION,
      keyof typeof HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_DASHBOARD_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_DASHBOARD_CHANGES_REGISTRY_DEFINITION
    >
  | Extract<
      keyof HostRpcDashboardMethods,
      | keyof typeof HOST_RPC_RATE_LIMIT_REGISTRY_DEFINITION
      | keyof HostRpcEnvironmentRedesignMethods
      | keyof HostRpcEnvironmentMethods
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
      | keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_RATE_LIMIT_REGISTRY_DEFINITION,
      | keyof HostRpcEnvironmentRedesignMethods
      | keyof HostRpcEnvironmentMethods
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
      | keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION
    >
  | Extract<
      keyof HostRpcEnvironmentRedesignMethods,
      | keyof HostRpcEnvironmentMethods
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
      | keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION
    >
  | Extract<
      keyof HostRpcEnvironmentMethods,
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
      | keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION,
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
      | keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION,
      | keyof HostRpcBaseMethods
      | keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
      | keyof typeof HOST_RPC_NOTIFICATION_METHODS
    >
  | Extract<
      keyof HostRpcBaseMethods,
      keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
    >
  | Extract<
      keyof HostRpcBaseMethods,
      keyof typeof HOST_RPC_NOTIFICATION_METHODS
    >
  | Extract<
      keyof HostRpcBaseMethods,
      keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION
    >
  | Extract<
      keyof HostRpcBaseMethods,
      keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_NOTIFICATION_METHODS
    >
  | Extract<
      keyof typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION
    >
  | Extract<
      keyof typeof HOST_RPC_EDITING_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_NOTIFICATION_METHODS
    >
  | Extract<
      keyof typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION,
      keyof typeof HOST_RPC_NOTIFICATION_METHODS
    >;

/**
 * The definition every consumer sees.
 *
 * Each family contributes its precise `typeof` except notifications. The
 * notification literal contributes `HostRpcNotificationMethodMap` instead:
 * its post-v1 minors carry the large protocol Zod unions that tip declaration
 * emit over TS7056's serialization ceiling, so those slots are manually named
 * at the declaration-emission boundary only. Each slot retains its exact
 * contracts and bridges, so callers keep resolver/query checking against the
 * latest request and response shapes - and the precise literal is still
 * statically checked against this annotation and dynamically validated by
 * `defineFloorAwareVersionedRpcRegistry` below (its structural pass; the
 * schema-compatibility pass runs at build time and in CI).
 *
 * `Record<never, never>` is `{}` while the key sets stay disjoint, so the
 * duplicate intersection is a no-op in the healthy case.
 */
type HostRpcRegistryDefinition = HostRpcBaseMethods &
  HostRpcEnvironmentMethods &
  HostRpcEnvironmentRedesignMethods &
  typeof HOST_RPC_PROVIDERS_REGISTRY_DEFINITION &
  typeof HOST_RPC_EDITING_REGISTRY_DEFINITION &
  typeof HOST_RPC_DRAFTS_REGISTRY_DEFINITION &
  typeof HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION &
  typeof HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION &
  typeof HOST_RPC_RATE_LIMIT_REGISTRY_DEFINITION &
  HostRpcDashboardMethods &
  HostRpcNotificationMethodMap &
  Record<AssertNever<DuplicateHostRpcMethodNames>, never>;

const HOST_RPC_REGISTRY_DEFINITION: HostRpcRegistryDefinition = {
  ...HOST_RPC_REGISTRY_BASE_DEFINITION,
  ...HOST_RPC_REGISTRY_BASE_MIDDLE_DEFINITION,
  ...ENVIRONMENT_RPC_METHODS,
  ...ENVIRONMENT_REDESIGN_RPC_METHODS,
  ...HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION,
  ...HOST_RPC_REGISTRY_BASE_REMAINDER_DEFINITION,
  ...HOST_RPC_PROVIDERS_REGISTRY_DEFINITION,
  ...HOST_RPC_EDITING_REGISTRY_DEFINITION,
  ...HOST_RPC_DRAFTS_REGISTRY_DEFINITION,
  ...HOST_RPC_ID_CARRYING_REGISTRY_DEFINITION,
  ...HOST_RPC_PROVIDERS_LIST_REGISTRY_DEFINITION,
  ...HOST_RPC_RATE_LIMIT_REGISTRY_DEFINITION,
  ...HOST_RPC_DASHBOARD_REGISTRY_DEFINITION,
  ...HOST_RPC_DASHBOARD_CHANGES_REGISTRY_DEFINITION,
  ...HOST_RPC_NOTIFICATION_METHODS,
};

export const hostRpcRegistry: VersionedRpcRegistry<HostRpcRegistryDefinition> =
  defineFloorAwareVersionedRpcRegistry(
    RELEASED_FLOOR_METHOD_NAMES,
    HOST_RPC_REGISTRY_DEFINITION,
  );

export type HostRpcRegistry = typeof hostRpcRegistry;

// The notification streams, cut out of `HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION`
// for `.d.ts` emission only: with them, that one literal crosses TS7056's
// declaration-serialization ceiling. Two nodes, each under it, keep every
// slot precise (the same cut as `HOST_RPC_REGISTRY_BASE_TAIL_DEFINITION`).
// Where the cut falls carries no meaning; `HostStreamRpcMethodMap` refuses a
// method held by both.
// The environment arm (`environment/arm-streams.ts`): a team environment's
// own rows in one task, served to its members by the server pool. Cut apart
// for the same `.d.ts` emission reason as the notification literal below.
const HOST_STREAM_RPC_REGISTRY_ENVIRONMENT_ARM_DEFINITION = {
  "environment.chats.subscribe": {
    1: {
      latestMinor: 2,
      versions: {
        0: { contract: environmentChatsSubscribeV10 },
        1: { contract: environmentChatsSubscribeV11 },
        2: { contract: environmentChatsSubscribeV12 },
      },
    },
  },
  "environment.plainTerminals.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: environmentPlainTerminalsSubscribeV10 } },
    },
  },
  "environment.communicationGraph.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: environmentCommunicationGraphSubscribeV10 } },
    },
  },
} as const;

/**
 * Each slot named by hand, as `HostRpcNotificationMethodMap` is: the frame
 * unions of this many minors are past TS7056's ceiling when written out. Every
 * slot keeps its exact contract.
 */
type HostStreamNotificationsFeedMethodMap = {
  readonly "host.notifications.feed.subscribe": {
    readonly 1: {
      readonly latestMinor: 12;
      readonly versions: {
        readonly 0: {
          readonly contract: typeof hostNotificationsFeedSubscribeV10;
        };
        readonly 1: {
          readonly contract: typeof hostNotificationsFeedSubscribeV11;
        };
        readonly 2: {
          readonly contract: typeof hostNotificationsFeedSubscribeV12;
        };
        readonly 3: {
          readonly contract: typeof hostNotificationsFeedSubscribeV13;
        };
        readonly 4: {
          readonly contract: typeof hostNotificationsFeedSubscribeV14;
        };
        readonly 5: {
          readonly contract: typeof hostNotificationsFeedSubscribeV15;
        };
        readonly 6: {
          readonly contract: typeof hostNotificationsFeedSubscribeV16;
        };
        readonly 7: {
          readonly contract: typeof hostNotificationsFeedSubscribeV17;
        };
        readonly 8: {
          readonly contract: typeof hostNotificationsFeedSubscribeV18;
        };
        readonly 9: {
          readonly contract: typeof hostNotificationsFeedSubscribeV19;
        };
        readonly 10: {
          readonly contract: typeof hostNotificationsFeedSubscribeV110;
        };
        readonly 11: {
          readonly contract: typeof hostNotificationsFeedSubscribeV111;
        };
        readonly 12: {
          readonly contract: typeof hostNotificationsFeedSubscribeV112;
        };
      };
    };
  };
};

const HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION: HostStreamNotificationsFeedMethodMap =
  {
    // `@1.2` shipped in cli-v1.3.0 and is frozen there. The `partitionSnapshot`
    // frame this branch adds therefore lives at `@1.3`: a frame KIND is the one
    // growth a released peer cannot absorb, since it strict-decodes the server
    // union and fails closed on a kind it does not know. The host gates emission
    // on the negotiated minor rather than assuming tolerance.
    "host.notifications.feed.subscribe": {
      1: {
        latestMinor: 12,
        versions: {
          0: {
            contract: hostNotificationsFeedSubscribeV10,
          },
          1: {
            contract: hostNotificationsFeedSubscribeV11,
          },
          2: {
            contract: hostNotificationsFeedSubscribeV12,
          },
          3: {
            contract: hostNotificationsFeedSubscribeV13,
          },
          // `@1.3` has shipped (`host-v1.5.1`), so the two secrets arms of the
          // entry union ride `@1.4`. The host gates which rows a subscriber
          // sees on the negotiated minor (`visibleHostNotificationKinds`).
          4: {
            contract: hostNotificationsFeedSubscribeV14,
          },
          // `@1.4` has shipped, so the `cloudLanePresence` client frame rides
          // `@1.5`: negotiated, so a client never sends it to an older host.
          5: {
            contract: hostNotificationsFeedSubscribeV15,
          },
          // `@1.4` and `@1.5` are on staging hosts, so the five
          // environments-redesign arms ride `@1.6`, gated the same way.
          6: {
            contract: hostNotificationsFeedSubscribeV16,
          },
          7: { contract: hostNotificationsFeedSubscribeV17 },
          8: { contract: hostNotificationsFeedSubscribeV18 },
          // `@1.8` is on staging hosts, so the `copyDelta` frame kind and
          // `cloudLanePresence.copyVersion` ride `@1.9`. The host emits
          // `copyDelta` only at or above `HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR`.
          9: { contract: hostNotificationsFeedSubscribeV19 },
          // `bySeverity` on every summary rides `@1.10`, gated on
          // `HOST_NOTIFICATIONS_FEED_SEVERITY_SUMMARY_MINOR`.
          10: { contract: hostNotificationsFeedSubscribeV110 },
          // @1.11 widens the entry union with `request.opened`.
          11: { contract: hostNotificationsFeedSubscribeV111 },
          // @1.12 widens the entry union with `bot.service` and `bot.told`.
          12: { contract: hostNotificationsFeedSubscribeV112 },
        },
      },
    },
  };

const HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION = {
  "notifications.subscribe": {
    1: {
      // @1.1 adds awareness. @1.2 adds state vectors on open and snapshot.
      latestMinor: 2,
      versions: {
        0: {
          contract: notificationsSubscribeV10,
        },
        1: {
          contract: notificationsSubscribeV11,
        },
        2: {
          contract: notificationsSubscribeV12,
        },
      },
    },
  },
  "host.notifications.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostNotificationsSubscribeV10,
        },
      },
    },
  },
  "host.notifications.cloudFeed.subscribe": {
    1: {
      latestMinor: 17,
      versions: {
        0: {
          contract: hostNotificationsCloudFeedSubscribeV10,
        },
        1: {
          contract: hostNotificationsCloudFeedSubscribeV11,
        },
        2: {
          contract: hostNotificationsCloudFeedSubscribeV12,
        },
        // The two secrets arms of the entry union; `@1.2` has shipped.
        3: {
          contract: hostNotificationsCloudFeedSubscribeV13,
        },
        // The five environments-redesign arms; `@1.3` is on staging hosts.
        4: {
          contract: hostNotificationsCloudFeedSubscribeV14,
        },
        // `sandbox.notice`, which the server no longer writes; `@1.4` is on
        // staging desktops.
        5: {
          contract: hostNotificationsCloudFeedSubscribeV15,
        },
        6: { contract: hostNotificationsCloudFeedSubscribeV16 },
        7: { contract: hostNotificationsCloudFeedSubscribeV17 },
        8: { contract: hostNotificationsCloudFeedSubscribeV18 },
        // `@1.9`: collaboration access and comment kinds.
        9: { contract: hostNotificationsCloudFeedSubscribeV19 },
        // `@1.10`: `request.opened`.
        10: { contract: hostNotificationsCloudFeedSubscribeV110 },
        // `@1.11`: `a2a.review.decided`.
        11: { contract: hostNotificationsCloudFeedSubscribeV111 },
        // `@1.12`: `a2a.review.pending`.
        12: { contract: hostNotificationsCloudFeedSubscribeV112 },
        // `@1.13`: `task.move.requested` and `task.move.ended`.
        13: { contract: hostNotificationsCloudFeedSubscribeV113 },
        // `@1.14`: `setup.image.failed` and `setup.proposal.sent`.
        14: { contract: hostNotificationsCloudFeedSubscribeV114 },
        // `@1.15`: `bot.service`, `bot.told` and `connector.approved`.
        15: { contract: hostNotificationsCloudFeedSubscribeV115 },
        // `@1.16`: `connector.request.ended`.
        16: { contract: hostNotificationsCloudFeedSubscribeV116 },
        // `@1.17`: `team.computer.claimed`.
        17: { contract: hostNotificationsCloudFeedSubscribeV117 },
      },
    },
  },
} as const;

/**
 * Combined streaming-RPC registry for the `/stream` WS manifest.
 *
 * One manifest per `/stream` WS: `epic.subscribe@1.1`,
 * `chat.subscribe@1.6`, `notifications.subscribe@1.2`,
 * `terminal.subscribe@1.7`, `git.subscribeStatus@1.3`,
 * `browser.sessions@1.0`, `browser.screencast@1.0`,
 * `resources.subscribe@1.4`, `epic.communicationGraph.subscribe@1.0`, `speech.dictate@1.0`,
 * `pr.subscribeListForEpic@1.0`, `pr.subscribeDetail@1.0`, and
 * `migration.run@1.0` are negotiated from this registry. Later minors within
 * the same major line must be
 * additive; later majors must carry a real breaking change and ship without a
 * cross-major downgrade bridge (streams reconnect on mismatched majors in v1).
 *
 * Unlike `hostRpcRegistry`, this registry has no floor list: the `/stream`
 * handshake checks compatibility PER METHOD at subscribe time
 * (`checkStreamMethodCompatibility`), so a method one peer lacks is a
 * per-feature degrade (`onMethodSupport(..., "unsupported")`), not a fatal
 * connection error. Every method added here after host-v1.0.0 is therefore
 * implicitly optional and MUST document what its consumer renders when the
 * peer does not advertise it (see `resources.subscribe` and
 * `epic.communicationGraph.subscribe`).
 *
 * Growth rules mirror `hostRpcRegistry` above:
 *
 * 1. Add new methods as top-level keys.
 * 2. Add new minors within a major line for additive changes.
 * 3. Add new majors only when a sub-schema actually breaks compatibility -
 *    and never for a shipped method with a peer still in the field, since a
 *    stream major bump has no downgrade bridge (see `chat.subscribe`'s
 *    history: `1.0` is frozen and kept registered forever; `1.1` added
 *    background-items controls as an additive minor instead of a major, to
 *    stay compatible with host-v1.0.0).
 */
// Named ahead of `hostStreamRpcRegistry` (mirrors `HOST_RPC_REGISTRY_DEFINITION`
// above), which still validates every entry against this literal's precise
// type at the `defineVersionedStreamRpcRegistry` call site below - only the
// EXPORTED const's declared type is widened (see the comment there).
//
// `chat.subscribe` is deliberately declared apart from every other method
// here, then merged back in via spread into `HOST_STREAM_RPC_REGISTRY_DEFINITION`
// below: its 7-minor discriminated-union snapshot schema is large enough that
// referencing `typeof` on a merged const that includes it - from ANY exported
// type position - hits TS7056 during `.d.ts` emission, even when that
// position only picks OTHER methods out of the merge. Keeping this const free
// of `chat.subscribe` means `typeof HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION`
// never has to expand it (see `HostStreamRpcMethodMap` below).
const HOST_STREAM_RPC_REGISTRY_CORE_DEFINITION = {
  "sandboxSetup.subscribe": {
    1: {
      latestMinor: 1,
      versions: {
        0: { contract: sandboxSetupSubscribeV10 },
        1: { contract: sandboxSetupSubscribeV11 },
      },
    },
  },
  "chat.serving.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: chatServingSubscribeV10 },
      },
    },
  },
  "chat.draftPrestart.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: chatDraftPrestartSubscribeV10 },
      },
    },
  },
  "organization.subscribe": {
    1: {
      latestMinor: 3,
      versions: {
        0: { contract: organizationSubscribeV10 },
        1: { contract: organizationSubscribeV11 },
        2: { contract: organizationSubscribeV12 },
        3: { contract: organizationSubscribeV13 },
      },
    },
  },
  "epic.subscribe": {
    1: {
      // @1.1 adds additive `dirtySnapshot`, `artifactRoomDirty`, and
      // `rootDirty`; @1.4 adds optional durability keys to cloudSyncStatus;
      // @1.5 adds the optional live-vs-pending promotion state; @1.6 is the s5
      // status pass - a widened `pauseReason` (s5-orphaned-epic-recovery), the
      // `localProtection` datum plus a `durability: "unknown"` member
      // (s5-unarmed-session), and the conservative `freshness` datum
      // (s5-mirror-first-serving), all on that same cloudSyncStatus frame.
      // @1.0 stays installed and FROZEN: a renderer that
      // negotiated it never receives the new kinds, and the resolver gates
      // emission on the negotiated version rather than assuming the peer will
      // tolerate an unknown frame. The same gating applies to @1.6's two
      // widened enums, whose new VALUES an older minor's schema refuses.
      //
      // The durability ladder sits at @1.4-@1.6 rather than @1.2-@1.4 because
      // `main` landed the roomInfo (@1.2) and delta-seed (@1.3) minors first;
      // it was re-minted above them, and its frames build on @1.3's snapshot
      // frame so a peer above @1.3 keeps receiving `seededFromOffer`.
      //
      // @1.2 adds `roomId` to the snapshot frame's `meta`. Unlike the @1.1
      // frame KINDS, this one needs no emission gate - a peer on an older
      // minor parses with its own frozen schema and strips the unknown key
      // (see the @1.2 note in `epic/subscribe.ts` for the full asymmetry).
      // @1.0 and @1.1 keep the pre-roomId meta shape.
      // @1.3 adds the optional `seedOffer` to the OPEN REQUEST (a reattaching
      // client's root-doc state vector) and `seededFromOffer` to the snapshot
      // frame's `meta`, so a reattach transfers what changed instead of the
      // whole document. Like @1.2 - and unlike @1.1's frame kinds - neither
      // needs an emission gate: both are new PROPERTIES on existing shapes.
      // The request half additionally self-gates, because the dispatcher
      // validates params against the NEGOTIATED contract and passes the parsed
      // value on, so a sub-@1.3 peer's offer is stripped before any resolver
      // runs.
      latestMinor: 6,
      versions: {
        0: {
          contract: epicSubscribeV10,
        },
        1: {
          contract: epicSubscribeV11,
        },
        2: {
          contract: epicSubscribeV12,
        },
        3: {
          contract: epicSubscribeV13,
        },
        4: {
          contract: epicSubscribeV14,
        },
        5: {
          contract: epicSubscribeV15,
        },
        6: {
          contract: epicSubscribeV16,
        },
      },
    },
    // ONE major, and permanently so. `@2` (a typed metadata plane plus explicit
    // per-artifact attaches, on the same single subscription) was installed here
    // and removed without ever being released: no client advertised it
    // (`CLIENT_SERVED_STREAM_MAJORS` pinned this method to `[1]`) and it is
    // absent from `released-baseline-surface.json`, so no freeze rule attached
    // to it. Its planes are inherited by `epic.state.subscribe`,
    // `epic.status.subscribe` and `artifact.subscribe` below - see the
    // retirement note at the foot of `epic/subscribe.ts` for what moved where.
    //
    // `@1` stays installed and served indefinitely for GUIs that have not
    // updated. That is a support-horizon policy decision, not a plan item.
  },
  // ─── The epic LANES ───────────────────────────────────────────────────────
  //
  // Three subscriptions replacing the monolith above, one per data CLASS, each
  // on its own `{major, minor}` line so the record plane, the control plane and
  // the body plane version independently forever. All three are post-v1.0.0
  // stream methods and therefore implicitly OPTIONAL: the `/stream` handshake
  // checks compatibility PER METHOD at subscribe time, so a host that lacks one
  // is a per-feature degrade (`onMethodSupport(..., "unsupported")`), never a
  // fatal connection error.
  //
  // What a client renders when a peer does not advertise them: a host without
  // these lanes is a host that still serves `epic.subscribe@1`, and the client's
  // `@1` legacy adapter produces the same read model from the root Y.Doc. So the
  // degrade is today's behaviour, not a degraded one - and the three lanes must
  // be treated as ONE capability by a client (advertising two of three is a host
  // that cannot serve an epic at all). None may ever be added to the unary
  // released floor (`released-floor.ts`), which is fail-closed on the name set.
  "epic.state.subscribe": {
    1: {
      latestMinor: 11,
      versions: {
        0: {
          contract: epicStateSubscribeV10,
        },
        // `@1.1`: tombstones carry the deleted artifact's metadata. `@1.0`
        // shipped in 1.3.0 and is frozen at the slim tombstone; see
        // `epicDeletedArtifactRecordSchemaV10`.
        1: {
          contract: epicStateSubscribeV11,
        },
        // Empty 1.2: its files arm was removed before release; retain the
        // minor so 1.3 keeps its number across the integration branches.
        2: {
          contract: epicStateSubscribeV12,
        },
        // The host drops new-kind rows for peers below 1.3.
        3: { contract: epicStateSubscribeV13 },
        4: { contract: epicStateSubscribeV14 },
        // 1.5's thread rows gain the canvas-point anchor kind; the host
        // serves pre-1.5 subscribers a whole-artifact reading instead.
        5: { contract: epicStateSubscribeV15 },
        6: { contract: epicStateSubscribeV16 },
        // 1.7's tickets and stories gain the cancelled status; the host sends
        // a pre-1.7 subscriber complete instead.
        7: { contract: epicStateSubscribeV17 },
        // 1.8's thread rows gain the drawn item a comment is on.
        8: { contract: epicStateSubscribeV18 },
        // 1.9's tombstones gain optional removal attribution and takeover pointers;
        // the host strips both for subscribers below 1.9.
        9: { contract: epicStateSubscribeV19 },
        // 1.10's thread rows gain the words beside a quote.
        10: { contract: epicStateSubscribeV110 },
        // 1.11's thread rows gain the board a spot is on.
        11: { contract: epicStateSubscribeV111 },
      },
    },
    // `@2` drops the artifact rows and tombstones, which ride
    // `epic.index.subscribe`, and counts its own contiguous cursor; a `@1`
    // cursor is never accepted on it. `@1` stays installed beside it. The
    // client advertises `@1` only until it reads the index lane
    // (`CLIENT_SERVED_STREAM_MAJORS`).
    2: {
      latestMinor: 1,
      versions: {
        0: { contract: epicStateSubscribeV20 },
        1: { contract: epicStateSubscribeV21 },
      },
    },
  },
  // The task's artifact index by coverage: levels read by row range and
  // pinned ids, held for the connection (`epic/index-subscribe.ts`). Shares
  // `epic.state.subscribe`'s source and authority. A peer without it serves
  // the index on `epic.state.subscribe@1`.
  "epic.index.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicIndexSubscribeV10 },
      },
    },
  },
  // What an export of a task or a selection writes, planned by the computer
  // serving the task's index (`epic/index-export.ts`). Served by every peer
  // that serves `epic.index.subscribe`.
  "epic.index.exportSelection": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: epicIndexExportSelectionV10 },
      },
    },
  },
  // `@1.0` shipped in cli-v1.3.0 and is frozen there. The durability legs this
  // branch carries on `snapshot` / `cloudSyncStatus` therefore live at `@1.1`;
  // the host gates them on the negotiated minor
  // (`EPIC_STATUS_DURABILITY_LEGS_MINOR`). `@1.2` adds `artifactSync` the same
  // way (`EPIC_STATUS_ARTIFACT_SYNC_MINOR`). `@1.3` adds the chat migration's
  // frame, which the host drops for older peers
  // (`EPIC_STATUS_CHAT_MIGRATION_MINOR`). `@1.4` adds the snapshot's
  // `artifactPair` and the `artifactPairSelected` frame, which the host drops
  // for older peers (`EPIC_STATUS_ARTIFACT_PAIR_MINOR`). `@1.5` adds
  // `conversionLoss` and `@1.6` adds `lesson` to `snapshot` and
  // `cloudSyncStatus`, each dropped for older peers the same way
  // (`EPIC_STATUS_CONVERSION_LOSS_MINOR`, `EPIC_STATUS_LESSON_MINOR`).
  "epic.status.subscribe": {
    1: {
      latestMinor: 7,
      versions: {
        0: {
          contract: epicStatusSubscribeV10,
        },
        1: {
          contract: epicStatusSubscribeV11,
        },
        2: {
          contract: epicStatusSubscribeV12,
        },
        3: {
          contract: epicStatusSubscribeV13,
        },
        4: {
          contract: epicStatusSubscribeV14,
        },
        5: {
          contract: epicStatusSubscribeV15,
        },
        6: {
          contract: epicStatusSubscribeV16,
        },
        7: {
          contract: epicStatusSubscribeV17,
        },
      },
    },
  },
  // A new TOP-LEVEL namespace, deliberately: this lane is addressed by
  // `artifactId` and is opened per open tile, so naming it `epic.*` would imply
  // an epic-lifetime subscription it is emphatically not. It mirrors
  // `chat.subscribe`'s lifetime, not `epic.subscribe`'s.
  "artifact.subscribe": {
    1: {
      // @1.1 adds the server-only `bodySync` frame (a body served from the
      // host's local copy before its cloud sync, and when that sync lands).
      // @1.2 adds the `bodyMoved` unavailable code (a body that moved off its
      // room onto the revision chain). @1.3 adds read-only docs, @1.4 adds
      // their optional seed coverage receipt, and @1.5 the optional chain
      // position on `doc`, `docUpdate` and `docAck`. Producers gate each
      // addition on the negotiated minor. @1.6 lets the client state the
      // minimum chain position it needs on the established subscription, and
      // @1.7 ask what saved revisions hold of its earlier documents. @1.8 lets
      // it state what it placed again, and the server refuse such a placing.
      // @1.9 carries the identity guard on the open and adds the
      // `identityChanged` code that refuses it. @1.10 lets the server name the
      // earlier documents whose records it could not read.
      latestMinor: 10,
      versions: {
        0: {
          contract: artifactSubscribeV10,
        },
        1: {
          contract: artifactSubscribeV11,
        },
        2: {
          contract: artifactSubscribeV12,
        },
        3: {
          contract: artifactSubscribeV13,
        },
        4: {
          contract: artifactSubscribeV14,
        },
        5: {
          contract: artifactSubscribeV15,
        },
        6: {
          contract: artifactSubscribeV16,
        },
        7: {
          contract: artifactSubscribeV17,
        },
        8: {
          contract: artifactSubscribeV18,
        },
        9: {
          contract: artifactSubscribeV19,
        },
        10: {
          contract: artifactSubscribeV110,
        },
      },
    },
  },
  "canvas.subscribe": {
    1: {
      // @1.1 numbers the edits and puts Records positions on the open request
      // and the snapshots, so a client can move a canvas to another server.
      latestMinor: 1,
      versions: {
        0: {
          contract: canvasSubscribeV10,
        },
        1: {
          contract: canvasSubscribeV11,
        },
      },
    },
  },
  "terminal.subscribe": {
    1: {
      latestMinor: 8,
      versions: {
        0: {
          contract: terminalSubscribeV10,
        },
        1: {
          contract: terminalSubscribeV11,
        },
        2: {
          contract: terminalSubscribeV12,
        },
        3: {
          contract: terminalSubscribeV13,
        },
        4: {
          contract: terminalSubscribeV14,
        },
        5: {
          contract: terminalSubscribeV15,
        },
        6: {
          contract: terminalSubscribeV16,
        },
        7: {
          contract: terminalSubscribeV17,
        },
        8: {
          contract: terminalSubscribeV18,
        },
      },
    },
  },
  // Frozen v1 snapshot/increment stream and v2 replacement-state fleet stream.
  "terminal.plain.subscribeList": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: terminalPlainSubscribeListV10,
        },
      },
    },
    2: {
      latestMinor: 1,
      versions: {
        1: {
          contract: terminalPlainSubscribeListV21,
        },
      },
    },
  },
  // The "Monitors & Shells" surface: one stream per command for its output.
  // Brand-new at 1.0 - a host that lacks the managed-command subsystem rejects
  // the open as an unknown method. The SET of a chat's commands is not a method
  // here: it rides `chat.subscribe@1.6` (see the re-entry note in
  // `host/managed-command/subscribe.ts` for what a global panel would re-add).
  "managedCommand.subscribeOutput": {
    1: {
      // `1.1` adds `relaunchOnHostRestart` to the snapshot/status headers;
      // `1.0` is pinned to the shipped pre-relaunch command shape.
      latestMinor: 1,
      versions: {
        0: {
          contract: managedCommandSubscribeOutputV10,
        },
        1: {
          contract: managedCommandSubscribeOutputV11,
        },
      },
    },
  },
  // Two majors each, and both served: `@1.0` is what the v1.3.0 release
  // shipped, frozen in `browser/contracts-v1.ts` and addressed by `epicId`;
  // `@2.0` is the live line in `browser/contracts.ts`, addressed by a scope so
  // the Start Page can speak for the device's epic-less inventory, and
  // carrying the placement handoff token, window-bound tabs and the
  // `attachTab` / `moveTab` frames. A major rather than a minor because the
  // open request changed shape and the released peer's `.strict()` frame
  // schemas reject every added field - version-gated emission cannot reach a
  // client that drops the frame. The GUI feature-detects browser support by
  // these two NAMES in the host's openAck manifest, so a served major is the
  // only way to evolve them (`released-stream-surface-compat.test.ts`).
  "host.browserPreparation.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: browserDesktopControlV10 } },
    },
  },
  // A sandbox host's typed egress events (refusals, teardowns, holds,
  // unsupported modes). A new name, so it is implicitly optional: a peer that
  // does not advertise it is "unsupported" for this one feature, and the
  // sandbox card and the chat's refusal copy then show nothing from it. Being
  // a new name is also the whole compatibility gate - no released client can
  // receive one of these event kinds on any stream it already speaks.
  "host.sandbox.egress.subscribe": {
    1: {
      latestMinor: 1,
      versions: {
        0: { contract: sandboxEgressSubscribeV10 },
        1: { contract: sandboxEgressSubscribeV11 },
      },
    },
  },
} as const;

// Keep the browser session contracts in their own literal so declaration
// emission can retain each version's precise type without hitting TS7056.
const HOST_STREAM_RPC_REGISTRY_BROWSER_DEFINITION = {
  "browser.sessions": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserSessionsV10,
        },
      },
    },
    2: {
      latestMinor: 16,
      versions: {
        0: {
          contract: browserSessionsV20,
        },
        1: {
          contract: browserSessionsV21,
        },
        2: {
          contract: browserSessionsV22,
        },
        // Native capture of desktop-app tabs, history navigation, reload and
        // dialog control. Emitted only at a negotiated 2.3; a sender projects
        // for a 2.2 peer with `projectBrowserSessions*FrameToV22`.
        3: {
          contract: browserSessionsV23,
        },
        // Jar-free remote desktop lifecycle readiness, acceptance, and explicit
        // `openTabOnWindow` placement. Emitted only at a negotiated 2.4; a
        // sender projects for a 2.3 peer with `projectBrowserSessions*FrameToV23`.
        4: {
          contract: browserSessionsV24,
        },
        // Explicit "Continue here" / "Continue on phone" (`reopenTabHere`),
        // `nativePlacement` on tab info and `openedBy` on session info.
        // Emitted only at a negotiated 2.5; projected down via
        // `projectBrowserSessions*FrameToV24`.
        5: {
          contract: browserSessionsV25,
        },
        // Per-account remote-partition cookie write-back. Emitted only at a
        // negotiated 2.6; a sender projects for a 2.5 or older peer with
        // `projectBrowserSessionsClientFrameToV25`.
        6: {
          contract: browserSessionsV26,
        },
        // A witnessed cookie removal carries the removed value's digest, so a
        // home removes only the copy it ended, and a remote partition's
        // removal is answered once the home holds it. Emitted only at a
        // negotiated 2.7; a sender projects for a 2.6 or older peer with
        // `projectBrowserSessions*FrameToV26`.
        7: {
          contract: browserSessionsV27,
        },
        8: {
          contract: browserSessionsV28,
        },
        9: { contract: browserSessionsV29 },
        10: { contract: browserSessionsV210 },
        11: { contract: browserSessionsV211 },
        12: { contract: browserSessionsV212 },
        13: { contract: browserSessionsV213 },
        14: { contract: browserSessionsV214 },
        15: { contract: browserSessionsV215 },
        16: { contract: browserSessionsV216 },
      },
    },
  },
} as const;

const HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION = {
  "browser.screencast": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserScreencastV10,
        },
      },
    },
    2: {
      latestMinor: BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
      versions: {
        0: {
          contract: browserScreencastV20,
        },
        1: {
          contract: browserScreencastV21,
        },
        2: {
          contract: browserScreencastV22,
        },
        3: {
          contract: browserScreencastV23,
        },
        4: {
          contract: browserScreencastV24,
        },
        // Distinguishes viewers able to offer `reopenTabHere` (>= 2.5) from
        // older viewers (< 2.5) that auto-reopen remote desktop tabs headless.
        5: {
          contract: browserScreencastV25,
        },
        6: { contract: browserScreencastV26 },
        7: { contract: browserScreencastV27 },
        8: { contract: browserScreencastV28 },
        9: { contract: browserScreencastV29 },
        10: { contract: browserScreencastV210 },
        11: { contract: browserScreencastV211 },
        12: { contract: browserScreencastV212 },
        13: { contract: browserScreencastV213 },
        14: { contract: browserScreencastV214 },
        15: { contract: browserScreencastV215 },
        16: { contract: browserScreencastV216 },
        [BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR]: {
          contract: browserScreencastV217,
        },
      },
    },
  },
  // The simulator domain's two streams: the per-epic inventory and the
  // per-viewer video and input relay. New names, never `browser.*` (that
  // namespace is frozen); the released-stream-surface tests admit them under
  // the subset rule, and the unary verbs stay off the released floor.
  "simulator.sessions": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: simulatorSessionsV10,
        },
        1: {
          contract: simulatorSessionsV11,
        },
      },
    },
  },
  "simulator.stream": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: simulatorStreamV10,
        },
      },
    },
  },
  "git.subscribeStatus": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: gitSubscribeStatusV10,
        },
        // Nested-snapshot minor: `submodules[]` + `nestedFingerprint` + v1.1
        // file rows on server frames. Additive; the HOST resolver projects
        // frames per negotiated minor (streams have no version bridges). See
        // the COMPAT POSTURE note on `gitSubscribeStatusV11`.
        1: {
          contract: gitSubscribeStatusV11,
        },
        // Guaranteed-fresh stream replacement: required `freshNonce` on the
        // v1.2 open and snapshot/updated frames. Lower-minor projection stays
        // explicit in the host resolver because streams have no bridges.
        2: {
          contract: gitSubscribeStatusV12,
        },
        // Watcher health: `watcher: { state, detail }` on snapshot/updated
        // frames, so a client can tell "watching" from "fell back to polling"
        // - and a user-fixable capacity fallback from a terminal one. Additive;
        // the open request is v1.2's verbatim. Projection for lower minors
        // stays explicit in the host resolver (streams have no bridges).
        3: {
          contract: gitSubscribeStatusV13,
        },
      },
    },
  },
  // Additive stream, deliberately absent from every released host: a client
  // whose open is rejected as an unknown method shows the file explorer as
  // unavailable (see the contract's degrade note).
  "workspace.subscribeFileList": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: workspaceSubscribeFileListV10,
        },
      },
    },
  },
  // Asset preview stream for the workspace file tile - no-degrade rationale in `asset-stream.ts`'s file-level doc. 1.1 adds PDF, 1.2 adds Word `.docx`.
  "workspace.streamAsset": {
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: workspaceStreamAssetV10,
        },
        1: {
          contract: workspaceStreamAssetV11,
        },
        2: {
          contract: workspaceStreamAssetV12,
        },
      },
    },
  },
  // Sibling of `workspace.streamAsset` for the git diff tile's old/new sides - same no-degrade rationale. 1.1 adds PDF, 1.2 adds Word `.docx`.
  "git.streamFileAsset": {
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: gitStreamFileAssetV10,
        },
        1: {
          contract: gitStreamFileAssetV11,
        },
        2: {
          contract: gitStreamFileAssetV12,
        },
      },
    },
  },
  // Host-to-host byte tunnel a port forward rides on - no degrade; rationale in `tunnel-stream.ts`'s file-level doc.
  "host.tunnel.open": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: hostTunnelOpenV10,
        },
      },
    },
  },
  "providers.mcpRemoteLogin": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: providersMcpRemoteLoginV10 } },
    },
  },
  // The byte stream to a computer's loopback, for the phone's "Open on this
  // phone" and a desktop's real tabs: `host.tunnel.open`'s frames and window
  // for the user principal, admitted by the session it rides. A new name, so
  // absent from every older host, where the client hides the action or
  // answers "unsupported"; rationale in `loopback-tunnel.ts`'s file-level doc.
  "loopbackTunnel.openForSession": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: loopbackTunnelOpenForSessionV10,
        },
      },
    },
  },
  // The rest of such a tab's traffic, out through its computer. Offered only
  // by a computer whose own gateway governs what leaves it; rationale in
  // `page-egress.ts`'s file-level doc.
  "pageEgress.openForSession": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: pageEgressOpenForSessionV10,
        },
      },
    },
  },
  // Binary JPEG frames of one desktop-app tab, desktop to host on the local
  // link. Not a `browser.*` name: that namespace is frozen to its two
  // streams. Rationale in `browser/native-capture.ts`'s file-level doc.
  "nativeCapture.open": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: nativeCaptureOpenV10,
        },
        1: {
          contract: nativeCaptureOpenV11,
        },
        2: { contract: nativeCaptureOpenV12 },
        3: { contract: nativeCaptureOpenV13 },
      },
    },
  },
} as const;

const HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION = {
  "resources.subscribe": {
    1: {
      latestMinor: 8,
      versions: {
        0: {
          contract: resourcesSubscribeV10,
        },
        1: {
          contract: resourcesSubscribeV11,
        },
        2: {
          contract: resourcesSubscribeV12,
        },
        3: {
          contract: resourcesSubscribeV13,
        },
        // @1.4 widens the owner kind vocabulary by `managed-command`. A peer
        // below it keeps the frozen three-kind enum and never receives one of
        // those owners: the resolver folds their usage into `other`, as it did
        // for every minor before this one.
        4: {
          contract: resourcesSubscribeV14,
        },
        // @1.5 lets a mounted stream remain on the background cadence while
        // only a visible resource monitor asks for interactive refresh.
        5: {
          contract: resourcesSubscribeV15,
        },
        // @1.6 adds the host's processor count without changing the per-core
        // CPU readings that every earlier negotiated minor still receives.
        6: {
          contract: resourcesSubscribeV16,
        },
        7: {
          contract: resourcesSubscribeV17,
        },
        // @1.8 lets a client ask for current process names just before it
        // shows them.
        8: {
          contract: resourcesSubscribeV18,
        },
      },
    },
  },
  // One activity capability. Which plane serves it is the HOST's call, and
  // state frames report the plane that answered - renderers never choose a
  // different RPC from entitlement state.
  //
  // Deliberately says nothing about which plane a given release wires: this
  // comment used to assert "cloud everywhere", the host tree moved to local,
  // and the stale sentence was still being cited on the client as the reason
  // to withhold the stream from an unverified session.
  //
  // `1.1` stamps `cloudSyncStatus` on cloud-served `state` frames. `1.2` adds
  // the `plane: "local-only"` open-request selector, which is a REQUEST-only
  // growth: a subscriber holding no cloud verdict can ask for the plane that
  // needs none, instead of choosing between a cloud room acquired on a
  // withdrawn bearer and no activity at all. Each earlier line stays
  // registered verbatim so a newer client bridges down to an older host.
  "agent.activity.subscribe": {
    1: {
      latestMinor: 5,
      versions: {
        0: {
          contract: agentActivitySubscribeV10,
        },
        1: {
          contract: agentActivitySubscribeV11,
        },
        2: {
          contract: agentActivitySubscribeV12,
        },
        3: {
          contract: agentActivitySubscribeV13,
        },
        4: {
          contract: agentActivitySubscribeV14,
        },
        5: {
          contract: agentActivitySubscribeV15,
        },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: the per-epic communication
  // event log behind the Communication Graph tile. A host that predates it
  // never advertises it, so the tile's per-host subscription degrades to
  // `unsupported` and that host's agents render with a "no edge data"
  // affordance while every other host in the epic keeps streaming. Never add
  // it to the unary released floor - that list is fail-closed on the name set.
  "epic.communicationGraph.subscribe": {
    1: {
      // @1.1 adds host_agent_verb / remote_host. @1.0 stays frozen so a
      // client that negotiated it never receives those kinds.
      latestMinor: 1,
      versions: {
        0: {
          contract: epicCommunicationGraphSubscribeV10,
        },
        1: {
          contract: epicCommunicationGraphSubscribeV11,
        },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: the cloud-relayed
  // counterpart of `epic.communicationGraph.subscribe` above. A host built
  // without cloud replication, or one that predates this method, never
  // advertises it, so the client's subscription degrades to `unsupported`
  // and falls back to the local per-host stream. Never add it to the unary
  // released floor - that list is fail-closed on the name set.
  "host.communicationGraph.subscribe": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: hostCommunicationGraphCloudFeedSubscribeV10,
        },
        1: {
          contract: hostCommunicationGraphCloudFeedSubscribeV11,
        },
      },
    },
  },
  "host.catalog.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: catalogSubscribeV10 } },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: the account's host registry,
  // pushed by the viewer's own host instead of fetched by every window. The
  // rows are the cloud's own `HostListItem`s, so a client keeps the projection
  // it already runs. A host that predates it never advertises it and the
  // client's subscription degrades to `unsupported`, whose contract is simply
  // that the app's 60s `GET /api/v3/hosts` poll remains the directory's only
  // refresh - one extra read per window, never a missing fleet. Never add it
  // to the unary released floor - that list is fail-closed on the name set.
  // @1.1 carries the live registry row (the sandbox fields, and `kind:
  // sandbox` rows). @1.0 stays installed and FROZEN on the pre-sandbox row;
  // the host strips the fields and drops sandbox rows for a 1.0 subscriber.
  "host.hostInventory.subscribe": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: hostInventorySubscribeV10,
        },
        1: {
          contract: hostInventorySubscribeV11,
        },
        // @1.2 may carry a team's own computer (`kind: machine`, Tracy Bots
        // T141); the serving host drops those rows for a 1.1 subscriber.
        2: {
          contract: hostInventorySubscribeV12,
        },
        3: {
          contract: hostInventorySubscribeV13,
        },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: the chat-RECORD delta push,
  // freshness counterpart of the `epic.listChatRecords` read. HOST-SCOPED on
  // purpose - one subscription covers every epic that host has open plus its
  // own-row changes, which exist outside any epic subscription's lifetime, so
  // frames name their epic and the client filters. A host that predates it
  // never advertises it and the client's subscription degrades to
  // `unsupported`, whose contract is simply that the 20s
  // `epic.listChatRecords` poll remains the record table's only refresh -
  // latency, never missing rows. Never add it to the unary released floor -
  // that list is fail-closed on the name set.
  // @1.6 is the only installed minor: it drops the terminal-agent arms and
  // adds `pendingMove` to the chat row, and dropping arms is not additive, so
  // @1.0-@1.5 are retired with it. Every client at compatibility epoch 4
  // speaks @1.6; an older client is refused before it subscribes.
  // @1.7: the chat row states its `publicId`. @1.9 adds the bot facts to the
  // chat row, optional keys a @1.8 subscriber's schema strips. @1.10 adds the
  // bot's description and @1.11 the external conversation of a thread, each an
  // optional key an older subscriber's schema strips. @1.12 states each row's
  // transfer watermark and has every `remove` name the whole chat identity it
  // ends, with the `moved` reason. @1.13 adds `firstMessageAt` to the row, an
  // optional key a @1.12 subscriber's schema strips. @1.14 adds positive
  // evidence of writing without a known time.
  // @1.15 says what the chat's parent is (`parentKind`, required), a key an
  // older subscriber's schema strips.
  // @1.16 states the stamp of the list without agents beside the whole list's,
  // and `evicted` on the row, each a key an older subscriber's schema strips.
  "host.chatRecords.subscribe": {
    1: {
      latestMinor: 16,
      versions: {
        6: {
          contract: hostChatRecordsSubscribeV16,
        },
        7: {
          contract: hostChatRecordsSubscribeV17,
        },
        8: { contract: hostChatRecordsSubscribeV18 },
        9: { contract: hostChatRecordsSubscribeV19 },
        10: { contract: hostChatRecordsSubscribeV110 },
        11: { contract: hostChatRecordsSubscribeV111 },
        12: { contract: hostChatRecordsSubscribeV112 },
        13: { contract: hostChatRecordsSubscribeV113 },
        14: { contract: hostChatRecordsSubscribeV114 },
        15: { contract: hostChatRecordsSubscribeV115 },
        16: { contract: hostChatRecordsSubscribeV116 },
      },
    },
  },
  "migration.run": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: migrationRunV10,
        },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream methods: session import. A host that
  // predates them never advertises them, so the wizard's subscription degrades
  // to `unsupported` and the client hides the "Import sessions" entry
  // entirely - the feature is de-emphasised by design (spec §5), so there is
  // nothing to fall back to and nothing lost by its absence.
  // @1.0 and @1.1 share all three schemas by design, so nothing here or in the
  // payloads enforces the boundary between them: the NEGOTIATED MINOR is the
  // capability signal, and a host must gate `already_in_traycer` rows on it.
  // The reasoning lives with the contract (`./session-import/scan.ts`) and the
  // row (`./session-import/candidate.ts`); this note only keeps a reader who
  // arrives at the registry first from concluding the schemas differ.
  //
  // @1.2 DOES differ: @1.0/@1.1 are frozen at the twenty harness ids `1.3.0`
  // shipped, and only @1.2 may carry an Antigravity row. Same capability-by-
  // minor rule, one more thing to gate on.
  //
  // @1.3 differs the same way one release later: @1.2 is frozen at the
  // twenty-one ids `1.5.0` shipped, and only @1.3 may carry a later harness.
  "sessionImport.scan": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: sessionImportScanV10,
        },
        1: {
          contract: sessionImportScanV11,
        },
        2: {
          contract: sessionImportScanV12,
        },
        3: {
          contract: sessionImportScanV13,
        },
      },
    },
  },
  "sessionImport.run": {
    1: {
      // 1.1 is mainline's (Antigravity). 1.2 carries no shape delta over it -
      // it is the negotiable fact that the host understands `auto` in the open
      // request's `permissionMode`. See the contract's own note for why a
      // shape cannot say that. 1.1 and 1.2 are frozen at the harness ids
      // `1.5.0` shipped; 1.3 is the first that may name a later one.
      latestMinor: 3,
      versions: {
        0: {
          contract: sessionImportRunV10,
        },
        1: {
          contract: sessionImportRunV11,
        },
        2: {
          contract: sessionImportRunV12,
        },
        3: {
          contract: sessionImportRunV13,
        },
      },
    },
  },
  "worktree.deleteByPath": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: worktreeDeleteByPathStreamV10,
        },
        1: {
          contract: worktreeDeleteByPathStreamV11,
        },
        2: {
          contract: worktreeDeleteByPathStreamV12,
        },
        3: {
          contract: worktreeDeleteByPathStreamV13,
        },
      },
    },
  },
  // Separate method, not a minor of `worktree.deleteByPath`: its request and
  // frames are released and frozen, and a client that lands on the batch
  // method must be able to discover THAT, not negotiate down to a per-target
  // stream it would then have to drive N times. An older host simply omits
  // this method from its manifest, so the compatibility check rejects it at
  // openAck - before the subscribe frame, therefore before any host work -
  // which is what makes fallback safe for a destructive operation.
  "worktree.deleteBatchByPath": {
    1: {
      latestMinor: 4,
      versions: {
        0: {
          contract: worktreeDeleteBatchByPathStreamV10,
        },
        1: {
          contract: worktreeDeleteBatchByPathStreamV11,
        },
        2: {
          contract: worktreeDeleteBatchByPathStreamV12,
        },
        3: {
          contract: worktreeDeleteBatchByPathStreamV13,
        },
        4: {
          contract: worktreeDeleteBatchByPathStreamV14,
        },
      },
    },
  },
  "worktree.changed": {
    1: {
      // @1.1 adds the resume cursor: the host skips the reconnect catch-up
      // frame when the client's last cursor is still current.
      latestMinor: 1,
      versions: {
        0: {
          contract: worktreeChangedV10,
        },
        1: {
          contract: worktreeChangedV11,
        },
      },
    },
  },
  // @1.0 is frozen at the twenty provider ids `1.3.0` shipped; @1.1 is the
  // first minor whose `changed` frame may name Antigravity. A host must not
  // emit that id to a @1.0 subscriber - the frame is an invalidation signal,
  // so withholding it costs a peer nothing it could have acted on. @1.1 is
  // frozen in turn at the twenty-one ids `1.5.0` shipped, and @1.2 is the
  // first that may name a later provider.
  "providers.changed": {
    1: {
      latestMinor: 2,
      versions: {
        0: {
          contract: providersChangedV10,
        },
        1: {
          contract: providersChangedV11,
        },
        2: {
          contract: providersChangedV12,
        },
      },
    },
  },
  "cloud.recovered.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: cloudRecoveredV10,
        },
      },
    },
  },
  "epic.create.subscribe": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicCreateIntentSubscribeV10,
        },
      },
    },
  },
  "speech.dictate": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: speechDictateV10,
        },
      },
    },
  },
  "pr.subscribeListForEpic": {
    1: {
      // @1.1 adds each row's GitHub-native stack membership (`stack`); @1.0
      // stays bound to its frozen row so an older peer's re-parse strips it.
      latestMinor: 1,
      versions: {
        0: {
          contract: prSubscribeListForEpicV10,
        },
        1: {
          contract: prSubscribeListForEpicV11,
        },
      },
    },
  },
  "pr.subscribeDetail": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: prSubscribeDetailV10,
        },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: live draft change frames.
  // HOST-SCOPED — one subscription covers every draft this host holds.
  // A host that predates it never advertises it and the client's
  // subscription degrades to `unsupported`, whose contract is device-local
  // drafts (same as the unary `drafts.*` degrade). Never add it to the
  // unary released floor — that list is fail-closed on the name set.
  //
  // @1.0 is frozen at the draft document `1.5.0` shipped; @1.1 is the first
  // minor whose `upsert` may carry a draft naming a later harness.
  "drafts.subscribe": {
    1: {
      latestMinor: 1,
      versions: {
        0: {
          contract: draftsSubscribeV10,
        },
        1: {
          contract: draftsSubscribeV11,
        },
      },
    },
  },
  "drafts.subscribeChanges": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: draftsSubscribeChangesV10 } },
    },
  },
} as const;

// Keep declaration inference below TypeScript's serialization limit without
// widening any method contract. Each part has its own named inferred type.
const HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION: typeof HOST_STREAM_RPC_REGISTRY_CORE_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_BROWSER_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION &
  Record<
    AssertNever<
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_CORE_DEFINITION,
          | keyof typeof HOST_STREAM_RPC_REGISTRY_BROWSER_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION
        >
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_BROWSER_DEFINITION,
          | keyof typeof HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION
        >
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION,
          keyof typeof HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION
        >
    >,
    never
  > = {
  ...HOST_STREAM_RPC_REGISTRY_CORE_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_BROWSER_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_CORE_TAIL_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_FEATURE_DEFINITION,
};

const HOST_STREAM_RPC_REGISTRY_DEFINITION = {
  ...HOST_STREAM_RPC_REGISTRY_ENVIRONMENT_ARM_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION,
  ...HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION,
  "chat.subscribe": {
    1: {
      latestMinor: CHAT_SUBSCRIBE_RECORDS_MINOR,
      versions: {
        0: {
          contract: chatSubscribeV10,
        },
        1: {
          contract: chatSubscribeV11,
        },
        2: {
          contract: chatSubscribeV12,
        },
        3: {
          contract: chatSubscribeV13,
        },
        4: {
          contract: chatSubscribeV14,
        },
        5: {
          contract: chatSubscribeV15,
        },
        6: {
          contract: chatSubscribeV16,
        },
        7: {
          contract: chatSubscribeV17,
        },
        8: {
          contract: chatSubscribeV18,
        },
        // @1.8 is frozen at the twenty-arm session-anchor union 1.3.0 shipped;
        // @1.9 is the first minor whose `rowContext` may carry an Antigravity
        // anchor. The resolver withholds `sessionAnchor` from a <1.9
        // subscriber rather than sending a frame it cannot decode.
        //
        // @1.9 is itself frozen as the staging builds shipped it (Antigravity
        // anchors and delivery placement, no provider fallback). Provider
        // fallback re-minted ABOVE it at @1.10 rather than folding into it, so
        // a staging @1.9 peer never meets a fallback frame it cannot decode.
        9: {
          contract: chatSubscribeV19,
        },
        // @1.10 is itself frozen as the staging builds shipped it (provider
        // fallback, no shell host). The shell host on a resume trigger and on
        // the queued managed-command item re-minted ABOVE it at @1.11; both
        // keys are defaulted, so a @1.10 peer drops them on parse and nothing
        // is withheld.
        10: {
          contract: chatSubscribeV110,
        },
        // @1.11 is main's shell-host line. It is an INTERVENING FROZEN TIER
        // after the merge: the queued managed-command item and a resume
        // trigger carry the shell's `hostId` here, but the permission mode is
        // still pre-`auto`, because `auto` re-minted ABOVE it at @1.13 and the
        // host refuses to serve an `auto` chat below that minor at all
        // (`MINIMUM_CHAT_SUBSCRIBE_MINOR_FOR_AUTO_MODE`).
        11: {
          contract: chatSubscribeV111,
        },
        // @1.11 is frozen without the draft-image refusal cause: it is the
        // shell-host line, and a host that serves it need not be able to
        // materialize a hash-only draft image at all.
        // @1.12 signals draft-blob materialization at send and adds the
        // optional typed cause to MISSING_ATTACHMENT_BYTES acknowledgements.
        // The host uses projectChatActionAckForVersion to strip it below 1.12.
        // It is still PRE-`auto`: main shipped it before this branch merged.
        12: {
          contract: chatSubscribeV112,
        },
        // @1.13 is the `auto` line. Frozen without the port-forward surface.
        13: {
          contract: chatSubscribeV113,
        },
        // @1.14 is the port-forward line, and the live one: the agent's
        // forwards on the snapshot, `portForwardsChanged`, and the queue item
        // that reports one going `interrupted`. The host PROJECTS all three
        // away below this minor rather than refusing the subscribe.
        14: {
          contract: chatSubscribeV114,
        },
        // @1.15 is host-owned accepted-message delivery. Frozen with the
        // pre-tier approval card since @1.16 opened above it.
        15: {
          contract: chatSubscribeV115,
        },
        // @1.16 adds `tier` on the approval card's judge reason. A defaulted
        // key in a non-strict object: a @1.15 peer drops it on parse, so the
        // host withholds nothing. Frozen since @1.17 opened above it.
        16: {
          contract: chatSubscribeV116,
        },
        // @1.17 adds `sentFromHostId` on `send` / `editUserMessage` and on the
        // queued prompt item: the machine the message was sent from, which
        // places a routed browser realm born on that turn. A defaulted key in
        // a non-strict object at every minor, so the host withholds nothing.
        // Frozen at the pre-`pausedReason` queue and the pre-receipt bodies
        // since @1.18 opened above it, and at the pre-parity cards and events
        // since @1.20 did.
        17: {
          contract: chatSubscribeV117,
        },
        // @1.18 adds `receipt` on a provider notice's metadata (the settled
        // fallback card) and `pausedReason` on the queue. Optional keys in
        // non-strict objects at every minor, so the host withholds nothing: a
        // @1.17 peer drops both on parse. Frozen at the pre-resume skeleton
        // chunk since @1.19 opened above it, and at the pre-parity cards and
        // events since @1.20 did.
        18: {
          contract: chatSubscribeV118,
        },
        // @1.19 adds a nullable skeleton claim on open and `retainedRows` on
        // the first resumed chunk. Older lines keep their complete streams.
        // Frozen at the pre-parity cards and events since @1.20 opened above
        // it; @1.20 keeps the claim and the chunk.
        19: {
          contract: chatSubscribeV119,
        },
        // @1.20 is the Claude-parity line: the suggested prompt (no current
        // host sets it), the thinking-token estimate and its light frame, the
        // `cron` background kind, and the approval card's display facts /
        // `cautious` / `ruleForced`. All live-only; the host PROJECTS each one
        // it sets away below this minor (keys deleted, the frame dropped, the
        // item omitted) rather than refusing the subscribe.
        20: {
          contract: chatSubscribeV120,
        },
        // @1.21 is the first line that may carry a harness added after 1.5.0
        // (Command Code). No shape of its own: a row context's session anchor
        // takes the live union here and the 1.5.0 one on 1.9-1.20, and the
        // host refuses such a chat to a subscriber below this minor.
        // Frozen at the pre-MCP-App message bodies since @1.23 opened above it.
        21: {
          contract: chatSubscribeV121,
        },
        // @1.22 is the open-harness-id line: the leaves a chat names a harness
        // through without the peer acting on it (agent senders, event actors,
        // steer blocks, provider notices, plans, session and plan runtime
        // events) take an open string, so a chat that merely heard from an
        // agent on a harness the peer cannot name is served rather than
        // refused. The head the peer drives keeps the closed enum.
        22: {
          contract: chatSubscribeV122,
        },
        // @1.23 adds agent-MCP App stamps; older peers receive neither.
        23: {
          contract: chatSubscribeV123,
        },
        // @1.24 adds the optional CLI-reported next-run time to cron items.
        // The host deletes the key for @1.20–1.23 and still omits cron below
        // @1.20. Older frame shapes are frozen at those boundaries. Frozen at
        // the pre-conversation user row and queue since @1.25 opened above it.
        24: {
          contract: chatSubscribeV124,
        },
        // @1.25 is the bot-conversation line: `conversationRequest` on a user
        // row (tolerance: optional, stripped by older peers) and the
        // `conversation-message` queue item on the bot's trunk (projection:
        // the host omits it below @1.25, as it omits port-forward below @1.14).
        // Frozen at the pre-delivery tool block and `tool_call.completed`
        // since @1.29 opened above it.
        25: {
          contract: chatSubscribeV125,
        },
        // @1.26 is the task check-in line: the `task-checkin` queue item on a
        // bot's trunk (projection: the host omits it below @1.26, as it omits
        // the conversation-message item below @1.25). @1.25 is frozen at its
        // four-arm queue. Frozen at the pre-delivery tool block and
        // `tool_call.completed` since @1.29 opened above it.
        26: {
          contract: chatSubscribeV126,
        },
        // @1.27 is the task-overdue line: the `task-overdue` queue item on a
        // bot's trunk (projection: the host omits it below @1.27, as it omits
        // the task-checkin item below @1.26). @1.26 is frozen at its five-arm
        // queue. Frozen at the pre-sign-in-park queue since @1.28 opened
        // above it, and at the pre-delivery tool block and
        // `tool_call.completed` since @1.29 did.
        27: {
          contract: chatSubscribeV127,
        },
        // @1.28 adds `signInParked` to the queued prompt item: the host holds
        // an agent's prompt for a provider sign-in, and a person may cancel
        // it. Tolerance: optional, dropped as an unknown key below @1.28.
        // Frozen at the pre-delivery tool block and `tool_call.completed`
        // since @1.29 opened above it.
        28: {
          contract: chatSubscribeV128,
        },
        // 1.29 adds delivery; artifact kinds start at 1.30.
        29: { contract: chatSubscribeV129 },
        30: { contract: chatSubscribeV130 },
        31: { contract: chatSubscribeV131 },
        32: { contract: chatSubscribeV132 },
        33: { contract: chatSubscribeV133 },
        34: { contract: chatSubscribeV134 },
        // @1.35 is the memory-curation line: the `memory-curation` queue item
        // on the main bot's trunk (projection: the host omits it below @1.35,
        // as it omits the task-overdue item below @1.27). @1.34 is frozen at
        // its six-arm queue.
        35: { contract: chatSubscribeV135 },
        // @1.36 keeps @1.35's frames and marks a client with both Managed
        // OpenCode rows, whose plain Managed selection defaults to line 2.
        36: { contract: chatSubscribeV136 },
        37: { contract: chatSubscribeV137 },
        // @1.38 adds `opencodeLineHeld` to the snapshot.
        38: { contract: chatSubscribeV138 },
        // @1.39 is the notification-digest line: the `notification-digest`
        // queue item on a personal bot chat subscribed to its person's feed
        // (projection: the host omits it below @1.39). @1.35 to @1.38 are
        // frozen at their seven-arm queue.
        39: { contract: chatSubscribeV139 },
        // @1.40: a queued steer that would restart the turn needs the person's
        // confirmation (`queueSteerNow.restartConfirmed`), and a refused one
        // names its causes (`actionAck.steerRestartReasons`, stripped below).
        40: { contract: chatSubscribeV140 },
        41: { contract: chatSubscribeV141 },
        // @1.42: the delivery carries the opening's `worktreeIntent`, on the
        // snapshot and `messageDeliveryChanged` (stripped below).
        42: { contract: chatSubscribeV142 },
        // @1.43: the `slack` user message, a plain user row below (see
        // `chat-frame-compat.ts`). A user row may say `spoken`.
        43: { contract: chatSubscribeV143 },
        // @1.44 adds dispatch provenance; older subscribers receive the frozen event.
        44: { contract: chatSubscribeV144 },
        45: { contract: chatSubscribeV145 },
        46: { contract: chatSubscribeV146 },
        // @1.47: a queued prompt's own `worktreeIntent`, on its row and on
        // `queueEdit` (stripped below; an older `queueEdit` upgrades to null).
        47: { contract: chatSubscribeV147 },
        48: { contract: chatSubscribeV148 },
        // @1.49: the open request's `expected` (owner key and public id); a
        // tile carrying one pins this minor, since an older host strips it.
        49: { contract: chatSubscribeV149 },
        // @1.50: the host's block for a sandbox the agent created (dropped below).
        50: { contract: chatSubscribeV150 },
        // @1.51: a chat's open shells only, and shells on another host; shell
        // cards carry host, last status and deleted (stripped below).
        51: { contract: chatSubscribeV151 },
        // @1.52: a tool call's `quotedPersonMessage` and the snapshot's
        // person-write answer with `personWriteChanged` (stripped below).
        52: { contract: chatSubscribeV152 },
        // @1.53: a tool call's `personReaction`, the bot's reaction to one of
        // the person's messages (stripped below).
        53: { contract: chatSubscribeV153 },
        // @1.54: requests an agent raises for a person (stamp and events
        // stripped below; an open permission shows as an approval card).
        54: { contract: chatSubscribeV154 },
        // @1.55: the previous-run retirement hold on snapshots and turn state.
        55: { contract: chatSubscribeV155 },
        // @1.56: 1.55's schema; the host handles reactions. Coupled to the reactions host PR in the root repository. Do not advance the root pin across this commit without it.
        56: { contract: chatSubscribeV156 },
        // @1.57: external sender payloads and reply status.
        [CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR]: {
          contract: chatSubscribeV157,
        },
        // @1.58: connector proposal stamps.
        [CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR]: {
          contract: chatSubscribeV158,
        },
        // @1.59: a send to the person's `nextSteps` (stripped below).
        [CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR]: {
          contract: chatSubscribeV159,
        },
        // @1.60: held records on `loadRange`; record tags and omissions on
        // `range` (a request without `held` gets every record whole).
        [CHAT_SUBSCRIBE_HELD_RECORDS_MINOR]: {
          contract: chatSubscribeV160,
        },
        // @1.61: a host-written card's `skillChange` (no such card below).
        [CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR]: {
          contract: chatSubscribeV161,
        },
        [CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR]: {
          contract: chatSubscribeV162,
        },
        // @1.63: per-subscriber `chatRole`, `accessVerdict` and `publication`, and `accessPublicationChanged` (stripped/dropped below).
        [CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR]: {
          contract: chatSubscribeV163,
        },
        // @1.64: revisioned live `history` fact, `chatHistoryChanged` and `retryHistoryBackfill`.
        [CHAT_SUBSCRIBE_HISTORY_FACT_MINOR]: {
          contract: chatSubscribeV164,
        },
        // @1.65: a person's steer with other settings ends the running turn at its next step gap, or folds in where the turn switches them (`activeTurn.midTurnSettings`).
        [CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR]: {
          contract: chatSubscribeV165,
        },
        // @1.66: forwards on any port from 1 (below, a forward with a port under 1024 is left out).
        [CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR]: {
          contract: chatSubscribeV166,
        },
        // @1.67: a Codex chat's `codexGoal` and `codexGoalChanged` (stripped/withheld below).
        [CHAT_SUBSCRIBE_CODEX_GOAL_MINOR]: {
          contract: chatSubscribeV167,
        },
        // @1.68: deferred trigger cards, foreground resolution and dismissal.
        [CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR]: {
          contract: chatSubscribeV168,
        },
        // @1.69: the delivery names the opening's sender (`senderUserId`, stripped below).
        [CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR]: {
          contract: chatSubscribeV169,
        },
        // @1.70: a secret request answered by the app's own save (`requestSecretSaved`), and the snapshot's `environmentSecretsUsable` (stripped below).
        [CHAT_SUBSCRIBE_SECRET_SAVED_MINOR]: {
          contract: chatSubscribeV170,
        },
        // @1.71: a send whose words were spoken on a call (`spoken`), and the same mark on a queued prompt (stripped below in both directions).
        [CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR]: {
          contract: chatSubscribeV171,
        },
        // @1.72: Focused view's own index (`focused` on the open, `snapshot.focusedIndex`, entries' `focusedClass`; stripped below).
        [CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR]: {
          contract: chatSubscribeV172,
        },
        [CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR]: {
          contract: chatSubscribeV173,
        },
        // @1.74: a tool call's `connectorPost`, `connectorLine` and `answersEvent`, and an approval's line (stripped below), and a webhook's card (`webhook`; below, the block is left out).
        [CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR]: {
          contract: chatSubscribeV174,
        },
        // @1.75: the chat before its first snapshot (`openingTranscript` on the open, and the frame that answers it).
        [CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR]: {
          contract: chatSubscribeV175,
        },
        [CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR]: {
          contract: chatSubscribeV176,
        },
        [CHAT_SUBSCRIBE_OPENING_ELSEWHERE_MINOR]: {
          contract: chatSubscribeV177,
        },
        [CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR]: {
          contract: chatSubscribeV178,
        },
        [CHAT_SUBSCRIBE_HELD_TURN_MINOR]: { contract: chatSubscribeV179 },
        [CHAT_SUBSCRIBE_SEND_CHECK_MINOR]: { contract: chatSubscribeV180 },
        [CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR]: { contract: chatSubscribeV181 },
        [CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR]: {
          contract: chatSubscribeV182,
        },
        [CHAT_SUBSCRIBE_RECORDS_MINOR]: { contract: chatSubscribeV183 },
      },
    },
  },
} as const;

// `chat.subscribe`'s value slot is widened to the generic
// `UncheckedStreamMethodVersionRegistry` shape here rather than reusing
// `typeof HOST_STREAM_RPC_REGISTRY_DEFINITION` (which includes it): every
// OTHER streaming method is built from `typeof
// HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION`, a const that never contains
// `chat.subscribe`'s 6-minor discriminated-union schema, so `.d.ts` emission
// never has to print it - `keyof HostStreamRpcRegistry` and `ParamsOf<...>`
// stay precise for every method except `chat.subscribe`. Its callers (e.g.
// `ChatStreamClient`) lose compile-time verification of their open-request
// shape against this registry alone; they still get it from the
// directly-imported contract const (`chatSubscribeV15`), so this is a
// narrow, intentional trade-off - confirmed by a full workspace
// compile+build with this annotation in place.
type HostStreamRpcMethodMap = typeof HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION &
  typeof HOST_STREAM_RPC_REGISTRY_ENVIRONMENT_ARM_DEFINITION & {
    readonly "chat.subscribe": UncheckedStreamMethodVersionRegistry;
  } & Record<
    AssertNever<
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION,
          | keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION
        >
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION,
          keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION
        >
      | Extract<
          keyof typeof HOST_STREAM_RPC_REGISTRY_ENVIRONMENT_ARM_DEFINITION,
          | keyof typeof HOST_STREAM_RPC_REGISTRY_OTHER_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_DEFINITION
          | keyof typeof HOST_STREAM_RPC_REGISTRY_NOTIFICATIONS_FEED_DEFINITION
        >
    >,
    never
  >;

export type HostStreamRpcRegistry =
  VersionedStreamRpcRegistry<HostStreamRpcMethodMap>;

// Annotated with `HostStreamRpcRegistry` itself (not `typeof
// HOST_STREAM_RPC_REGISTRY_DEFINITION`, which is more precise but exceeds
// TS7056's declaration-emit ceiling once `chat.subscribe` alone carries this
// many minors): `defineVersionedStreamRpcRegistry` still runs its structural
// pass over the full precise literal at this call site, and the static-registry
// check validates it in full at build time and in CI (nothing here weakens
// either), and
// its precise return type remains assignable to this narrower annotation
// (the only difference is `chat.subscribe`'s widened value slot, and a
// branded, more precise value is always assignable into an unbranded,
// less precise hole) - confirmed by a full workspace compile+build with
// this annotation in place.
export const hostStreamRpcRegistry: HostStreamRpcRegistry =
  defineVersionedStreamRpcRegistry(HOST_STREAM_RPC_REGISTRY_DEFINITION);

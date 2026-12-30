// The chat rules the web app shares (apps/web/src/lib/mate-chat/README.md),
// under one name. Everything the phone's chat decides rather than draws
// comes from here, so the two chats cannot drift apart.

import type { ProjectedTranscript } from "../../../web/src/lib/mate-chat/project-transcript";

export { answersOnly, applyEdits } from "../../../web/src/lib/mate-chat/transcript";
export {
  projectAgentTranscript,
  type ProjectedTranscript,
  type RunPartData,
} from "../../../web/src/lib/mate-chat/project-transcript";
export { formatElapsed, glimpse, settlementReason } from "../../../web/src/lib/mate-chat/tool-facts";
export { THINKING_OPTIONS, type ThinkingOption } from "../../../web/src/lib/mate-chat/thinking";
export { MONO_PROVIDERS, opticalSize, providerName } from "../../../web/src/lib/mate-chat/providers";
export {
  CHANNEL_GROUP_MS,
  CHANNEL_WAKE_REFUSED,
  CHANNEL_WORKING_MS,
  channelEventShown,
  channelLineText,
  channelName,
  channelWorkingLine,
  describeChannelEvent,
  mentionRanges,
  type ChannelLinePart,
} from "../../../web/src/lib/mate-chat/channels";
export {
  MATE_TOOL_LABELS,
  isMateTool,
  mateLiveStatus,
  mateMoment,
  mateToolDetail,
  withoutOtherChannels,
} from "../../../web/src/lib/mate-chat/mate-activity";

/** One message of the projected thread. */
export type ThreadMessage = ProjectedTranscript["list"][number];
/** One part of a message's content. */
export type ThreadPart = Exclude<ThreadMessage["content"], string>[number];
export { callLine, callParty, usNumber } from "../../../web/src/lib/mate-chat/phone";
export {
  mateVoice,
  spokenTurn,
  spokenTurns,
  typedTurn,
  voiceCall,
  type Voice,
  type VoiceAgent,
  type VoiceWire,
} from "../../../web/src/lib/mate-chat/voice-call";
export { messageQueue, onItsWay, type Queued } from "../../../web/src/lib/mate-chat/message-queue";
export { loadedSince, macOf, withMacItems, type MacItem } from "../../../web/src/lib/mate-chat/mac-items";
export { alreadyTaken, sendKeys } from "../../../web/src/lib/mate-chat/send-keys";
export { chatDigest, latestReply } from "../../../web/src/lib/mate-chat/voice-chat";

// What electron/cloud needs from npm and from the web app, bundled into one file, electron/cloud/clients.cjs, since the packaged
// app carries no node_modules. The chat's rules come from the folder the web and the iPhone app share, so no two chats drift apart.

export { ConvexClient } from "convex/browser";
export { anyApi } from "convex/server";
export { createFlueClient } from "@flue/sdk";
export { projectAgentTranscript } from "../../web/src/lib/mate-chat/project-transcript";
export { answersOnly, applyEdits } from "../../web/src/lib/mate-chat/transcript";
export { MATE_TOOL_LABELS, isMateTool, mateLiveStatus, mateToolDetail, withoutOtherChannels } from "../../web/src/lib/mate-chat/mate-activity";
export { settlementReason } from "../../web/src/lib/mate-chat/tool-facts";
export { THINKING_OPTIONS } from "../../web/src/lib/mate-chat/thinking";
export { spokenTurns, typedTurn } from "../../web/src/lib/mate-chat/voice-call";
export { messageQueue } from "../../web/src/lib/mate-chat/message-queue";
export { formatCredits } from "../../web/convex/billing/creditUnit";
export { shortModelName } from "../../web/src/lib/mate-chat/model-facts";
export { SHARING_LEVEL_LABEL, channelName } from "../../web/src/lib/mate-chat/channels";
export { KIND_LABELS, channelLabel, describe, entryBody, principalLabel } from "../../web/src/components/mate-audit/describe";
export { canonicalScope, scopeName } from "../../web/convex/lib/mateChannels";
export { appOfToolCall, preparedCopyAt } from "../../web/src/lib/mate-chat/app-cards";
export { parseSkillFile, skillFile } from "../../web/convex/lib/skills";
export { PHONE_CREDITS_PER_MINUTE, phonePriceCents } from "../../web/convex/lib/matePhone";
export { answerText, openAsk } from "../../web/src/components/apps/builder-questions-logic";
export { dataModelChanges, handoffRedirect, looksLikeEmail, normalizeSecretName, previewAddress, releaseInProgress, secretNameProblem, suggestAppName } from "../../web/src/components/apps/logic";

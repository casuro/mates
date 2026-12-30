// Whom a call can be with (call.ts): a mate, or the builder of an app.
import { appVoice, mateVoice } from "../../../web/src/lib/mate-chat/voice-call";
import type { Api, AppAsk, AppView, Need, State } from "../types";
import type { OnCall } from "./call";

const asks = ({ kind, title }: Need) => (kind === "question" ? title : kind === "approve" ? `I need your yes on the screen: ${title}` : `I need you to take over on the screen: ${title}`);

export function mateOnCall(id: string, api: Pick<Api, "chat" | "state" | "onState" | "send" | "stop" | "answer" | "openCall">): OnCall {
  let state: State | null = null;
  const needs = () => state!.needs.filter((n) => n.mateId === id).sort((a, b) => a.at - b.at);
  return {
    id, gone: "This mate is gone", chat: () => api.chat(id),
    follow: (changed) => ({ off: api.onState((s) => { state = s; changed(); }), read: api.state().then((s) => { state ??= s; }) }),
    now() {
      const mate = state?.mates.find((m) => m.id === id), need = mate && needs()[0];
      return mate ? { name: mate.name, instructions: mateVoice(mate.name), voice: mate.voice, busy: mate.status !== "idle", step: mate.doing ?? "", need: need && { id: need.id, words: asks(need) }, blocked: state!.cloud.account?.blocked } : null;
    },
    open: (offer) => api.openCall(id, offer),
    // A message would wait behind the very question it answers. An approval is answered on the screen.
    send(words) { const question = needs().find((n) => n.kind === "question"); return question ? api.answer(question.id, { answer: "yes", text: words }) : api.send(id, words); },
    stop: () => api.stop(id),
  };
}

/** Its questions with what there is to pick, a sentence each. */
const askedAloud = ({ questions }: AppAsk) => questions.map(({ question, options }) => {
  const names = options.map((o) => o.label), last = names.pop();
  return `${question.trim().replace(/[?.:]+$/, "")}: ${names.length ? `${names.join(", ")} or ${last}` : last}?`;
}).join(" ");

export function appOnCall(id: string, api: Pick<Api, "state" | "onState" | "openCall"> & { apps: Pick<Api["apps"], "chat" | "get" | "onApp" | "send" | "stop"> }): OnCall {
  let state: State | null = null, view: AppView | null = null;
  return {
    id, gone: "This app is gone", chat: () => api.apps.chat(id),
    follow(changed) {
      const offs = [api.onState((s) => { state = s; changed(); }), api.apps.onApp((of, v) => { if (of === id) view = v; })];
      return { off: () => offs.forEach((f) => f()), read: Promise.all([api.state().then((s) => { state ??= s; }), api.apps.get(id).then((v) => { view ??= v; })]) };
    },
    now() {
      const app = state?.apps?.find((a) => a.id === id);
      if (!app || !view) return null;
      const { ask, kit, problem, builder } = view, name = builder.name === "Builder" ? "" : builder.name;
      return {
        name: name || "The builder", instructions: appVoice(app.name, name), voice: builder.voice,
        busy: app.status === "building" && app.doing !== "Publishing", step: app.doing ?? "",
        need: ask ? { id: ask.id, words: askedAloud(ask), goesOn: true } : kit && kit.is !== "downloading" ? { id: "kit", words: "This Mac needs its tools for building first. Get them on the screen." } : undefined,
        failure: problem ? `The app could not be set up. ${problem}` : undefined,
        blocked: state!.cloud.account?.blocked,
      };
    },
    open: (offer) => api.openCall(null, offer),
    // It does not wait for its answer: whatever is written to it next is the answer.
    send: (words) => api.apps.send(id, words),
    stop: () => api.apps.stop(id),
  };
}

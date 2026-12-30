import { useEffect } from "react";
import { Check, Play } from "../icons";
import { Button } from "../kit";
import { attempt, cn } from "../lib";
import { useAppState } from "../panes";
import { hush, ReadOut, useVoice } from "../speech";
import { Section } from "./kit";

const LINE = "Good morning. Your notes are ready, and there is one thing to look at today.";

/** Who reads messages out loud. Nothing where this Mac has no voice. */
export function Voice() {
  const { speech } = useAppState(), voices = speech?.voices, [chosen, choose] = useVoice();
  // What was being tried is not wanted once the page is left.
  useEffect(() => hush, []);
  if (!voices?.length) return null;
  return (
    <Section title="Voice" action={speech?.kept && <Button kind="quiet" small onClick={() => { hush(); void attempt(window.api.speech!.remove()); }}>Remove voice</Button>}>
      <div role="radiogroup" aria-label="Voice" className="divide-y divide-border">
        {voices.map((v) => (
          <div key={v.id} className="flex min-h-11 items-center gap-1.5">
            <label className="-ml-2 flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 font-medium transition-colors hover:bg-tint/6 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
              <input type="radio" name="voice" className="sr-only" checked={v.id === chosen} onChange={() => choose(v.id)} />
              <span className="truncate">{v.name}</span><Check size={14} className={cn("shrink-0", v.id !== chosen && "invisible")} />
            </label>
            <ReadOut item={`voice/${v.id}`} text={LINE} voice={v.id} what={`Play ${v.name}`} icon={<Play size={14} />} className="-mr-[5px]" />
          </div>
        ))}
      </div>
    </Section>
  );
}

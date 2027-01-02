import type { ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import type { MateFile } from "@/lib/mate-file";

// What a mate from a link is made of, for whoever adds or allows it. The words
// are a stranger's: each is shown as text, never as HTML, Markdown or a link.

type Parts = Pick<MateFile, "job" | "knows" | "lessons" | "apps"> & { routines: { name: string; when: string; task: string }[] };

/** `fill`: what the parts stand out with. `open`: the routines say what they do at once. */
export function MateParts({ job, knows, routines, lessons, apps, fill, open }: Parts & { fill: string; open?: boolean }) {
  return (
    <div className="flex w-full flex-col gap-6">
      <Part title="What it does" fill={fill}>
        <p className="px-4 py-3 break-words whitespace-pre-wrap">{job}</p>
      </Part>
      {knows.length > 0 && (
        <Part title="What it knows" fill={fill}>
          <Rows>{knows.map((fact, i) => <li key={i} className="px-4 py-2.5 break-words">{fact}</li>)}</Rows>
        </Part>
      )}
      {routines.length > 0 && (
        <Part title="Routines" fill={fill}>
          <Rows>{routines.map((routine, i) => <More key={i} title={routine.name} beside={routine.when} open={open}>{routine.task}</More>)}</Rows>
        </Part>
      )}
      {lessons.length > 0 && (
        <Part title="Lessons" fill={fill}>
          <Rows>{lessons.map((lesson, i) => <More key={i} title={lesson.title}>{[lesson.description, lesson.body].filter(Boolean).join("\n\n")}</More>)}</Rows>
        </Part>
      )}
      {apps.length > 0 && (
        <Part title="Apps" fill={fill}>
          <Rows>
            {apps.map((app, i) => (
              <li key={i} className="px-4 py-2.5 break-words">
                {app.name}
                <span className="block text-[13px] break-all text-casuro-dark/60">{app.url}</span>
              </li>
            ))}
          </Rows>
        </Part>
      )}
    </div>
  );
}

function Part({ title, fill, children }: { title: string; fill: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-1.5 px-4 text-[13px] leading-5 text-casuro-dark/60">{title}</h2>
      <div className={cn("overflow-hidden rounded-xl text-[14px] leading-5", fill)}>{children}</div>
    </section>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <ul className="divide-y divide-casuro-dark/[0.06]">{children}</ul>;

/** One that opens to its whole text. */
function More({ title, beside, open, children }: { title: string; beside?: string; open?: boolean; children: string }) {
  return (
    <li>
      <details className="group" open={open}>
        <summary className="flex cursor-pointer list-none items-start gap-2 px-4 py-2.5 outline-none focus-visible:bg-casuro-dark/[0.04] [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block break-words">{title}</span>
            {beside && <span className="block text-[13px] text-casuro-dark/60 first-letter:uppercase">{beside}</span>}
          </span>
          <CaretRight aria-hidden className="mt-1 size-3 shrink-0 text-casuro-dark/40 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        </summary>
        <p className="px-4 pb-3 break-words whitespace-pre-wrap text-casuro-dark/70">{children}</p>
      </details>
    </li>
  );
}

import { AuthFrame, GO, MatesMark } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

// What a lesson's link opens, for anybody who has it. The words are a
// stranger's: each is shown as text, never as HTML, Markdown or a link.

export function SharedLessonPage({ title, description, steps, open }: { title: string; description: string; steps: string[]; open: string }) {
  return (
    <main className="grid min-h-[100dvh] w-full grid-cols-[minmax(0,1fr)] place-items-center bg-casuro-muted px-6 py-10 text-foreground">
      <div className="flex w-full max-w-[420px] flex-col items-center">
        <MatesMark className="size-16" />
        <h1 className="mt-3 max-w-full text-center font-[family-name:var(--font-schibsted)] text-[19px] leading-6 font-medium tracking-[-0.01em] break-words text-balance">{title}</h1>
        {description && <p className="mt-1.5 max-w-full text-center text-[14px] leading-5 break-words text-pretty text-casuro-dark/60">{description}</p>}
        <ol className="mt-5 w-full divide-y divide-casuro-dark/[0.06] rounded-xl bg-background px-4 text-[14px] leading-5">
          {steps.map((step, i) => (
            <li key={i} className="flex gap-3 py-3">
              <span aria-hidden className="min-w-4 shrink-0 text-right text-casuro-dark/40 tabular-nums">{i + 1}</span>
              <span className="min-w-0 break-words">{step}</span>
            </li>
          ))}
        </ol>
        <div className="mt-5 w-full max-w-[260px]">
          <Button asChild variant="casuroDark" className={GO}>
            <a href={open}>Open in Mates</a>
          </Button>
        </div>
      </div>
    </main>
  );
}

export const LessonGone = () => <AuthFrame title="This lesson is no longer shared" />;

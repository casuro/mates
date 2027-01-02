import { AuthFrame } from "@/components/auth/auth-frame";
import { sayWhen, type MateFile } from "@/lib/mate-file";
import { avatarOfPicture } from "@/lib/own-avatar";
import { AddLink } from "./add-mate";
import { MateAvatar } from "./mate-avatar";
import { MateParts } from "./mate-parts";

// What a shared mate's link opens, for anybody who has it. All it says is
// here, so that whoever adds the mate can read what it will be told. `seen`
// is the mark of that text and its `picture` (lib/mate-file.ts markOf).

export function SharedMatePage({ mate, picture, seen, token }: { mate: MateFile; picture: string | null; seen: string; token: string }) {
  const { name, description, face } = mate;
  return (
    <main className="min-h-[100dvh] w-full bg-casuro-muted px-5 py-12 text-foreground">
      <div className="mx-auto flex w-full max-w-[480px] flex-col items-center">
        <span className="block size-[104px] overflow-hidden rounded-[28%] bg-background">
          <MateAvatar name={name} label="" shape={face} avatar={avatarOfPicture(picture)} size={104} className="block" />
        </span>
        <h1 className="mt-3 max-w-full text-center font-[family-name:var(--font-schibsted)] text-[24px] leading-7 font-medium tracking-[-0.02em] break-words text-balance">{name}</h1>
        {description && <p className="mt-1.5 max-w-full text-center text-[14px] leading-5 break-words text-pretty text-casuro-dark/60">{description}</p>}
        <div className="mt-4 mb-6 w-full max-w-[260px]">
          <AddLink token={token} seen={seen} />
        </div>
        <MateParts {...mate} routines={mate.routines.map(({ name, when, task }) => ({ name, when: sayWhen(when), task }))} fill="bg-background" />
      </div>
    </main>
  );
}

export const MateGone = () => <AuthFrame title="This mate is no longer shared" />;

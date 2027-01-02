import { AuthFrame, MatesMark } from "@/components/auth/auth-frame";
import type { MateFile } from "@/lib/mate-file";
import { PRODUCT_NAME } from "@/lib/site";
import { AddLink } from "./add-mate";
import { SharedMateCard } from "./shared-mate-card";

// What a shared mate's link opens, for anybody who has it: the card its owner
// shared it from. All it says is here, so that whoever adds the mate can read
// what it will be told. `seen` is the mark of that text and its `picture`
// (lib/mate-file.ts markOf).

export function SharedMatePage({ mate, picture, seen, token }: { mate: MateFile; picture: string | null; seen: string; token: string }) {
  return (
    <main className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-casuro-muted px-4 py-10 text-casuro-dark">
      <div className="mb-6 flex items-center gap-2 text-[15px] leading-5 font-medium">
        <MatesMark className="size-6" />
        {PRODUCT_NAME}
      </div>
      <SharedMateCard mate={mate} picture={picture}>
        <AddLink token={token} seen={seen} />
      </SharedMateCard>
    </main>
  );
}

export const MateGone = () => <AuthFrame title="This mate is no longer shared" />;

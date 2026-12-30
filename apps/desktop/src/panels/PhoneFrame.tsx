// The phone is the web app's (apps/web/src/components/ui/apple-iphone-17-pro.tsx), from Cult UI (MIT, cult-ui.com). See THIRD_PARTY_NOTICES.md.
import type { ReactNode } from "react";
import { clock, cn, useNow } from "../lib";

const TITANIUM = "linear-gradient(135deg, rgb(255 255 255 / 0.15) 0%, transparent 25%, transparent 75%, rgb(0 0 0 / 0.1) 100%), linear-gradient(145deg, #454549 0%, #3d3d41 15%, #363839 30%, #3a3a3e 50%, #424246 70%, #3b3b3f 85%, #343438 100%)";
const KEY = "linear-gradient(180deg, #424246 0%, #3a3a3e 30%, #363839 50%, #3a3a3e 70%, #424246 100%)";
const Key = ({ className }: { className: string }) => <span aria-hidden className={cn("absolute w-[3px]", className)} style={{ background: KEY }} />;

/**
 * A phone in the middle of the panel, with `children` on its screen. As wide as the panel lets it, and as tall as a phone
 * is; in a low window it narrows to 256 px and is then cut shorter, so that its foot, where the buttons are, is always in sight.
 */
export function PhoneFrame({ children }: { children: ReactNode }) {
  const time = clock(useNow(10_000)).replace(/\s?[AP]M$/i, "");
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
      <div className="relative h-[min(100cqh-24px,var(--wide)*2.092)] w-(--wide) rounded-[55px] p-[3px] shadow-[0_10px_28px_-14px_rgb(15_23_42/0.18)] [--wide:min(100cqw-24px,max(256px,min(340px,(100cqh-24px)*0.478)))]" style={{ background: TITANIUM }}>
        <div className="h-full rounded-[52px] bg-[#0a0a0a] p-[3px]">
          <div className="relative flex h-full flex-col overflow-hidden rounded-[49px] bg-background pt-12 pb-6 text-foreground [--surface:var(--background)]">
            <div aria-hidden className="absolute inset-x-0 top-0 flex items-center justify-between px-6 pt-[17px]">
              <span className="text-[13px] leading-4 font-medium tabular-nums">{time}</span>
              <span className="flex items-center gap-1">
                <span className="flex items-end gap-px">{[5, 7, 9, 11].map((h) => <span key={h} className="w-[3px] rounded-[1px] bg-foreground" style={{ height: h }} />)}</span>
                <span className="h-[11px] w-[22px] rounded-[4px] border border-foreground/30 p-px"><span className="block h-full w-[90%] rounded-[2px] bg-foreground" /></span>
              </span>
            </div>
            <span aria-hidden className="absolute top-3 left-1/2 h-7 w-[90px] -translate-x-1/2 rounded-full bg-black dark:ring-1 dark:ring-white/10" />
            {children}
            <span aria-hidden className="absolute bottom-2 left-1/2 h-1 w-28 -translate-x-1/2 rounded-full bg-foreground/80" />
          </div>
        </div>
        <Key className="top-[28%] -right-[3px] h-[65px] rounded-r-sm" /><Key className="top-[20%] -left-[3px] h-[22px] rounded-l-sm" /><Key className="top-[27%] -left-[3px] h-10 rounded-l-sm" /><Key className="top-[36%] -left-[3px] h-10 rounded-l-sm" />
      </div>
    </div>
  );
}

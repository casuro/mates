"use client";

// An iPhone 17 Pro: titanium frame, bezel, Dynamic Island, status bar and
// home indicator around whatever is on the screen. From Cult UI
// (cult-ui.com/docs/components/apple-iphone-17-pro, MIT), kept as our own
// copy and trimmed: sized by the caller rather than a fixed 700px height,
// and without the demo's tap-to-expand island and its sample music player,
// so a tap on the screen reaches the screen.

import type { ReactNode } from "react";
import { Wifi } from "lucide-react";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";

const FRAME_COLORS = {
  graphite: {
    gradient:
      "linear-gradient(145deg, #454549 0%, #3d3d41 15%, #363839 30%, #3a3a3e 50%, #424246 70%, #3b3b3f 85%, #343438 100%)",
    button: "linear-gradient(180deg, #424246 0%, #3a3a3e 30%, #363839 50%, #3a3a3e 70%, #424246 100%)",
  },
  silver: {
    gradient:
      "linear-gradient(145deg, #e8e8e8 0%, #d4d4d4 15%, #c0c0c0 30%, #d0d0d0 50%, #e0e0e0 70%, #cccccc 85%, #b8b8b8 100%)",
    button: "linear-gradient(180deg, #e0e0e0 0%, #c8c8c8 30%, #b0b0b0 50%, #c8c8c8 70%, #e0e0e0 100%)",
  },
  gold: {
    gradient:
      "linear-gradient(145deg, #ff9544 0%, #f88535 15%, #F77E2D 30%, #f88535 50%, #ff9040 70%, #f88030 85%, #F77E2D 100%)",
    button: "linear-gradient(180deg, #ff9040 0%, #f88535 30%, #F77E2D 50%, #f88535 70%, #ff9040 100%)",
  },
  blue: {
    gradient:
      "linear-gradient(145deg, #3f4459 0%, #383c50 15%, #32374B 30%, #383c50 50%, #3d4256 70%, #363a4e 85%, #32374B 100%)",
    button: "linear-gradient(180deg, #3d4256 0%, #383c50 30%, #32374B 50%, #383c50 70%, #3d4256 100%)",
  },
};

type FrameColor = keyof typeof FRAME_COLORS;

/** Light on the titanium, drawn on the frame alone: over the whole phone it greyed the screen's corner. */
const FRAME_HIGHLIGHT = "linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, transparent 25%, transparent 75%, rgba(0, 0, 0, 0.1) 100%)";

/** Per-finish lighting for the left rail; silver and blue reuse graphite's. */
const LEFT_BUTTON_LIGHTING = {
  graphite: {
    beforeShadow:
      "before:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),inset_1px_0_0_rgba(255,255,255,0.15),inset_0_-1px_0_rgba(0,0,0,0.28)]",
    afterClasses: "after:bg-gradient-to-b after:from-black/50 after:via-black/20 after:to-transparent",
    boxShadow:
      "-1px 0 0 0 rgba(255, 255, 255, 0.16), -2px 3px 5px -1px rgba(0, 0, 0, 0.34), -4px 5px 12px -2px rgba(0, 0, 0, 0.2), inset 1px 0 1px rgba(255, 255, 255, 0.12)",
  },
  gold: {
    beforeShadow:
      "before:shadow-[inset_0_1px_0_rgba(255,228,195,0.5),inset_1px_0_0_rgba(255,240,215,0.3),inset_0_-1px_0_rgba(115,52,18,0.38)]",
    afterClasses:
      "after:bg-gradient-to-b after:from-[rgba(72,36,14,0.58)] after:via-[rgba(72,36,14,0.22)] after:to-transparent",
    boxShadow:
      "-1px 0 0 0 rgba(255, 246, 225, 0.24), -2px 3px 5px -1px rgba(48, 24, 8, 0.34), -4px 5px 12px -2px rgba(80, 40, 14, 0.2), inset 1px 0 1px rgba(255, 232, 205, 0.22)",
  },
};

function LeftRailButton({ frameColor, className }: { frameColor: FrameColor; className?: string }) {
  const lighting = frameColor === "gold" ? LEFT_BUTTON_LIGHTING.gold : LEFT_BUTTON_LIGHTING.graphite;
  return (
    <div
      aria-hidden
      className={cn(
        "absolute -left-[3px] isolate w-[3px] overflow-visible rounded-l-sm",
        "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-l-sm before:content-['']",
        lighting.beforeShadow,
        "after:pointer-events-none after:absolute after:top-[calc(100%-2px)] after:-right-px after:-left-px after:z-0 after:h-2.5 after:opacity-[0.72] after:blur-xs after:content-['']",
        lighting.afterClasses,
        className,
      )}
      style={{ background: FRAME_COLORS[frameColor].button, boxShadow: lighting.boxShadow }}
    />
  );
}

export const DYNAMIC_ISLAND_SIZES = {
  default: { width: 110, height: 32, borderRadius: 16 },
  compact: { width: 90, height: 28, borderRadius: 14 },
  expanded: { width: 280, height: 56, borderRadius: 32 },
};

export type DynamicIslandSize = keyof typeof DYNAMIC_ISLAND_SIZES;

export interface IPhoneProps {
  /** What is on the screen. It fills the screen below the status bar. */
  children?: ReactNode;
  /** Size the phone by its width; the height follows from the iPhone's proportions. */
  className?: string;
  /** Classes for the screen's content area, under the status bar. */
  screenClassName?: string;
  frameColor?: FrameColor;
  dynamicIslandSize?: DynamicIslandSize;
  /** Shown inside the island when it is not at its resting sizes. */
  dynamicIslandContent?: ReactNode;
  showStatusBar?: boolean;
  showHomeIndicator?: boolean;
  /** The status bar's clock, as "9:41". */
  time?: string;
  /** 0 to 100. */
  batteryLevel?: number;
  /** 0 to 4 bars. */
  signalStrength?: number;
}

export function IPhone17Pro({
  children,
  className,
  screenClassName,
  frameColor = "graphite",
  dynamicIslandSize = "default",
  dynamicIslandContent,
  showStatusBar = true,
  showHomeIndicator = true,
  time = "9:41",
  batteryLevel = 94,
  signalStrength = 4,
}: IPhoneProps) {
  const frame = FRAME_COLORS[frameColor];
  const island = DYNAMIC_ISLAND_SIZES[dynamicIslandSize];
  const resting = dynamicIslandSize === "default" || dynamicIslandSize === "compact";

  return (
    <div className={cn("relative", className)} style={{ aspectRatio: "71.5 / 149.6" }}>
      {/* Outer shadow: a soft lift, not a drop (the demo's was much heavier) */}
      <div
        aria-hidden
        className="absolute inset-0 rounded-[55px]"
        style={{ boxShadow: "0 10px 28px -14px rgba(15, 23, 42, 0.18)" }}
      />

      {/* Titanium frame, black bezel, screen */}
      <div className="absolute inset-0 rounded-[55px]" style={{ background: `${FRAME_HIGHLIGHT}, ${frame.gradient}`, padding: "3px" }}>
        <div className="relative h-full w-full overflow-hidden rounded-[52px]" style={{ background: "#0a0a0a", padding: "3px" }}>
          <div className="relative h-full w-full overflow-hidden rounded-[49px] bg-background">
            {showStatusBar && (
              <div className="absolute top-0 right-0 left-0 z-10 flex items-center justify-between px-6 pt-4 text-xs font-medium text-casuro-dark">
                <div className="mt-1 ml-1 flex w-14 items-center gap-1">
                  <span className="text-[14px] font-semibold tracking-tight tabular-nums">{time}</span>
                </div>
                <div aria-hidden className="flex w-17 items-center justify-end gap-[5px]">
                  <div className="flex items-end gap-px">
                    {[1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        className="w-[3px] rounded-[1px] bg-black"
                        style={{ height: `${3 + i * 2}px`, opacity: i <= signalStrength ? 1 : 0.3 }}
                      />
                    ))}
                  </div>
                  <Wifi className="size-3.5 text-casuro-dark" size={13} strokeWidth={2} />
                  <div className="relative flex items-center">
                    <div className="relative h-[12px] w-[24px] rounded-[4px] border border-casuro-dark/20 ring-1 ring-white/5">
                      <div
                        className="absolute top-[1.2px] bottom-px left-[1.2px] rounded-[2.5px] bg-casuro-dark/90"
                        style={{ width: `${Math.max(0, Math.min(100, batteryLevel)) * 0.19}px` }}
                      />
                    </div>
                    <div className="ml-[0.5px] h-[5px] w-[1.5px] rounded-r-sm bg-black/40" />
                  </div>
                </div>
              </div>
            )}

            {/* Dynamic Island */}
            <motion.div
              aria-hidden={resting}
              animate={{ width: island.width, height: island.height, borderRadius: island.borderRadius }}
              transition={{ type: "spring", stiffness: 400, damping: 30 }}
              className="absolute top-3 left-1/2 z-20 flex max-w-[calc(100%-18px)] -translate-x-1/2 items-center justify-center overflow-hidden bg-black"
            >
              {resting ? (
                <div
                  className="absolute right-3 size-[10px] rounded-full"
                  style={{
                    background: "radial-gradient(circle at 30% 30%, #2a3a5a 0%, #0f1520 60%, #000 100%)",
                    boxShadow: "inset 0 0 2px rgba(100, 150, 255, 0.3)",
                  }}
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center p-3 text-white">{dynamicIslandContent}</div>
              )}
            </motion.div>

            <div className={cn("absolute inset-0 flex flex-col pt-14", screenClassName)}>{children}</div>

            {showHomeIndicator && (
              <div aria-hidden className="absolute bottom-2 left-1/2 -translate-x-1/2">
                <div className="h-1 w-32 rounded-full bg-black/80" />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Side buttons: power on the right, action and volume on the left */}
      <div
        aria-hidden
        className="absolute top-[28%] -right-[3px] h-[65px] w-[3px] rounded-r-sm"
        style={{
          background: frame.button,
          boxShadow:
            "1px 0 0 0 rgba(255, 255, 255, 0.15), 2px 1px 3px -1px rgba(0, 0, 0, 0.25), 3px 2px 6px 0 rgba(0, 0, 0, 0.15), inset -1px 0 1px rgba(255, 255, 255, 0.1)",
        }}
      />
      <LeftRailButton frameColor={frameColor} className="top-[20%] h-[22px]" />
      <LeftRailButton frameColor={frameColor} className="top-[27%] h-[40px]" />
      <LeftRailButton frameColor={frameColor} className="top-[36%] h-[40px]" />

    </div>
  );
}

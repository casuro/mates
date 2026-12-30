"use client";

// The app's chart kit, after Mono Charts (amicro.vercel.app/mono-charts):
// one ink, rounded geometry, minimalist type. Those are demo pieces with
// their data baked in; these take data and keep the look. Every chart in
// the app draws with this, so a bar here and a bar on the cost ledger are
// the same bar.
//
// The vocabulary: a card with an eyebrow, a headline number, a stage the
// chart sits in, and a footer line; pill bars with an 8px radius on every
// corner; splines with round caps over a soft gradient; a dashed grid at
// five percent; ten-point ticks in a quiet gray. Series beyond the first
// are tones of the same ink rather than other colours.

// The ink is the theme's, so a chart turns with the
// page; SVG attributes resolve a CSS variable like any style.
export const INK = "var(--color-casuro-dark)";
export const GRID = "color-mix(in srgb, var(--color-casuro-dark) 6%, transparent)";
export const TICK = "#A1A1AA";

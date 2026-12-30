// The page's content policy refuses the inline script Vite's React plugin adds while developing, so
// what that script would set is set here, before any component loads. Gone from the built app.
if (import.meta.env.DEV) {
  const w = window as unknown as Record<string, unknown>;
  w.$RefreshReg$ = () => {};
  w.$RefreshSig$ = () => (type: unknown) => type;
}
export {};

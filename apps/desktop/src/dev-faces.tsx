// The faces at the sizes they are used, on every surface they stand on: /?faces while developing (main.tsx).
import { Avatar } from "./Avatar";
import { CHARACTERS } from "./faces";

const SURFACES = ["bg-background [--surface:var(--background)]", "bg-worktree-sidebar [--surface:var(--worktree-sidebar)]", "bg-worktree-sidebar-accent [--surface:var(--worktree-sidebar-accent)]"];
const Sheet = () => SURFACES.map((s) => (
  <div key={s} className={`space-y-4 p-5 ${s}`}>
    {[14, 20, 24, 32, 40, 96].map((size) => (
      <div key={size} className="flex items-end gap-3">
        {Object.keys(CHARACTERS).map((c) => <Avatar key={c} face={c} size={size} />)}
        <Avatar face="penguin" size={size} status="working" /><Avatar face="koala" size={size} status="waiting" />
      </div>
    ))}
  </div>
));

export const FaceSheet = () => (
  <div className="h-full overflow-auto">
    {["light", "dark"].map((scheme) => <div key={scheme} className="flex" style={{ colorScheme: scheme }}><Sheet /></div>)}
  </div>
);

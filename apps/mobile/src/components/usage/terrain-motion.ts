import { terrain } from "@/lib/usage";

// How the terrain moves, apart from how it is drawn: it tilts up from flat,
// coasts after a flick and is pulled back at the edges, as on the web
// (apps/web/src/components/kokonutui/activity-terrain.tsx). Frames are asked
// for only while something is moving.

/** Spin keeps going after a flick and slows on this half-life, in seconds. */
const SPIN_HALF_LIFE = 0.16;
/** The speed that coasts from straight on to the terrain's resting turn. */
const SPIN_IN = (terrain.YAW_TERRAIN * Math.LN2) / SPIN_HALF_LIFE;
const PITCH_STIFFNESS = 140;
const PITCH_DAMPING = 2 * Math.sqrt(PITCH_STIFFNESS);
const EDGE_STIFFNESS = 180;
const EDGE_DAMPING = 2 * Math.sqrt(EDGE_STIFFNESS);
const REST = 0.0005;

export interface Frame {
  yaw: number;
  pitch: number;
  /** The day the columns rise from, in cells. */
  origin: { col: number; row: number };
}

export class TerrainMotion {
  frame: Frame = { yaw: 0, pitch: 0, origin: { col: 0, row: 3 } };
  /** No travel: everything lands where it is going. */
  private still = false;
  private onFrame: ((frame: Frame) => void) | null = null;
  private yawSpeed = 0;
  private pitchSpeed = 0;
  private pitchTarget = 0;
  private grabbed: number | null = null;
  private raf = 0;
  private last = 0;

  attach(onFrame: (frame: Frame) => void): () => void {
    this.onFrame = onFrame;
    return () => {
      this.onFrame = null;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.last = 0;
    };
  }

  view(flat: boolean, weeks: number, still: boolean) {
    this.still = still;
    this.frame = { ...this.frame, origin: { col: flat ? weeks : 0, row: 3 } };
    this.pitchTarget = flat ? 0 : terrain.PITCH_TERRAIN;
    // Swing round from straight on as it tilts up.
    this.yawSpeed = !flat && Math.abs(this.frame.yaw) < 2 * terrain.DEG ? SPIN_IN : 0;
    if (this.still) {
      this.yawSpeed = 0;
      this.show(flat ? 0 : terrain.YAW_TERRAIN, this.pitchTarget);
      return;
    }
    this.wake();
  }

  grab() {
    // Flat is always square on: there is nothing to turn.
    if (this.pitchTarget === 0) return;
    this.grabbed = this.frame.yaw;
    this.yawSpeed = 0;
  }

  drag(dx: number) {
    if (this.grabbed === null) return;
    const yaw = terrain.rubber(this.grabbed + dx * terrain.DRAG_YAW, -terrain.YAW_LIMIT, terrain.YAW_LIMIT);
    this.show(yaw, this.frame.pitch);
  }

  release(velocity: number) {
    if (this.grabbed === null) return;
    this.grabbed = null;
    if (this.still) {
      this.show(terrain.clamp(this.frame.yaw, -terrain.YAW_LIMIT, terrain.YAW_LIMIT), this.frame.pitch);
      return;
    }
    this.yawSpeed = velocity * terrain.DRAG_YAW;
    this.wake();
  }

  private show(yaw: number, pitch: number) {
    this.frame = { ...this.frame, yaw, pitch };
    this.onFrame?.(this.frame);
  }

  private wake() {
    if (!this.raf && this.onFrame) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    const dt = this.last ? Math.min((now - this.last) / 1000, 1 / 30) : 1 / 60;
    this.last = now;
    let { yaw, pitch } = this.frame;

    let rest = yaw;
    if (this.grabbed === null) {
      this.yawSpeed *= 0.5 ** (dt / SPIN_HALF_LIFE);
      if (this.pitchTarget === 0) rest = 0;
      else rest = terrain.clamp(yaw, -terrain.YAW_LIMIT, terrain.YAW_LIMIT);
      if (rest !== yaw) this.yawSpeed += ((rest - yaw) * EDGE_STIFFNESS - this.yawSpeed * EDGE_DAMPING) * dt;
      yaw += this.yawSpeed * dt;
    }
    this.pitchSpeed += ((this.pitchTarget - pitch) * PITCH_STIFFNESS - this.pitchSpeed * PITCH_DAMPING) * dt;
    pitch += this.pitchSpeed * dt;

    const energy = Math.max(
      Math.abs(this.yawSpeed),
      Math.abs(rest - yaw),
      Math.abs(this.pitchSpeed),
      Math.abs(this.pitchTarget - pitch),
    );
    const moving = energy > REST;
    this.show(yaw, moving ? pitch : this.pitchTarget);
    if (moving) this.wake();
    else this.last = 0;
  };
}

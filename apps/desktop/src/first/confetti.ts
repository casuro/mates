// Those of the picture on the welcome (public/first/welcome.webp).
const COLOURS = ["#3f7fd6", "#f58a4b", "#fbeed8", "#ffc933", "#7fb2ee"], BITS = 190;

/** Shoots confetti from a point of the canvas, in CSS pixels, towards an angle. Returns what stops it. Nothing with less motion. */
export function burst(canvas: HTMLCanvasElement, x: number, y: number, towards: number): () => void {
  const c = canvas.getContext("2d");
  if (!c || matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const by = window.devicePixelRatio, { clientWidth: width, clientHeight: height } = canvas;
  canvas.width = width * by; canvas.height = height * by; c.scale(by, by);
  let frame = 0, before = 0, bits = Array.from({ length: BITS }, (_, i) => {
    // Most of it straight ahead, less to the sides.
    const way = towards + (Math.random() + Math.random() - 1) * 0.95, speed = 6 + Math.random() * 28;
    return { x, y, vx: Math.cos(way) * speed, vy: Math.sin(way) * speed, turn: Math.random() * 6, size: 6 + Math.random() * 6, colour: COLOURS[i % COLOURS.length], left: 110 + Math.random() * 70 };
  });
  const draw = (now: number) => {
    // The same speed on a screen of 60 and of 120 Hz.
    const t = Math.min(3, (now - (before || now - 16.7)) / 16.7);
    before = now;
    c.clearRect(0, 0, width, height);
    bits = bits.filter((b) => (b.left -= t) > 0);
    for (const b of bits) {
      b.x += b.vx * t; b.y += b.vy * t; b.vx *= 0.97 ** t; b.vy = b.vy * 0.97 ** t + 0.2 * t; b.turn += 0.12 * t;
      const flat = Math.abs(Math.cos(b.turn * 1.7));
      c.save(); c.translate(b.x, b.y); c.rotate(b.turn); c.globalAlpha = Math.min(1, b.left / 30); c.fillStyle = b.colour;
      c.fillRect(-b.size / 2, (-b.size / 4) * flat, b.size, (b.size / 2) * flat + 0.6); c.restore();
    }
    if (bits.length) frame = requestAnimationFrame(draw); else c.clearRect(0, 0, width, height);
  };
  frame = requestAnimationFrame(draw);
  return () => { cancelAnimationFrame(frame); c.clearRect(0, 0, width, height); };
}

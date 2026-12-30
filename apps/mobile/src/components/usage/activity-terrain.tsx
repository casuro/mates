import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useReducedMotion } from "react-native-reanimated";
import Svg, { Path, Text as SvgText } from "react-native-svg";
import { TerrainMotion, type Frame } from "@/components/usage/terrain-motion";
import { font, radius, space, useTheme, type Theme } from "@/lib/theme";
import { formatCredits, terrain } from "@/lib/usage";

// The person's days as a terrain, a column to each day as tall as what it
// used: the web's (apps/web/src/components/kokonutui/activity-terrain.tsx),
// from the same geometry, drawn as an SVG. A sideways drag turns it, a tap
// reads a day, and up and down stay the page's.

const HEIGHT = 264;
const PADDING = 26;
const WEEKDAYS = ["Mon", "", "Wed", "", "Fri", "", ""];

const day = (date: Date) =>
  date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const month = (date: Date) => date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const credits = (value: number) => `${formatCredits(value)} ${value === 1 ? "credit" : "credits"}`;

/** The ground, then the green in quarters over it. */
function levelsOf(theme: Theme): terrain.Rgb[] {
  const ground = terrain.hexToRgb(theme.muted);
  const green = terrain.hexToRgb(theme.positive);
  // Tints fade to white on a light page, as the web's do, and to the ground on a dark one.
  const under = theme.background === "#ffffff" ? terrain.hexToRgb(theme.background) : ground;
  const mix = (share: number) => under.map((v, i) => Math.round(v + (green[i] - v) * share)) as terrain.Rgb;
  return [ground, mix(0.25), mix(0.5), mix(0.75), green];
}

/** The whole board, at its turn and tilt, fitted to the space there is. */
function poseOf({ yaw, pitch }: Frame, weeks: number, width: number): terrain.Pose {
  const lift = terrain.clamp(pitch / terrain.PITCH_TERRAIN, 0, 1);
  const probe = { yaw, pitch, scale: 1, cx: 0, cy: 0 };
  const xs: number[] = [];
  const ys: number[] = [];
  for (const x of [-weeks / 2, weeks / 2]) {
    for (const z of [-terrain.DAYS / 2, terrain.DAYS / 2]) {
      for (const y of [0, terrain.MAX_HEIGHT * lift]) {
        const [px, py] = terrain.project(probe, x, y, z);
        xs.push(px);
        ys.push(py);
      }
    }
  }
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min((width - PADDING * 2) / (maxX - minX), (HEIGHT - PADDING * 2) / (maxY - minY));
  return {
    yaw,
    pitch,
    scale,
    // Lying flat it moves over, to leave the weekdays room on the left.
    cx: width / 2 - ((minX + maxX) / 2) * scale + 10 * (1 - lift),
    cy: HEIGHT / 2 - ((minY + maxY) / 2) * scale + 6,
  };
}

/** How tall a day stands right now: the rise travels as a wave out from its origin. */
function heightOf(cell: terrain.Cell, { pitch, origin }: Frame, weeks: number): number {
  const lift = terrain.clamp(pitch / terrain.PITCH_TERRAIN, 0, 1.2);
  const away = Math.hypot(cell.col - origin.col, cell.row - origin.row) / (Math.hypot(weeks, terrain.DAYS) || 1);
  return cell.height * terrain.easeOutBack(terrain.clamp(lift * (1 + terrain.WAVE) - away * terrain.WAVE, 0, 1));
}

const facesOf = (cell: terrain.Cell, pose: terrain.Pose, weeks: number, height: number) =>
  terrain.visibleFaces(pose, cell.col - weeks / 2, cell.row - terrain.DAYS / 2, height);

const outline = (points: number[][]) => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;

/** Back to front: the further a day's base, the earlier it is drawn. */
function backToFront(cells: terrain.Cell[], yaw: number): terrain.Cell[] {
  const depth = (cell: terrain.Cell) => cell.col * Math.sin(yaw) + cell.row * Math.cos(yaw);
  return [...cells].sort((a, b) => depth(a) - depth(b));
}

export function ActivityTerrain({ data, endDate }: { data: number[]; endDate: string }) {
  const theme = useTheme();
  const still = useReducedMotion();
  const cells = terrain.buildCells(data, endDate);
  const weeks = (cells[cells.length - 1]?.col ?? 0) + 1;
  const total = data.reduce((sum, value) => sum + value, 0);

  const [motion] = useState(() => new TerrainMotion());
  const [frame, setFrame] = useState<Frame>(motion.frame);
  const [flat, setFlat] = useState(false);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const active = picked === null ? undefined : cells[picked];

  useEffect(() => motion.attach(setFrame), [motion]);
  // It rises once there is room to draw it in.
  const ready = width > 0;
  useEffect(() => {
    if (!ready) return;
    motion.view(flat, weeks, still);
  }, [motion, ready, still, flat, weeks]);

  const read = (x: number, y: number) => {
    const pose = poseOf(motion.frame, weeks, width);
    // The nearest first, since it is what covers the rest.
    const hit = backToFront(cells, pose.yaw)
      .reverse()
      .find((cell) =>
        facesOf(cell, pose, weeks, heightOf(cell, motion.frame, weeks)).some((face) => terrain.inside(face.points, x, y)),
      );
    setPicked((was) => (hit && hit.index !== was ? hit.index : null));
  };
  const gesture = Gesture.Race(
    Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12])
      .onStart(() => motion.grab())
      .onUpdate((event) => motion.drag(event.translationX))
      .onFinalize((event) => motion.release(event.velocityX)),
    Gesture.Tap()
      .runOnJS(true)
      .onEnd((event) => read(event.x, event.y)),
  );

  const levels = levelsOf(theme);
  const readout = active ? `${credits(active.count)} on ${day(active.date)}` : `${credits(total)} in the last ${weeks} weeks`;
  return (
    <View>
      <View style={styles.head}>
        <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: theme.inkSoft }]}>
          Activity
        </Text>
        <View style={[styles.views, { backgroundColor: theme.muted }]}>
          {([true, false] as const).map((value) => (
            <Pressable
              key={String(value)}
              accessibilityRole="button"
              accessibilityState={{ selected: flat === value }}
              hitSlop={6}
              onPress={() => setFlat(value)}
              style={[styles.view, flat === value && { backgroundColor: theme.ink }]}>
              <Text maxFontSizeMultiplier={1.4} style={[styles.viewLabel, { color: flat === value ? theme.onInk : theme.ink }]}>
                {value ? "Flat" : "Terrain"}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.4} accessibilityLiveRegion="polite" style={[styles.readout, { color: theme.ink }]}>
        {readout}
      </Text>

      {/* The app has no gesture root of its own, and only this needs one. */}
      <GestureHandlerRootView style={styles.board}>
        <GestureDetector gesture={gesture}>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`Activity: ${credits(total)} over ${weeks} weeks`}
            collapsable={false}
            onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
            style={styles.board}>
            {ready ? <Board cells={cells} weeks={weeks} width={width} frame={frame} picked={picked} levels={levels} /> : null}
          </View>
        </GestureDetector>
      </GestureHandlerRootView>

      <View style={styles.legend}>
        <Text maxFontSizeMultiplier={1.4} style={[styles.legendLabel, { color: theme.inkSoft }]}>
          Less
        </Text>
        {levels.map((color, i) => (
          <View key={i} style={[styles.swatch, { backgroundColor: terrain.shade(color, 0) }]} />
        ))}
        <Text maxFontSizeMultiplier={1.4} style={[styles.legendLabel, { color: theme.inkSoft }]}>
          More
        </Text>
      </View>
    </View>
  );
}

function Board({
  cells,
  weeks,
  width,
  frame,
  picked,
  levels,
}: {
  cells: terrain.Cell[];
  weeks: number;
  width: number;
  frame: Frame;
  picked: number | null;
  levels: terrain.Rgb[];
}) {
  const theme = useTheme();
  const pose = poseOf(frame, weeks, width);
  const accent = terrain.hexToRgb(theme.ink);
  // Days with nothing lie on the ground and hide nothing, so all of them
  // are one shape under the columns: most days, and no work per frame.
  const ground = (cell: terrain.Cell) => outline(facesOf(cell, pose, weeks, 0)[0].points);
  const empty = cells.filter((cell) => cell.count === 0);
  const columns = backToFront(
    cells.filter((cell) => cell.count > 0),
    pose.yaw,
  );
  const pickedEmpty = empty.find((cell) => cell.index === picked);
  // The words lie on the ground and fade as the columns rise over them.
  const words = terrain.clamp(1 - (frame.pitch / terrain.PITCH_TERRAIN) * 1.6, 0, 1);

  return (
    <Svg width={width} height={HEIGHT}>
      {words > 0 ? <Words cells={cells} weeks={weeks} pose={pose} opacity={words} /> : null}
      <Path d={empty.map(ground).join("")} fill={terrain.shade(levels[0], 0)} />
      {pickedEmpty ? <Path d={ground(pickedEmpty)} fill={theme.ink} /> : null}
      {columns.map((cell) =>
        facesOf(cell, pose, weeks, heightOf(cell, frame, weeks)).map((face, i) => {
          const fill = terrain.shade(cell.index === picked ? accent : levels[cell.level], face.tone);
          // A hairline in the same colour closes the seams between faces.
          return <Path key={`${cell.index}-${i}`} d={outline(face.points)} fill={fill} stroke={fill} strokeWidth={0.6} strokeLinejoin="round" />;
        }),
      )}
    </Svg>
  );
}

function Words({ cells, weeks, pose, opacity }: { cells: terrain.Cell[]; weeks: number; pose: terrain.Pose; opacity: number }) {
  const theme = useTheme();
  const months = cells.filter((cell) => {
    if ((cell.row !== 0 && cell.index !== 0) || cell.col >= weeks - 1) return false;
    const before = cells.find((other) => other.col === cell.col - 1);
    return !before || before.date.getUTCMonth() !== cell.date.getUTCMonth();
  });
  const text = { fill: theme.ink, opacity: opacity * 0.5, fontFamily: font.regular, fontSize: 11 };
  return (
    <>
      {months.map((cell) => {
        const [x, y] = terrain.project(pose, cell.col - weeks / 2, 0, -0.75 - terrain.DAYS / 2);
        return (
          <SvgText key={cell.index} x={x} y={y + 4} {...text}>
            {month(cell.date)}
          </SvgText>
        );
      })}
      {WEEKDAYS.map((label, row) => {
        if (!label) return null;
        const [x, y] = terrain.project(pose, -0.3 - weeks / 2, 0, row + 0.4 - terrain.DAYS / 2);
        return (
          <SvgText key={label} x={x} y={y + 4} textAnchor="end" {...text}>
            {label}
          </SvgText>
        );
      })}
    </>
  );
}

/** The terrain's room while the days are on their way. */
export function ActivityTerrainGhost() {
  const theme = useTheme();
  return <View accessible accessibilityLabel="Loading" style={[styles.ghost, { backgroundColor: theme.muted }]} />;
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md },
  title: { flex: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  readout: { fontFamily: font.medium, fontSize: 15, lineHeight: 21, marginTop: space.xs, fontVariant: ["tabular-nums"] },
  views: { flexDirection: "row", padding: 2, borderRadius: radius.pill },
  view: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill },
  viewLabel: { fontFamily: font.medium, fontSize: 13, lineHeight: 17 },
  board: { height: HEIGHT },
  legend: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space.xs },
  legendLabel: { fontFamily: font.regular, fontSize: 12, marginHorizontal: 3 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  ghost: { height: 58 + HEIGHT + 16, borderRadius: 12 },
});

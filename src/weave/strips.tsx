import { createContext, memo, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { ScrollView, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { Text, useTheme } from '@/ui';

import { useAvailableWidth } from './GridView';
import { mergeRuns, shadeOf, warpNumberLabels, type ColorRun } from './helpers';

/** Height of a full-size strip (3.25rem in the reference). */
const STRIP_HEIGHT = 52;
/** Share of a cell taken by the warp thread. */
const THREAD = 0.58;
const SHADE = 'rgba(0,0,0,0.15)';
/** Room for a three-digit number centred under the first or last warp. */
const EDGE_PAD = 6;
/** Inside padding of the `surfaceAlt` well around a strip: roomy above and below, slim at the sides so warps keep their width. */
const WELL_PAD = { paddingVertical: 12, paddingHorizontal: 8 } as const;

const StripContext = createContext<number | null>(null);

function useStripCell(count: number, cellMin: number, cell?: number): { cell: number; onLayout?: (e: LayoutChangeEvent) => void } {
  const shared = useContext(StripContext);
  const [width, onLayout] = useAvailableWidth();
  if (shared != null) return { cell: shared };
  if (cell != null) return { cell };
  return { cell: Math.max(cellMin, width / Math.max(1, count)), onLayout };
}

export type StripScrollerProps = {
  /** Number of warps. */
  count: number;
  /** Narrowest a warp may get before the strip scrolls sideways instead. Default 10. */
  cellMin?: number;
  /** A strip and its `WarpNumbers`; they share one cell width and scroll together. */
  children?: ReactNode;
  /** Draw the `surfaceAlt` well (radius 14) around the strip. Default true. */
  well?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * Sizes the strips inside it to the available width and scrolls them sideways when 10 px warps
 * do not fit. Sits in a `surfaceAlt` well (radius 14) unless `well` is false.
 */
export function StripScroller({ count, cellMin = 10, children, well = true, style, testID }: StripScrollerProps) {
  const theme = useTheme();
  const [width, onLayout] = useAvailableWidth();
  const scrolls = count * cellMin > width;
  const cell = scrolls ? cellMin : width / Math.max(1, count);
  // Constant padding: the measured width must not depend on whether the strip scrolls.
  const wellStyle: StyleProp<ViewStyle> = well ? [theme.cards.well, WELL_PAD] : null;
  return (
    <View style={[{ alignSelf: 'stretch' }, wellStyle, style]}>
      <View onLayout={onLayout} style={{ alignSelf: 'stretch' }}>
        <StripContext.Provider value={cell}>
          {scrolls ? (
            <ScrollView horizontal testID={testID} contentContainerStyle={{ paddingHorizontal: EDGE_PAD, paddingBottom: 8 }}>
              <View style={{ width: count * cell }}>{children}</View>
            </ScrollView>
          ) : (
            <View testID={testID}>{children}</View>
          )}
        </StripContext.Provider>
      </View>
    </View>
  );
}

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h / 2);
  return `M${x + rr} ${y}h${w - 2 * rr}a${rr} ${rr} 0 0 1 ${rr} ${rr}v${h - 2 * rr}a${rr} ${rr} 0 0 1 ${-rr} ${rr}h${-(w - 2 * rr)}a${rr} ${rr} 0 0 1 ${-rr} ${-rr}v${-(h - 2 * rr)}a${rr} ${rr} 0 0 1 ${rr} ${-rr}z`;
}

type Layer = { fills: { color: string; d: string }[]; shade: string };

/** The threads of one layer (behind or in front of the weft), as one path per colour. */
function threadLayer(front: boolean, over: readonly boolean[], colorOf: (i: number) => string, cell: number, height: number): Layer {
  const byColor = new Map<string, string>();
  let shade = '';
  const w = cell * THREAD;
  const sw = Math.min(2, w / 3);
  const r = Math.min(3, height / 8);
  over.forEach((o, i) => {
    // The weft passes OVER this warp, so the warp is behind; under, the warp is in front.
    if (o === front) return;
    const x = i * cell + (cell - w) / 2;
    const color = colorOf(i);
    byColor.set(color, (byColor.get(color) ?? '') + roundRect(x, 0, w, height, r));
    shade += `M${x + w - sw} ${r / 2}h${sw}v${height - r}h${-sw}z`;
  });
  return { fills: [...byColor].map(([color, d]) => ({ color, d })), shade };
}

type StripSvgProps = {
  cell: number;
  height: number;
  over: readonly boolean[];
  warpColorAt: (i: number) => string;
  shadeColor: string;
  /** Weft colour runs, left to right. */
  weft: ColorRun[];
  /** One rounded yarn with an outline (pattern) or square colour segments with edge lines (picture). */
  framed: boolean;
  testID?: string;
};

const StripSvg = memo(function StripSvg({ cell, height, over, warpColorAt, shadeColor, weft, framed, testID }: StripSvgProps) {
  const count = over.length;
  const width = count * cell;
  const weftH = Math.max(5, Math.round(height * 0.25));
  const weftY = (height - weftH) / 2;
  const back = threadLayer(false, over, warpColorAt, cell, height);
  const front = threadLayer(true, over, warpColorAt, cell, height);
  const layer = (l: Layer, name: string) => (
    <>
      {l.fills.map((f) => (
        <Path key={`${name}-${f.color}`} d={f.d} fill={f.color} />
      ))}
      {l.shade ? <Path d={l.shade} fill={shadeColor} /> : null}
    </>
  );
  return (
    <Svg
      testID={testID}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {layer(back, 'back')}
      {framed ? (
        <Rect x={0.5} y={weftY + 0.5} width={Math.max(0, width - 1)} height={weftH - 1} rx={4} fill={weft[0]?.color ?? 'none'} stroke={SHADE} strokeWidth={1} />
      ) : (
        <>
          {weft.map((r) => (
            <Rect key={r.x} x={r.x * cell} y={weftY} width={r.n * cell} height={weftH} fill={r.color} />
          ))}
          <Path d={`M0 ${weftY + 0.5}H${width}M0 ${weftY + weftH - 0.5}H${width}`} stroke="rgba(0,0,0,0.12)" strokeWidth={1} fill="none" />
        </>
      )}
      {layer(front, 'front')}
    </Svg>
  );
});

export type WarpStripProps = {
  /** Per warp, left to right: true = the weft goes over (weft drawn in front). */
  states: readonly boolean[];
  /** Yarn colour of each warp (see `warpColorsFor`). */
  warpColors: readonly string[];
  weftColor: string;
  /** Narrowest warp when the strip sizes itself. Default 10. Ignored inside a `StripScroller`. */
  cellMin?: number;
  /** Fixed warp width in px, for mini strips. Ignored inside a `StripScroller`. */
  cell?: number;
  /** Default 52. */
  height?: number;
  testID?: string;
};

/** The picture of one pattern row: warp threads with the weft passing over or under each. */
export function WarpStrip({ states, warpColors, weftColor, cellMin = 10, cell: fixed, height = STRIP_HEIGHT, testID }: WarpStripProps) {
  const { cell, onLayout } = useStripCell(states.length, cellMin, fixed);
  const weft = useMemo<ColorRun[]>(() => [{ x: 0, n: states.length, color: weftColor }], [states.length, weftColor]);
  const warpColorAt = useCallback((i: number) => warpColors[i % warpColors.length], [warpColors]);
  const svg = <StripSvg testID={testID} cell={cell} height={height} over={states} warpColorAt={warpColorAt} shadeColor={SHADE} weft={weft} framed />;
  return onLayout ? (
    <View onLayout={onLayout} style={{ alignSelf: 'stretch', overflow: 'hidden' }}>
      {svg}
    </View>
  ) : (
    svg
  );
}

export type TwiningStripProps = {
  /** Number of warps. */
  count: number;
  /** Yarn colour of each warp (see `warpColorsFor`); default the neutral warp colour. */
  warpColors?: readonly string[];
  /** The twining yarn (Color A). The second strand is drawn a shade lighter or darker. */
  color: string;
  /** Twining row 1 or 2: row 2 twists the other way. */
  row: 1 | 2;
  cellMin?: number;
  cell?: number;
  height?: number;
  testID?: string;
};

/**
 * A row of twining: two strands that cross between every warp, so each warp has one strand in
 * front and one behind, alternating. Row 2 crosses the other way. Decorative (hidden from screen
 * readers); the card around it carries the words.
 */
export function TwiningStrip({ count, warpColors, color, row, cellMin = 10, cell: fixed, height = STRIP_HEIGHT, testID }: TwiningStripProps) {
  const theme = useTheme();
  const { cell, onLayout } = useStripCell(count, cellMin, fixed);
  const second = useMemo(() => shadeOf(color), [color]);
  const width = count * cell;
  const neutral = theme.colors.warp;
  const all = useMemo(() => new Array<boolean>(count).fill(false), [count]);
  const warps = threadLayer(true, all, (i) => (warpColors && warpColors.length ? warpColors[i % warpColors.length] : neutral), cell, height);
  const mid = height / 2;
  const d = Math.max(3, height * 0.14);
  const sw = Math.max(3, Math.min(7, cell * 0.42, height * 0.13));
  // Row 1 and row 2 put the front loop on opposite sides of the middle: the twist turns the other way.
  const sign = row === 1 ? 1 : -1;
  const back: string[] = ['', ''];
  const front: string[] = ['', ''];
  for (let i = 0; i < count; i++) {
    const x = i * cell + cell / 2;
    const h = cell / 2;
    for (const s of [0, 1]) {
      const inFront = (i + s) % 2 === 0;
      const y = mid + (inFront ? sign * d : -sign * d);
      const piece = `M${x - h} ${mid}C${x - h / 2} ${mid} ${x - h / 2} ${y} ${x} ${y}C${x + h / 2} ${y} ${x + h / 2} ${mid} ${x + h} ${mid}`;
      if (inFront) front[s] += piece;
      else back[s] += piece;
    }
  }
  const strand = (d0: string, c: string, key: string) =>
    d0 ? <Path key={key} d={d0} stroke={c} strokeWidth={sw} strokeLinecap="round" fill="none" /> : null;
  const svg = (
    <Svg
      testID={testID}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {strand(back[0], color, 'b0')}
      {strand(back[1], second, 'b1')}
      {warps.fills.map((f) => (
        <Path key={`w-${f.color}`} d={f.d} fill={f.color} />
      ))}
      {warps.shade ? <Path d={warps.shade} fill={theme.colors.warpShade} /> : null}
      {strand(front[0], color, 'f0')}
      {strand(front[1], second, 'f1')}
    </Svg>
  );
  return onLayout ? (
    <View onLayout={onLayout} style={{ alignSelf: 'stretch', overflow: 'hidden' }}>
      {svg}
    </View>
  ) : (
    svg
  );
}

export type PictureStripProps = {
  /** Palette index per warp, left to right. */
  cells: readonly number[];
  /** Per warp: true = the weft goes over. */
  over: readonly boolean[];
  /** Hex colour per palette index. */
  palette: readonly string[];
  cellMin?: number;
  cell?: number;
  height?: number;
  testID?: string;
};

/** The picture of one picture row: neutral warps, with the weft's colour sections over and under them. */
export function PictureStrip({ cells, over, palette, cellMin = 10, cell: fixed, height = STRIP_HEIGHT, testID }: PictureStripProps) {
  const theme = useTheme();
  const { cell, onLayout } = useStripCell(cells.length, cellMin, fixed);
  const weft = useMemo(() => mergeRuns(cells.length, (x) => palette[cells[x]] ?? 'transparent'), [cells, palette]);
  const warp = theme.colors.warp;
  const warpColorAt = useCallback(() => warp, [warp]);
  const svg = <StripSvg testID={testID} cell={cell} height={height} over={over} warpColorAt={warpColorAt} shadeColor={theme.colors.warpShade} weft={weft} framed={false} />;
  return onLayout ? (
    <View onLayout={onLayout} style={{ alignSelf: 'stretch', overflow: 'hidden' }}>
      {svg}
    </View>
  ) : (
    svg
  );
}

export type WarpNumbersProps = {
  /** Number of warps. */
  count: number;
  cellMin?: number;
  cell?: number;
  testID?: string;
};

const NUM_BOX = 30;

/** Warp numbers under a strip: all of them up to 32 warps, otherwise 1, every 5th and the last. */
export function WarpNumbers({ count, cellMin = 10, cell: fixed, testID }: WarpNumbersProps) {
  const { cell, onLayout } = useStripCell(count, cellMin, fixed);
  const labels = useMemo(() => warpNumberLabels(count), [count]);
  // Every warp is numbered up to 32, so two-digit numbers sit side by side: keep them apart on narrow cells.
  const tight = count <= 32 && count >= 10 && cell < 16;
  const fontSize = tight ? (cell < 13 ? 9 : 10) : 11;
  return (
    <View
      testID={testID}
      onLayout={onLayout}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height: 16, marginTop: 4, width: onLayout ? undefined : count * cell, alignSelf: onLayout ? 'stretch' : undefined }}>
      {labels.map((n) => (
        <Text
          key={n}
          variant="caption"
          // Proportional digits are narrower ("11" especially) where two-digit numbers sit side by side.
          tabular={!tight}
          align="center"
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={{ position: 'absolute', top: 0, left: (n - 0.5) * cell - NUM_BOX / 2, width: NUM_BOX, fontSize, lineHeight: 16, letterSpacing: tight ? -0.3 : 0 }}>
          {n}
        </Text>
      ))}
    </View>
  );
}

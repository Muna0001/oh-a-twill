import { useMemo } from 'react';
import { View } from 'react-native';

import { Chip, Panel, Text, Tip, useTheme } from '@/ui';

import { DirectionPill } from './chips';
import { weaveCopy } from './copy';
import { twiningEdges } from './helpers';
import { StripScroller, TwiningStrip, WarpNumbers } from './strips';

export type TwiningCardProps = {
  /** Start twining (before row 1) or finish twining (after the last row). */
  phase: 'start' | 'end';
  /** Twining row 1 or 2. */
  row: 1 | 2;
  warps: number;
  /** Direction of twining row 1: true starts at warp 1 (the left edge). Row 2 comes back. */
  startLtr: boolean;
  /** The twining yarn (Color A). */
  color: string;
  /** Warp yarn colours for the strip; default the neutral warp colour. */
  warpColors?: readonly string[];
  testID?: string;
};

/** The row card for a twining row: header, strip, the steps in order, and a tip. */
export function TwiningCard({ phase, row, warps, startLtr, color, warpColors, testID }: TwiningCardProps) {
  const theme = useTheme();
  const c = weaveCopy.twining;
  const { ltr, from, to } = twiningEdges(row, startLtr, warps);
  // Row 1 starts at its start edge; row 2 ends back at that same edge.
  const edge = twiningEdges(1, startLtr, warps).from;
  const other = twiningEdges(1, startLtr, warps).to;
  const steps = useMemo(() => (row === 1 ? c.row1(edge, other) : c.row2(edge)), [row, edge, other, c]);
  const title = c.title(row);
  return (
    <Panel variant="hero" testID={testID} style={{ gap: theme.spacing.lg }}>
      <View accessibilityLiveRegion="polite" style={{ gap: theme.spacing.md }}>
        <Text variant="display" accessibilityRole="header" testID={testID ? `${testID}-title` : undefined}>
          {title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.spacing.sm }}>
          <Chip tone="marigold" label={phase === 'start' ? c.start : c.finish} testID={testID ? `${testID}-phase` : undefined} />
          <DirectionPill ltr={ltr} />
        </View>
      </View>

      <View accessible accessibilityRole="text" accessibilityLabel={c.stripSentence(row, ltr, from, to)} style={{ gap: theme.spacing.sm }}>
        <StripScroller count={warps} testID={testID ? `${testID}-strip` : undefined}>
          <TwiningStrip count={warps} color={color} warpColors={warpColors} row={row} />
          <WarpNumbers count={warps} />
        </StripScroller>
      </View>
      <Text variant="hint">{c.yarn}</Text>

      <View accessibilityRole="list" accessibilityLabel={c.stepsLabel} style={{ gap: theme.spacing.md }} testID={testID ? `${testID}-steps` : undefined}>
        {steps.map((step, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: theme.spacing.md }}>
            <View
              style={{ width: 28, height: 28, borderRadius: theme.radii.pill, backgroundColor: theme.colors.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants">
              <Text weight="semibold" tabular style={{ fontSize: 14, lineHeight: 20 }}>
                {i + 1}
              </Text>
            </View>
            <Text style={{ flex: 1 }}>{step}</Text>
          </View>
        ))}
      </View>

      {row === 2 ? (
        <Tip testID={testID ? `${testID}-tip` : undefined}>
          {phase === 'start' ? c.tipStart : c.tipFinish}
        </Tip>
      ) : null}
    </Panel>
  );
}

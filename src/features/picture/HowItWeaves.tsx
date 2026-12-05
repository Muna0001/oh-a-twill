import { View } from 'react-native';

import type { AnalysisReason, PictureAnalysis } from '@/engine';
import { Button, Chip, Panel, Text, useTheme } from '@/ui';

import { pictureCopy as copy } from './copy';

export type HowItWeavesProps = {
  analysis: PictureAnalysis;
  warps: number;
  /** Colors asked for (k); "Fewer colors" is offered only above 2. */
  k: number;
  onUseWarps: (warps: number) => void;
  onCrop: () => void;
  onFewerColors: () => void;
  /** Shown on a poor picture while its row guide is hidden. */
  onWeaveAnyway?: () => void;
};

/** The words for a problem reason, or null for the information-only ones. */
function problemText(r: AnalysisReason): string | null {
  switch (r.code) {
    case 'too-detailed':
      return copy.reasonTooDetailed(r.recommendedWarps);
    case 'too-detailed-for-loom':
      return copy.reasonTooDetailedForLoom;
    case 'low-contrast':
      return copy.reasonLowContrast;
    case 'textured-photo':
      return copy.reasonTextured;
    default:
      return null;
  }
}

function hintText(r: AnalysisReason): string | null {
  if (r.code === 'uneven-light-corrected') return copy.hintLight;
  if (r.code === 'colors-merged') return copy.hintMerged;
  return null;
}

/** The "How this will weave" card (docs/briefs/picture-v2.md, part E). */
export function HowItWeaves({ analysis, warps, k, onUseWarps, onCrop, onFewerColors, onWeaveAnyway }: HowItWeavesProps) {
  const theme = useTheme();
  const { level, reasons, recommendedWarps } = analysis;
  const problems = reasons.map(problemText).filter((t): t is string => !!t);
  const hints = reasons.map(hintText).filter((t): t is string => !!t);
  const codes = reasons.map((r) => r.code);
  const showUseWarps = level !== 'good' && recommendedWarps !== null && recommendedWarps !== warps;
  const showFewer = level !== 'good' && k > 2 && (codes.includes('low-contrast') || codes.includes('textured-photo'));
  const poor = level === 'poor';

  const hintBlock = hints.length ? (
    <View style={{ marginTop: theme.spacing.sm, gap: theme.spacing.xs }}>
      {hints.map((h) => (
        <Text key={h} variant="hint" testID="picture-how-hint">
          {h}
        </Text>
      ))}
    </View>
  ) : null;

  const actions =
    level === 'good' ? null : (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm, marginTop: theme.spacing.lg }}>
        {showUseWarps ? (
          <Button variant="primary" label={copy.useWarps(recommendedWarps)} onPress={() => onUseWarps(recommendedWarps)} testID="picture-use-warps" />
        ) : null}
        <Button label={copy.crop} onPress={onCrop} testID="picture-how-crop" />
        {showFewer ? <Button label={copy.fewerColorsAction} onPress={onFewerColors} testID="picture-fewer-colors" /> : null}
        {poor && onWeaveAnyway ? <Button label={copy.weaveAnyway} onPress={onWeaveAnyway} testID="picture-weave-anyway" /> : null}
      </View>
    );

  return (
    <Panel
      testID="picture-how"
      accessibilityLabel={copy.howTitle}
      style={poor ? { backgroundColor: theme.colors.warnBg } : undefined}>
      <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.spacing.sm }}>
        <Text variant="heading" accessibilityRole="header" color={poor ? 'pastelInk' : undefined} style={{ flexShrink: 1 }}>
          {poor ? copy.poorTitle : copy.howTitle}
        </Text>
        {level === 'good' ? (
          <Chip tone="mint" icon="check" label={copy.levelGood} testID="picture-how-level" />
        ) : level === 'rough' ? (
          <Chip tone="marigold" label={copy.levelRough} testID="picture-how-level" />
        ) : null}
      </View>
      {level === 'good' ? (
        <Text style={{ marginTop: theme.spacing.sm }}>{copy.goodLine(warps)}</Text>
      ) : (
        <View style={{ marginTop: theme.spacing.sm, gap: theme.spacing.sm }}>
          {problems.map((p) => (
            <Text key={p} color={poor ? 'pastelInk' : undefined} testID="picture-how-reason">
              {p}
            </Text>
          ))}
        </View>
      )}
      {hintBlock}
      {actions}
    </Panel>
  );
}

import { View } from 'react-native';

import { Button, Panel, Text, useTheme } from '@/ui';

import { pictureCopy as copy } from './copy';

export type ThreadsCardProps = {
  /** The warps and rows counted in the photo. */
  warps: number;
  rows: number;
  onUse: () => void;
  onKeep: () => void;
};

/**
 * The thread count read from a photo of a weaving (docs/briefs/picture-v3.md, part C).
 * Only offered: nothing changes until "Use these".
 */
export function ThreadsCard({ warps, rows, onUse, onKeep }: ThreadsCardProps) {
  const theme = useTheme();
  return (
    <Panel testID="picture-threads">
      <Text accessibilityLiveRegion="polite" testID="picture-threads-line">
        {copy.threadsLine(warps, rows)}
      </Text>
      <Text variant="hint" style={{ marginTop: theme.spacing.xs }}>
        {copy.threadsNote}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm, marginTop: theme.spacing.lg }}>
        <Button variant="primary" label={copy.useThreads} onPress={onUse} testID="picture-threads-use" />
        <Button label={copy.keepMine} onPress={onKeep} testID="picture-threads-keep" />
      </View>
    </Panel>
  );
}

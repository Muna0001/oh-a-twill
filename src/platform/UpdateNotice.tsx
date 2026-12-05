/**
 * Small, non-blocking banners over the top of the app (web only; renders nothing on phones):
 * "A new version is ready." with Reload while a new version waits, and "Updated" once after
 * a switch.
 */
import { Pressable, View } from 'react-native';

import { Button, Tip, useInsets, useTheme } from '@/ui';

import { platformCopy } from './copy';
import { useAppUpdate } from './pwa';

export function UpdateNotice() {
  const { updated, dismiss, ready, reload, dismissReady } = useAppUpdate();
  const theme = useTheme();
  const insets = useInsets();
  if (!updated && !ready) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        top: insets.top + theme.spacing.sm,
        left: theme.spacing.lg,
        right: theme.spacing.lg,
        alignItems: 'center',
      }}>
      <View pointerEvents="box-none" style={{ width: '100%', maxWidth: theme.maxContentWidth }}>
        {ready ? (
          <View testID="update-ready" style={{ gap: theme.spacing.sm }}>
            <Tip icon="arrow-path">{platformCopy.updateReady}</Tip>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: theme.spacing.sm }}>
              <Button label={platformCopy.dismissUpdated} onPress={dismissReady} testID="update-ready-dismiss" />
              <Button variant="primary" icon="arrow-path" label={platformCopy.reload} onPress={reload} testID="update-reload" />
            </View>
          </View>
        ) : (
          <Pressable
            testID="update-notice"
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel={`${platformCopy.updated} ${platformCopy.dismissUpdated}`}>
            <Tip icon="check-circle">{platformCopy.updated}</Tip>
          </Pressable>
        )}
      </View>
    </View>
  );
}

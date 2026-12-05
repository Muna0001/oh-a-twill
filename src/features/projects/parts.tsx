import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

import { Button, Text, useTheme } from '@/ui';

import { copy } from './copy';

/** A labelled group of controls: muted label, then the control, then an optional hint. */
export function Field({ label, hint, children, style }: { label: string; hint?: ReactNode; children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  return (
    <View style={[{ gap: theme.spacing.sm }, style]}>
      <Text variant="label">{label}</Text>
      {children}
      {typeof hint === 'string' ? <Text variant="hint">{hint}</Text> : hint}
    </View>
  );
}

/** The gear at the top right of Stitches and Projects: opens App settings (44 pt, keyboard reachable). */
export function AppSettingsButton() {
  return (
    <Button
      variant="link"
      icon="cog-6-tooth"
      accessibilityLabel={copy.settings.open}
      onPress={() => router.push('/settings')}
      style={{ marginRight: -8 }}
      testID="app-settings"
    />
  );
}

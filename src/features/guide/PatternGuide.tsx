import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { getStitch } from '@/catalog';
import { period, rowInfo, stats, type Stitch } from '@/engine';
import { confirmAsync, scrollIntoView, tapHaptic, useHapticTrigger, useKeepAwake, useRowKeys } from '@/platform';
import { useHydrated, useProject, useProjects, useSettings, type PatternProject } from '@/store';
import { BottomBar, Button, Chip, Collapsible, ColorField, EmptyState, Header, Icon, Panel, Screen, Text, useTheme } from '@/ui';
import {
  DirectionPill,
  Drawdown,
  EdgeTip,
  MathPanel,
  RepeatChips,
  StripScroller,
  TwiningCard,
  WarpNumbers,
  WarpStrip,
  WeftTag,
  repeatLabels,
  stepsSentence,
  warpColorsFor,
  weaveCopy,
} from '@/weave';

import { guideCopy as copy } from './copy';

/** Narrower than this, the header's settings button shows only its icon. */
const COMPACT_HEADER_BELOW = 360;

/** Above this row, "Back to row 1" asks first. */
const CONFIRM_RESTART_ABOVE = 10;

function backToProjects() {
  if (router.canGoBack()) router.back();
  else router.replace('/projects');
}

/** /project/<id> for a pattern project (PLAN.md 3.4): one row at a time, the drawdown, the math. */
export function PatternGuide({ projectId }: { projectId: string }) {
  const hydrated = useHydrated();
  const project = useProject(projectId);
  const open = useProjects((s) => s.open);
  const exists = hydrated && !!project;

  // Once per project, after the stores have loaded (an earlier call would be overwritten).
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!exists || opened.current === projectId) return;
    opened.current = projectId;
    open(projectId);
  }, [exists, projectId, open]);

  if (!hydrated) return <Screen edges={['top', 'bottom']} />;
  if (!project || project.kind !== 'pattern') {
    return <Missing title={copy.notFoundTitle} message={copy.notFoundMessage} />;
  }
  const stitch = getStitch(project.stitchId);
  if (!stitch) return <Missing title={copy.unknownStitchTitle} message={copy.unknownStitchMessage} />;
  return <Guide project={project} stitch={stitch} />;
}

function Missing({ title, message }: { title: string; message: string }) {
  return (
    <Screen header={<Header title="" onBack={backToProjects} />} edges={['top', 'bottom']} testID="guide-missing">
      <EmptyState
        icon="queue-list"
        title={title}
        message={message}
        action={<Button variant="primary" label={copy.toProjects} onPress={() => router.replace('/projects')} />}
      />
    </Screen>
  );
}

function Guide({ project, stitch }: { project: PatternProject; stitch: Stitch }) {
  const theme = useTheme();
  const { id, row, warps, setup, colors } = project;
  const haptics = useSettings((s) => s.haptics);
  const keepAwake = useSettings((s) => s.keepAwake);
  const nextRow = useProjects((s) => s.nextRow);
  const prevRow = useProjects((s) => s.prevRow);
  const setRow = useProjects((s) => s.setRow);
  const finish = useProjects((s) => s.finish);
  const resume = useProjects((s) => s.resume);
  const updatePattern = useProjects((s) => s.updatePattern);
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const rowDoneRef = useRef<ComponentRef<typeof Pressable>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const info = useMemo(() => rowInfo(stitch, setup, warps, row), [stitch, setup, warps, row]);
  const { phase, enabled: twiningOn, row: twiningRow } = project.twining;
  const twining = phase === 'start' || phase === 'end';
  const done = phase === 'done';
  // Back has somewhere to go everywhere except the very first row (the start twining's first, or row 1 without twining).
  const canPrev = phase === 'start' ? twiningRow === 2 : phase === 'weave' ? row > 1 || twiningOn : true;
  // Twining row 1 starts at the start edge (where pattern row 1 starts); the finish starts where the last woven row ended.
  const startLtr = useMemo(() => {
    if (phase === 'end' && row > 1) return !rowInfo(stitch, setup, warps, row - 1).ltr;
    return rowInfo(stitch, setup, warps, 1).ltr;
  }, [phase, stitch, setup, warps, row]);
  const barLabel = twining ? copy.twining(twiningRow) : copy.row(row);
  const mathStats = useMemo(() => stats(stitch, setup, warps), [stitch, setup, warps]);
  const labels = useMemo(() => repeatLabels(stitch, setup, row), [stitch, setup, row]);
  const warpColors = useMemo(() => warpColorsFor(stitch, warps, colors), [stitch, warps, colors]);
  const P = period(stitch);
  const weftColor = colors[info.weftKey];
  const weftName = weaveCopy.colorName(info.weftKey);
  const first = info.runs[0];

  const setWeftColor = useCallback(
    (hex: string) => {
      const next: [string, string] = info.weftKey === 0 ? [hex, colors[1]] : [colors[0], hex];
      updatePattern(id, { colors: next });
    },
    [info.weftKey, colors, updatePattern, id],
  );

  /** Arrow keys (desktop): no haptic. */
  const goNext = useCallback(() => {
    nextRow(id);
    scrollIntoView(cardRef.current, scrollRef.current);
  }, [nextRow, id]);

  /** The Row done tap: the haptic is played synchronously, inside the tap (the web needs that). */
  const pressNext = useCallback(() => {
    if (haptics) tapHaptic();
    goNext();
  }, [haptics, goNext]);

  const goPrev = useCallback(() => {
    if (!canPrev) return;
    prevRow(id);
    scrollIntoView(cardRef.current, scrollRef.current);
  }, [prevRow, id, canPrev]);

  const finishWeaving = useCallback(async () => {
    if (twiningOn) {
      const ok = await confirmAsync({
        title: copy.finishTitle,
        message: copy.finishMessage,
        confirmLabel: copy.finishWeaving,
        cancelLabel: copy.cancel,
      });
      if (!ok) return;
    }
    finish(id);
    scrollIntoView(cardRef.current, scrollRef.current);
  }, [twiningOn, finish, id]);

  const keepWeaving = useCallback(() => {
    resume(id);
    scrollIntoView(cardRef.current, scrollRef.current);
  }, [resume, id]);

  const restart = useCallback(async () => {
    if (row > CONFIRM_RESTART_ABOVE) {
      const ok = await confirmAsync({
        title: copy.restartTitle,
        message: copy.restartMessage(row),
        confirmLabel: copy.restartConfirm,
        cancelLabel: copy.cancel,
      });
      if (!ok) return;
    }
    setRow(id, 1);
  }, [row, setRow, id]);

  const jump = useCallback((r: number) => setRow(id, r), [setRow, id]);

  useKeepAwake(keepAwake);
  useRowKeys(goPrev, goNext, focused);
  // iOS Safari plays its haptic from the person's own tap on Row done (Android and phones use tapHaptic).
  useHapticTrigger(rowDoneRef, haptics && !done);

  const header = (
    <Header
      title={project.name}
      titleVariant="subtitle"
      subtitle={stitch.name === project.name ? undefined : stitch.name}
      onBack={backToProjects}
      right={
        <Button
          icon="cog-6-tooth"
          label={width < COMPACT_HEADER_BELOW ? undefined : copy.setup}
          accessibilityLabel={copy.setup}
          accessibilityHint={copy.setupHint}
          onPress={() => router.push(`/project/${id}/setup`)}
          testID="guide-setup"
        />
      }
    />
  );

  const footer = (
    <BottomBar
      testID="guide-bar"
      left={<Button size="lg" icon="chevron-left" label={copy.back} accessibilityLabel={copy.previousRow} disabled={!canPrev} onPress={goPrev} testID="guide-prev" />}
      center={
        done ? (
          <View accessibilityLiveRegion="polite">
            <Chip tone="mint" icon="check" label={copy.finished} testID="guide-finished" />
          </View>
        ) : twining ? (
          // An element, not a string, so the label may take two lines instead of wrapping the bar.
          <Text weight="semibold" tabular align="center" numberOfLines={2} accessibilityLiveRegion="polite">
            {barLabel}
          </Text>
        ) : (
          barLabel
        )
      }
      right={<Button size="lg" variant="primary" label={copy.rowDone} trailingIcon="chevron-right" disabled={done} onPress={pressNext} ref={rowDoneRef} testID="guide-next" />}
    />
  );

  return (
    <Screen scroll scrollRef={scrollRef} header={header} footer={footer} testID="pattern-guide">
      {twining ? (
        <View ref={cardRef}>
          <TwiningCard
            phase={phase}
            row={twiningRow}
            warps={warps}
            startLtr={startLtr}
            color={colors[0]}
            warpColors={warpColors}
            testID="guide-twining"
          />
        </View>
      ) : done ? (
        <View ref={cardRef} accessibilityLiveRegion="polite">
          <Panel variant="hero" testID="guide-done" style={{ gap: theme.spacing.xs }}>
            <Text variant="display" accessibilityRole="header">
              {copy.finished}
            </Text>
            <Text color="muted">{copy.finishedSub}</Text>
            <Button variant="primary" icon="arrow-path" label={copy.keepWeaving} onPress={keepWeaving} style={{ marginTop: theme.spacing.md }} testID="guide-keep-weaving" />
          </Panel>
        </View>
      ) : (
        <View ref={cardRef} accessibilityLiveRegion="polite" testID="guide-row-card">
          <Panel variant="hero" style={{ gap: theme.spacing.lg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.spacing.sm }}>
              <Text variant="display" accessibilityRole="header" testID="guide-row">
                {copy.row(row)}
              </Text>
              <DirectionPill ltr={info.ltr} testID="guide-direction" />
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
              {P > 1 ? (
                <Text color="muted" testID="guide-repeat-line">
                  {copy.repeatLine(info.repeatRow, P)}
                </Text>
              ) : null}
              <ColorField
                label={weftName}
                value={weftColor}
                onChange={setWeftColor}
                renderTrigger={(openSheet) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={copy.weftButton(weftName)}
                    onPress={openSheet}
                    testID="guide-weft"
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: theme.spacing.xs,
                      minHeight: theme.minTouch,
                      paddingRight: theme.spacing.xs,
                      borderRadius: theme.radii.button,
                      backgroundColor: pressed ? theme.colors.cloud : 'transparent',
                      cursor: 'pointer',
                    })}>
                    <WeftTag color={weftColor} label={weaveCopy.weft(weftName)} style={{ alignSelf: 'center' }} />
                    <Icon name="chevron-down" size={16} color="muted" />
                  </Pressable>
              )}
            />
          </View>

          {labels ? <RepeatChips labels={labels} current={info.repeatRow} testID="guide-repeat" /> : null}

          <View style={{ gap: theme.spacing.sm }}>
            {/* The strip is a picture; screen readers hear the whole row as one sentence instead. */}
            <View accessible accessibilityRole="text" accessibilityLabel={stepsSentence(info.runs, row, info.ltr)} testID="guide-steps">
              <StripScroller count={warps} testID="guide-strip">
                <WarpStrip states={info.states} warpColors={warpColors} weftColor={weftColor} />
                <WarpNumbers count={warps} />
              </StripScroller>
            </View>
            {first ? (
              <Text variant="hint" tabular accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="guide-start">
                {copy.start(weaveCopy.word(first.over, first.n).toLowerCase(), first.from)}
              </Text>
            ) : null}
          </View>

          {info.edgeWarp != null ? <EdgeTip warp={info.edgeWarp} testID="guide-edge-tip" /> : null}

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm }}>
            {row > 1 ? <Button icon="arrow-path" label={copy.backToRow1} onPress={restart} testID="guide-restart" /> : null}
            <Button icon="check" label={copy.finishWeaving} onPress={finishWeaving} testID="guide-finish" />
          </View>
        </Panel>
      </View>
      )}

      <Panel>
        <Text variant="heading">{copy.drawdownTitle}</Text>
        <Text variant="hint" style={{ marginTop: theme.spacing.xs, marginBottom: theme.spacing.md }}>
          {copy.drawdownHint}
        </Text>
        <Drawdown stitch={stitch} setup={setup} warps={warps} colors={colors} currentRow={row} onJump={jump} testID="guide-drawdown" />
      </Panel>

      <Panel>
        <Collapsible title={copy.mathTitle} testID="guide-math">
          <MathPanel stats={mathStats} warps={warps} colorWarpLength={stitch.warp?.length} />
        </Collapsible>
      </Panel>
    </Screen>
  );
}

import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { importPictureFile, messageFor, pickPicture, type PickedPicture, type PickSource } from '@/media';
import { useProject, useProjects, useSettings, type PicturePatch, type PictureProject } from '@/store';
import { scrollIntoView, tapHaptic, useHapticTrigger, useKeepAwake, useRowKeys } from '@/platform';
import { BottomBar, Button, Chip, EmptyState, Header, Panel, Screen, Stepper, Text, useTheme } from '@/ui';
import { LIMITS } from '@/engine';
import { PicturePreview, TwiningCard } from '@/weave';

import { pictureCopy as copy } from './copy';
import { PicturePanel } from './PicturePanel';
import { RowCard } from './RowCard';
import { usePictureGrid } from './usePictureGrid';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/projects');
}

function Missing() {
  return (
    <Screen header={<Header title="" onBack={goBack} />} edges={['top', 'bottom']}>
      <EmptyState
        testID="picture-missing"
        icon="queue-list"
        title={copy.missingTitle}
        message={copy.missingMessage}
        action={<Button variant="primary" label={copy.missingAction} onPress={() => router.replace('/projects')} />}
      />
    </Screen>
  );
}

/** The weaving guide for a picture project (PLAN.md 3.5). */
export function PictureGuide({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  if (!project || project.kind !== 'picture') return <Missing />;
  return <Guide project={project} />;
}

function Guide({ project }: { project: PictureProject }) {
  const theme = useTheme();
  const id = project.id;
  const { pic, status, error } = usePictureGrid(project);
  const [pickError, setPickError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rowDoneRef = useRef<ComponentRef<typeof Pressable>>(null);

  useEffect(() => {
    useProjects.getState().open(id);
  }, [id]);

  const haptics = useSettings((st) => st.haptics);
  useKeepAwake(useSettings((st) => st.keepAwake));

  const update = useCallback((patch: PicturePatch) => useProjects.getState().updatePicture(id, patch), [id]);

  const applyPicked = useCallback(
    (picked: PickedPicture | null) => {
      if (!picked) return;
      setPickError(null);
      update({ imageUri: picked.uri, imageW: picked.width, imageH: picked.height });
    },
    [update],
  );

  const runImport = useCallback(
    (load: () => Promise<PickedPicture | null>) => {
      setPicking(true);
      load()
        .then(applyPicked, (e: unknown) => setPickError(messageFor(e)))
        .finally(() => setPicking(false));
    },
    [applyPicked],
  );

  const onPick = useCallback((source: PickSource) => runImport(() => pickPicture(source)), [runImport]);
  const onDropFile = useCallback((file: File) => runImport(() => importPictureFile(file)), [runImport]);

  const ready = !!(project.imageUri && pic);
  const H = pic?.H ?? 0;
  const row = project.row;
  const { phase, enabled: twiningOn, row: twiningRow } = project.twining;
  const twining = ready && (phase === 'start' || phase === 'end');
  // Done after the finish twining, or past the last row without it (H + 1 means finished).
  const finished = ready && (phase === 'done' || (phase === 'weave' && row > H));
  const canPrev = ready && (phase === 'start' ? twiningRow === 2 : phase === 'weave' ? row > 1 || twiningOn : true);
  // Pictures have no start-edge setting: twining starts at warp 1, start and finish alike.
  const twiningColor = useSettings((st) => st.defaultColors[0]);
  const errorText = pickError ?? (status === 'error' ? messageFor(error) : null);

  const onPrev = () => {
    if (!canPrev) return;
    useProjects.getState().prevRow(id);
    scrollIntoView(cardRef.current, scrollRef.current);
  };
  /** Arrow keys (desktop): no haptic. */
  const onNext = () => {
    if (!ready || finished) return;
    useProjects.getState().nextRow(id, H + 1);
    scrollIntoView(cardRef.current, scrollRef.current);
  };
  /** The Row done tap: the haptic is played synchronously, inside the tap (the web needs that). */
  const onPressNext = () => {
    if (!ready || finished) return;
    if (haptics) tapHaptic();
    onNext();
  };
  useRowKeys(onPrev, onNext, useIsFocused());
  // iOS Safari plays its haptic from the person's own tap on Row done (Android and phones use tapHaptic).
  useHapticTrigger(rowDoneRef, haptics && ready && !finished);

  const footer = (
    <BottomBar
      testID="picture-bar"
      left={<Button size="lg" icon="chevron-left" label={copy.back} accessibilityLabel={copy.previousRow} disabled={!canPrev} onPress={onPrev} testID="picture-prev" />}
      center={
        ready && finished ? (
          <View accessibilityLiveRegion="polite">
            <Chip tone="mint" icon="check" label={copy.finished} testID="picture-finished" />
          </View>
        ) : twining ? (
          // An element, not a string, so the label may take two lines instead of wrapping the bar.
          <Text weight="semibold" tabular align="center" numberOfLines={2} accessibilityLiveRegion="polite">
            {copy.twining(twiningRow)}
          </Text>
        ) : ready ? (
          copy.row(row)
        ) : (
          ''
        )
      }
      right={<Button size="lg" variant="primary" trailingIcon="chevron-right" label={copy.rowDone} disabled={!ready || finished} onPress={onPressNext} ref={rowDoneRef} testID="picture-next" />}
    />
  );

  return (
    <Screen scroll scrollRef={scrollRef} header={<Header title={project.name} onBack={goBack} />} footer={footer} testID="picture-guide">
      <Panel>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.spacing.md }}>
          <View style={{ flexShrink: 1 }}>
            <Text variant="heading">{copy.warpTitle}</Text>
            <Text variant="hint">{copy.warpFit(project.warps)}</Text>
          </View>
          <Stepper
            value={project.warps}
            min={LIMITS.warps.min}
            max={LIMITS.warps.max}
            onChange={(warps) => update({ warps })}
            accessibilityLabel={copy.warpLabel}
            decrementLabel={copy.fewerWarps}
            incrementLabel={copy.moreWarps}
          />
        </View>
      </Panel>

      <Panel>
        <PicturePanel
          project={project}
          pic={pic}
          building={status === 'building'}
          error={errorText}
          picking={picking}
          onPick={onPick}
          onDropFile={onDropFile}
          onChange={update}
          onTwining={(on) => useProjects.getState().setTwining(id, on)}
        />
      </Panel>

      {ready && pic ? (
        <>
          <View ref={cardRef}>
            {twining ? (
              <TwiningCard phase={phase === 'start' ? 'start' : 'end'} row={twiningRow} warps={pic.W} startLtr color={twiningColor} testID="picture-twining" />
            ) : (
              <RowCard pic={pic} weave={project.weave} row={row} onRestart={() => useProjects.getState().setRow(id, 1)} />
            )}
          </View>
          <Panel>
            <Text variant="heading">{copy.previewTitle}</Text>
            <Text variant="hint" style={{ marginTop: theme.spacing.xs, marginBottom: theme.spacing.md }}>
              {copy.previewHint}
            </Text>
            <PicturePreview testID="picture-preview" pic={pic} currentRow={row} onJump={(r) => useProjects.getState().setRow(id, Math.min(H, Math.max(1, r)), H)} />
          </Panel>
        </>
      ) : null}
    </Screen>
  );
}

import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { importPictureFile, messageFor, pickPicture, type PickedPicture, type PickSource } from '@/media';
import { useProject, useProjects, useSettings, type PicturePatch, type PictureProject, type PictureSource } from '@/store';
import { scrollIntoView, tapHaptic, useHapticTrigger, useKeepAwake, useRowKeys } from '@/platform';
import { BottomBar, Button, Chip, EmptyState, Header, Panel, Screen, Stepper, Text, useTheme } from '@/ui';
import { LIMITS, type CropRect } from '@/engine';
import { PicturePreview, TwiningCard } from '@/weave';

import { pictureCopy as copy } from './copy';
import { CropStep } from './CropStep';
import { HowItWeaves } from './HowItWeaves';
import { PicturePanel, UpdatingNote, useThumbnail } from './PicturePanel';
import { RowCard } from './RowCard';
import { ThreadsCard } from './ThreadsCard';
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
  /** The crop step: for a picture just picked (not stored on the project yet), or to change the crop. */
  const [cropping, setCropping] = useState<{ picked: PickedPicture } | 'edit' | null>(null);
  /** "Try it": a v2 preview for a picture made before v2. */
  const [trying, setTrying] = useState(false);
  const tryProject = useMemo(() => (trying ? { ...project, algo: 2 as const } : null), [trying, project]);
  const tryGrid = usePictureGrid(tryProject, true);
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rowDoneRef = useRef<ComponentRef<typeof Pressable>>(null);

  useEffect(() => {
    useProjects.getState().open(id);
  }, [id]);

  const haptics = useSettings((st) => st.haptics);
  useKeepAwake(useSettings((st) => st.keepAwake));

  const update = useCallback((patch: PicturePatch) => useProjects.getState().updatePicture(id, patch), [id]);

  const applyPicked = useCallback((picked: PickedPicture | null) => {
    if (!picked) return;
    setPickError(null);
    setTrying(false);
    setCropping({ picked });
  }, []);

  const onCropDone = (crop: CropRect | null, source: PictureSource) => {
    if (cropping && cropping !== 'edit') {
      const { picked } = cropping;
      update({ imageUri: picked.uri, imageW: picked.width, imageH: picked.height, crop, source });
    } else {
      update({ crop, source });
    }
    setCropping(null);
  };
  const cropUri = cropping === 'edit' ? project.imageUri : (cropping?.picked.uri ?? null);
  const cropSrc = useThumbnail(cropUri);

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

  const analysis = pic?.analysis ?? null;
  // "This looks like about N warps and M rows" (picture v3): weaving mode only, once per
  // picture and crop, and not when the project already has those numbers. Not while every
  // repeat is woven the same (picture v4): it counts floats, which contradicts the repeat chips.
  const [threadsDismissed, setThreadsDismissed] = useState<string | null>(null);
  const c = project.crop;
  const threadsKey = `${project.imageUri}|${c ? `${c.x},${c.y},${c.w},${c.h}` : 'all'}`;
  const est = pic?.threads;
  const showThreads =
    project.source === 'weaving' &&
    !cropping &&
    !trying &&
    !!est &&
    est.warps !== null &&
    est.rows !== null &&
    threadsDismissed !== threadsKey &&
    !pic?.repeat?.on &&
    !(est.warps === project.warps && est.rows === pic?.H);
  // A poor picture's row guide waits behind "Weave it anyway" (remembered on the project).
  const guideHidden = analysis?.level === 'poor' && !project.weaveAnyway;
  const ready = !!(project.imageUri && pic) && !guideHidden && !trying && !cropping;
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
        {cropping ? (
          <CropStep
            key={cropUri ?? ''}
            src={cropSrc}
            uri={cropUri}
            imageW={cropping === 'edit' ? project.imageW : cropping.picked.width}
            imageH={cropping === 'edit' ? project.imageH : cropping.picked.height}
            initial={cropping === 'edit' ? project.crop : null}
            initialSource={cropping === 'edit' ? project.source : 'picture'}
            onDone={onCropDone}
          />
        ) : (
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
            onCrop={() => setCropping('edit')}
          />
        )}
      </Panel>

      {pic && project.algo === 1 && !cropping ? (
        trying ? (
          <Panel testID="picture-offer-trying">
            <Text>{copy.offerTrying}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm, marginTop: theme.spacing.lg }}>
              <Button
                variant="primary"
                label={copy.offerUse}
                disabled={!tryGrid.pic}
                onPress={() => {
                  update({ algo: 2 });
                  setTrying(false);
                }}
                testID="picture-offer-use"
              />
              <Button label={copy.offerKeep} onPress={() => setTrying(false)} testID="picture-offer-keep" />
            </View>
            {tryGrid.pic ? (
              <View style={{ marginTop: theme.spacing.lg }}>
                <PicturePreview testID="picture-offer-preview" pic={tryGrid.pic} rowsPerWarp={project.rowsPerWarp} currentRow={tryGrid.pic.H + 1} onJump={() => {}} />
              </View>
            ) : (
              <View style={{ marginTop: theme.spacing.md }}>
                <UpdatingNote />
              </View>
            )}
          </Panel>
        ) : (
          <Panel testID="picture-offer">
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.spacing.sm }}>
              <Text style={{ flexShrink: 1 }}>{copy.offer}</Text>
              <Button label={copy.offerTry} onPress={() => setTrying(true)} testID="picture-offer-try" />
            </View>
          </Panel>
        )
      ) : null}

      {showThreads && pic?.threads ? (
        <ThreadsCard
          warps={pic.threads.warps!}
          rows={pic.threads.rows!}
          onUse={() => {
            const t = pic.threads!;
            update({ warps: t.warps!, rows: t.rows!, ...(t.rowsPerWarp ? { rowsPerWarp: t.rowsPerWarp } : {}) });
            setThreadsDismissed(threadsKey);
          }}
          onKeep={() => setThreadsDismissed(threadsKey)}
        />
      ) : null}

      {analysis && pic && !cropping && !trying ? (
        <HowItWeaves
          analysis={analysis}
          warps={pic.W}
          k={project.k}
          onUseWarps={(warps) => update({ warps })}
          onCrop={() => setCropping('edit')}
          onFewerColors={() => update({ k: Math.max(LIMITS.colors.min, project.k - 1) })}
          onWeaveAnyway={guideHidden ? () => update({ weaveAnyway: true }) : undefined}
          repeat={project.source === 'weaving' ? pic.repeat : null}
          onRepeat={(on) => update({ repeat: on ? 'auto' : 'off' })}
        />
      ) : null}

      {ready && pic ? (
        <View ref={cardRef}>
          {twining ? (
            <TwiningCard phase={phase === 'start' ? 'start' : 'end'} row={twiningRow} warps={pic.W} startLtr color={twiningColor} testID="picture-twining" />
          ) : (
            <RowCard pic={pic} weave={project.weave} row={row} onRestart={() => useProjects.getState().setRow(id, 1)} />
          )}
        </View>
      ) : null}
      {pic && project.imageUri && !cropping && !trying ? (
        // Shown for a poor picture too (its row guide is not), so the person can see why.
        <Panel>
          <Text variant="heading">{copy.previewTitle}</Text>
          <Text variant="hint" style={{ marginTop: theme.spacing.xs, marginBottom: theme.spacing.md }}>
            {ready ? copy.previewHint : copy.previewHintLooking}
          </Text>
          <PicturePreview
            testID="picture-preview"
            pic={pic}
            rowsPerWarp={project.rowsPerWarp}
            currentRow={ready ? row : pic.H + 1}
            onJump={(r) => {
              if (ready) useProjects.getState().setRow(id, Math.min(H, Math.max(1, r)), H);
            }}
          />
        </Panel>
      ) : null}
    </Screen>
  );
}

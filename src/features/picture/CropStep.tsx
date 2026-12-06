import { useEffect, useState } from 'react';
import { Image, PanResponder, View, type LayoutChangeEvent, type PanResponderInstance } from 'react-native';

import { cleanCrop, THREADS, type CropRect } from '@/engine';
import { suggestWeavingCrop, type SuggestedCrop } from '@/media';
import type { PictureSource } from '@/store';
import { Button, Checkbox, Text, useTheme } from '@/ui';

import { pictureCopy as copy } from './copy';

/** The tallest the picture is drawn while cropping. */
const MAX_HEIGHT = 420;
/** Smallest crop, as a share of each side. */
const MIN_SIDE = 0.08;
/** Corner handles: the touch target, and the square drawn inside it. */
const HANDLE = 44;
const HANDLE_MARK = 16;

type Corner = 'tl' | 'tr' | 'bl' | 'br';
const CORNERS: readonly Corner[] = ['tl', 'tr', 'bl', 'br'];
const CORNER_NAMES = { tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' } as const;

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `rect` moved by (dx, dy), kept inside the picture. */
export function moveRect(rect: CropRect, dx: number, dy: number): CropRect {
  return { ...rect, x: clamp(rect.x + dx, 0, 1 - rect.w), y: clamp(rect.y + dy, 0, 1 - rect.h) };
}

/** `rect` with one corner dragged by (dx, dy); the opposite corner stays put. */
export function resizeRect(rect: CropRect, corner: Corner, dx: number, dy: number): CropRect {
  let x0 = rect.x;
  let y0 = rect.y;
  let x1 = rect.x + rect.w;
  let y1 = rect.y + rect.h;
  if (corner === 'tl' || corner === 'bl') x0 = clamp(x0 + dx, 0, x1 - MIN_SIDE);
  else x1 = clamp(x1 + dx, x0 + MIN_SIDE, 1);
  if (corner === 'tl' || corner === 'tr') y0 = clamp(y0 + dy, 0, y1 - MIN_SIDE);
  else y1 = clamp(y1 + dy, y0 + MIN_SIDE, 1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

type Drag = {
  responders: Record<'move' | Corner, PanResponderInstance>;
  /** Tells the handlers the latest rect and drawn size. */
  sync: (rect: CropRect, box: { w: number; h: number }) => void;
};

/** PanResponders for the box (move) and each corner (resize), sharing one `Drag` state. */
function makeDrag(setRect: (r: CropRect) => void, onDrag: (from: CropRect) => void): Drag {
  let current: CropRect = FULL;
  let size = { w: 0, h: 0 };
  const make = (apply: (start: CropRect, dx: number, dy: number) => CropRect): PanResponderInstance => {
    let start: CropRect = FULL;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        start = current;
        onDrag(current);
      },
      onPanResponderMove: (_e, g) => {
        const { w, h } = size;
        if (w > 0 && h > 0) setRect(apply(start, g.dx / w, g.dy / h));
      },
    });
  };
  return {
    responders: {
      move: make(moveRect),
      tl: make((s, dx, dy) => resizeRect(s, 'tl', dx, dy)),
      tr: make((s, dx, dy) => resizeRect(s, 'tr', dx, dy)),
      bl: make((s, dx, dy) => resizeRect(s, 'bl', dx, dy)),
      br: make((s, dx, dy) => resizeRect(s, 'br', dx, dy)),
    },
    sync: (rect, box) => {
      current = rect;
      size = box;
    },
  };
}

export type CropStepProps = {
  /** What `<Image>` can show (from `thumbnailSource`), or null while it loads. */
  src: string | null;
  /** The stored picture (for reading its thread texture), or null. */
  uri: string | null;
  imageW: number;
  imageH: number;
  /** The crop to start from; null = the whole picture. */
  initial: CropRect | null;
  /** Whether "This is a photo of a weaving" starts on. */
  initialSource: PictureSource;
  /** crop null = the whole picture. */
  onDone: (crop: CropRect | null, source: PictureSource) => void;
};

/**
 * The crop step (docs/briefs/picture-v2.md, part C): the picture with a box that
 * can be dragged, and resized from its corners (44 pt handles). PanResponder
 * works with touch on phones and with the mouse on the web.
 */
export function CropStep({ src, uri, imageW, imageH, initial, initialSource, onDone }: CropStepProps) {
  const theme = useTheme();
  const aspect = imageW > 0 && imageH > 0 ? imageW / imageH : 1;
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [chosen, setRect] = useState<CropRect>(initial ?? { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const [weaving, setWeaving] = useState(initialSource === 'weaving');
  /** The woven area and thread regularity read from the picture (picture v3), once loaded. */
  const [suggestion, setSuggestion] = useState<SuggestedCrop | null>(null);
  /** Set once the person moves the box: a suggested crop never moves it after that. */
  const [touched, setTouched] = useState(initial !== null);
  // The gesture handlers live as long as the step; they read the latest box and rect here.
  const [drag] = useState(() =>
    makeDrag(setRect, (from) => {
      setRect(from);
      setTouched(true);
    }),
  );

  useEffect(() => {
    if (!uri) return;
    let stale = false;
    suggestWeavingCrop(uri, imageW, imageH).then(
      (s) => {
        if (!stale) setSuggestion(s);
      },
      () => {
        // No suggestion: the step works as before.
      },
    );
    return () => {
      stale = true;
    };
  }, [uri, imageW, imageH]);

  const suggested = suggestion?.crop ?? null;
  // In weaving mode the box starts on the woven area, until the person moves it.
  const framed = weaving && !touched && suggested !== null;
  const rect = framed ? suggested : chosen;
  useEffect(() => drag.sync(rect, box), [drag, rect, box]);
  const looksWoven = !!suggestion && suggestion.confidence >= THREADS.cropConfidence;

  const onLayout = (e: LayoutChangeEvent) => {
    const avail = e.nativeEvent.layout.width;
    const w = Math.min(avail, MAX_HEIGHT * aspect);
    if (Math.abs(w - box.w) > 0.5) setBox({ w, h: w / aspect });
  };

  const responders = drag.responders;

  const px = { x: rect.x * box.w, y: rect.y * box.h, w: rect.w * box.w, h: rect.h * box.h };
  // pastelInk is dark in both themes, so the outside always dims.
  const shade = { position: 'absolute' as const, backgroundColor: theme.colors.pastelInk, opacity: 0.45 };

  return (
    <View testID="picture-crop">
      <Text variant="heading" accessibilityRole="header">
        {copy.cropTitle}
      </Text>
      <Text variant="hint" style={{ marginTop: theme.spacing.xs }}>
        {framed ? copy.weavingFramed : copy.cropHint}
      </Text>
      <View style={{ marginTop: theme.spacing.md }}>
        <Checkbox checked={weaving} onChange={setWeaving} label={copy.weavingLabel} hint={copy.weavingHint} testID="picture-weaving-toggle" />
      </View>
      {looksWoven && !weaving ? (
        <View
          testID="picture-weaving-offer"
          accessibilityLiveRegion="polite"
          style={[
            theme.cards.well,
            { marginTop: theme.spacing.md, padding: theme.spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.spacing.sm },
          ]}>
          <Text style={{ flexShrink: 1 }}>{copy.weavingOffer}</Text>
          <Button label={copy.weavingOfferAction} onPress={() => setWeaving(true)} testID="picture-weaving-offer-use" />
        </View>
      ) : null}
      <View onLayout={onLayout} style={{ marginTop: theme.spacing.lg, alignItems: 'center' }}>
        <View
          testID="picture-crop-frame"
          style={{ width: box.w, height: box.h, backgroundColor: theme.colors.surfaceAlt, borderRadius: theme.radii.cell, overflow: 'visible' }}>
          {src && box.w > 0 ? <Image source={{ uri: src }} accessibilityLabel={copy.thumbLabel} style={{ width: box.w, height: box.h }} resizeMode="stretch" /> : null}
          {box.w > 0 ? (
            <>
              {/* Dim everything outside the box. */}
              <View pointerEvents="none" style={[shade, { left: 0, top: 0, width: box.w, height: px.y }]} />
              <View pointerEvents="none" style={[shade, { left: 0, top: px.y + px.h, width: box.w, height: box.h - px.y - px.h }]} />
              <View pointerEvents="none" style={[shade, { left: 0, top: px.y, width: px.x, height: px.h }]} />
              <View pointerEvents="none" style={[shade, { left: px.x + px.w, top: px.y, width: box.w - px.x - px.w, height: px.h }]} />
              <View
                testID="picture-crop-box"
                accessible
                accessibilityLabel={copy.cropBoxLabel}
                {...responders.move.panHandlers}
                style={{ position: 'absolute', left: px.x, top: px.y, width: px.w, height: px.h, borderWidth: 2, borderColor: theme.colors.mark }}
              />
              {CORNERS.map((c) => (
                <View
                  key={c}
                  testID={`picture-crop-${c}`}
                  accessible
                  accessibilityLabel={copy.cropCorner(CORNER_NAMES[c])}
                  {...responders[c].panHandlers}
                  style={{
                    position: 'absolute',
                    left: (c === 'tl' || c === 'bl' ? px.x : px.x + px.w) - HANDLE / 2,
                    top: (c === 'tl' || c === 'tr' ? px.y : px.y + px.h) - HANDLE / 2,
                    width: HANDLE,
                    height: HANDLE,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <View
                    pointerEvents="none"
                    style={{ width: HANDLE_MARK, height: HANDLE_MARK, borderRadius: theme.radii.swatch, backgroundColor: theme.colors.surface, borderWidth: 2, borderColor: theme.colors.mark }}
                  />
                </View>
              ))}
            </>
          ) : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm, marginTop: theme.spacing.xl }}>
        <Button variant="primary" label={copy.cropArea} onPress={() => onDone(cleanCrop(rect), weaving ? 'weaving' : 'picture')} testID="picture-crop-use" />
        <Button label={copy.cropWhole} onPress={() => onDone(null, weaving ? 'weaving' : 'picture')} testID="picture-crop-whole" />
      </View>
    </View>
  );
}

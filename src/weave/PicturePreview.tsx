import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';

import type { PictureGrid } from '@/engine';
import { Button, useTheme } from '@/ui';

import { weaveCopy } from './copy';
import { GridView, fitCell, useAvailableWidth } from './GridView';

export type PicturePreviewProps = {
  pic: PictureGrid;
  /** The row being woven (1-based, row 1 is the bottom). `pic.H + 1` means finished. */
  currentRow: number;
  /** Called with the row number (1-based) that was tapped. */
  onJump: (row: number) => void;
  /** Tallest the preview gets before it scrolls (inside its well). Default 70% of the window height. */
  maxHeight?: number;
  /**
   * Rows in the width of one warp (the project's row density). Each cell is drawn
   * 1 / rowsPerWarp as tall as it is wide, so the preview has the shape of the real piece. Default 1.
   */
  rowsPerWarp?: number;
  testID?: string;
};

/** Cell sizes for the preview: fitted to the width (down to 2 px), or zoomed (6 px and up, scrolling sideways). */
export const PREVIEW_CELL = { fitMin: 2, zoomMin: 6, max: 28 } as const;

/**
 * Whole-pixel cell size for a `cols`-wide preview in `width` px. Fitted (the default)
 * shows every warp at once, down to 2 px a cell; zoomed keeps cells at least 6 px and
 * scrolls sideways when they do not fit.
 */
export function previewCell(width: number, cols: number, zoom: boolean): number {
  return fitCell(width, cols, 0, zoom ? PREVIEW_CELL.zoomMin : PREVIEW_CELL.fitMin, PREVIEW_CELL.max);
}

/**
 * The whole picture as it will be woven, in a `surfaceAlt` well. The current row is framed in papaya, rows still to weave
 * (above it) are lightened, tapping a row jumps to it, and it keeps the current row in view.
 */
export function PicturePreview({ pic, currentRow, onJump, maxHeight, rowsPerWarp = 1, testID }: PicturePreviewProps) {
  const { W, H } = pic;
  const theme = useTheme();
  const window = useWindowDimensions();
  const [width, onLayout] = useAvailableWidth();
  const [zoom, setZoom] = useState(false);
  const fitted = previewCell(width, W, false);
  // Zoom only does something when fitting had to go below the zoomed minimum.
  const canZoom = fitted < PREVIEW_CELL.zoomMin;
  const cell = previewCell(width, W, zoom && canZoom);
  const rpw = Number.isFinite(rowsPerWarp) && rowsPerWarp > 0 ? rowsPerWarp : 1;
  const cellH = cell / rpw;
  const limit = maxHeight ?? Math.round(window.height * 0.7);
  const viewport = Math.min(limit, H * cellH);
  const finished = currentRow > H;
  const yCurrent = H - currentRow;

  const colorAt = useCallback((x: number, y: number) => pic.palette[pic.grid[y * pic.W + x]]?.hex ?? '#000000', [pic]);
  const dimRows = useMemo(() => (finished ? undefined : (y: number) => y < yCurrent), [finished, yCurrent]);
  const pressRow = useCallback((y: number) => onJump(H - y), [onJump, H]);
  const rowLabel = useCallback((y: number) => weaveCopy.rowValue(H - y), [H]);

  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    if (finished) return;
    scroller.current?.scrollTo({ y: Math.max(0, yCurrent * cellH - viewport / 2), animated: false });
  }, [finished, yCurrent, cellH, viewport]);

  const grid = (
    // White underneath, so that the faded rows get lighter in the dark theme too.
    <View style={{ backgroundColor: '#FFFFFF', alignSelf: 'flex-start' }}>
      <GridView
        testID={testID}
        cols={W}
        rows={H}
        colorAt={colorAt}
        cell={cell}
        cellH={cellH}
        // Warp lines would hide cells this small.
        lines={cell >= PREVIEW_CELL.zoomMin}
        highlightRow={finished ? undefined : yCurrent}
        dimRows={dimRows}
        dimOpacity={0.65}
        onPressRow={pressRow}
        rowLabel={rowLabel}
        accessibilityLabel={weaveCopy.previewLabel}
      />
    </View>
  );
  return (
    <View style={[{ alignSelf: 'stretch', padding: 12, alignItems: 'center' }, theme.cards.well]}>
      <View onLayout={onLayout} style={{ alignSelf: 'stretch', alignItems: 'center' }}>
        <ScrollView ref={scroller} nestedScrollEnabled testID={testID ? `${testID}-scroll` : undefined} style={{ maxHeight: limit, borderRadius: 4, alignSelf: 'center', width: Math.min(W * cell, width) }}>
          {W * cell > width ? (
            <ScrollView horizontal nestedScrollEnabled>
              {grid}
            </ScrollView>
          ) : (
            grid
          )}
        </ScrollView>
      </View>
      {canZoom ? (
        <Button
          variant="link"
          label={zoom ? weaveCopy.previewFit : weaveCopy.previewZoom}
          onPress={() => setZoom((z) => !z)}
          testID={testID ? `${testID}-zoom` : undefined}
          style={{ marginTop: theme.spacing.xs, marginBottom: -theme.spacing.sm }}
        />
      ) : null}
    </View>
  );
}


/** Reports the step that runs now. A step that can count its work also gives the part that is done, from 0 to 1. */
export type updateStatusFn = (status: string, fraction?: number) => void;

export type CoordinateCommand = {
    x: number;
    y: number;
}

export type PenUpCommand = 'p0';
export type PenDownCommand = 'p1';
export type DistanceCommand = `d${number}`
export type HeightCommand = `h${number}`;

export type Command = CoordinateCommand | PenUpCommand | PenDownCommand | DistanceCommand | HeightCommand;

export type InfilledPath = {
    outlinePaths: paper.Path[],
    infillPaths: paper.Path[],
    originalPath: paper.PathItem,
}

import type { RasterFieldOpts } from './rasterField';
import type { SpiralOptions } from './spiral';
import type { HatchOptions } from './hatch';
import type { OptimizeFeedback } from './printScore';
import type { EdgeOptions } from './edges';
import type { ContourOptions } from './contours';
import type { PenSpec } from './penModel';
import type { ZigZagModulation } from './inkCoverage';
import type { MachineTimingConfig } from './timing';
import type { OptimizedZigZagParams } from './zigZagOptimizer';
import type { OptimizedCopperplateParams } from './copperplateOptimizer';
import type { ViewportMm } from './commandRasterizer';

export type RasterStyleOptions = SpiralOptions | HatchOptions | EdgeOptions | ContourOptions;

export type InfillDensity = 0 | 1 | 2 | 3 | 4;
export const InfillDensities: InfillDensity[] = [0, 1, 2, 3, 4];

export namespace RequestTypes {
    export type RenderSVGRequest = {
        type: 'renderSvg',
        svgJson: string,
        width: number,
        height: number,
        svgWidth: number,
        svgHeight: number,
        homeX: number,
        homeY: number,
        infillDensity: InfillDensity,
        flattenPaths: boolean,
    };

    export type VectorizeRequest = {
        type: 'vectorize',
        raster: ImageData,
        turdSize: number,
    }

    export type RenderRasterZigZagRequest = {
        type: 'renderRasterZigZag',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        lineSpacing: number,
        amplitude: number,
        /** Optional max zig-zag displacement as fraction of lineSpacing (0.25..1.0). */
        maxAmplitudeRatio?: number,
        /** Optional multiplier on pen-scaled fill half-wave (0.8..2.0). */
        minPitchScale?: number,
        brightness: number,
        contrast: number,
        blackPoint: number,
        whitePoint: number,
        gamma: number,
        /** Optional local detail boost (unsharp mask in perceptual lightness, 0..0.6). */
        detailBoost?: number,
        angle: number,
        continuousPath: boolean,
        /** hybrid: coupled AM+FM (recommended). amplitude: pen-scaled AM. frequency: pen-scaled FM. */
        modulation: ZigZagModulation,
        /** The darkness sets the physical ink reflectance of the zig-zag via the pen physics LUT. */
        matchTones: boolean,
        /** Width of the line that the pen draws [mm] (fallback when penSpec is omitted). */
        penWidthMm: number,
        /** Full physical pen specification (style, tip width, chisel params, surface absorbency). */
        penSpec?: Partial<PenSpec>,
        /** Lift the pen over the background: transparent pixels, and runs of nearly white ones. */
        liftOnBackground: boolean,
        /** Post-tone darkness threshold below which pen lifts when liftOnBackground is true. */
        whiteLiftThreshold?: number,
        /** Maximum serialized command bytes (ESP32 storage guard). */
        maxBytes?: number,
        /** Optional Paper-mode translation offsets and canvas size (mm) for exact upload byte budgeting. */
        paperOffsetX?: number,
        paperOffsetY?: number,
        paperCanvasWidth?: number,
        paperCanvasHeight?: number,
        /** Skip Paper.js svgJson generation when using direct command preview. */
        skipSvgJson?: boolean,
        /** Bounding box of the actual image content within the canvas (mm). */
        imageLeft: number,
        imageTop: number,
        imageRight: number,
        imageBottom: number,
    }

    export type OptimizeRasterZigZagRequest = {
        type: 'optimizeRasterZigZag',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        penWidthMm: number,
        penSpec?: Partial<PenSpec>,
        machine: MachineTimingConfig,
        /** Drawing time limit in seconds, or null for unlimited time. */
        timeLimitSec: number | null,
        maxBytes: number,
        viewingDistanceM?: number,
        lockedParams?: Partial<OptimizedZigZagParams>,
        feedback?: OptimizeFeedback | null,
        imageLeft: number,
        imageTop: number,
        imageRight: number,
        imageBottom: number,
    }

    export type RenderCommandPreviewLayer = {
        id: string,
        commands?: string[],
        penWidthMm: number,
        penSpec?: Partial<PenSpec>,
        visible?: boolean,
    }

    export type RenderCommandPreviewRequest = {
        type: 'renderCommandPreview',
        requestId: number,
        /** Optional: omit if reusing previously cached commands with same cacheKey */
        commands?: string[],
        /** Optional multi-layer preview passes (when present, composites visible layers in order). */
        layers?: RenderCommandPreviewLayer[],
        cacheKey: string,
        widthMm: number,
        heightMm: number,
        penWidthMm: number,
        penSpec?: Partial<PenSpec>,
        outWidth: number,
        outHeight: number,
        background?: string | null,
        mode?: 'wall' | 'actual' | 'soak',
        viewingDistanceM?: number,
        viewport?: ViewportMm,
    }

    /** The photo styles that make strokes: spiral, hatching, edges and contours. */
    export type RenderRasterStyleRequest = {
        type: 'renderRasterStyle',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        tone: RasterFieldOpts,
        options: RasterStyleOptions,
    }

    export type RenderFiniteCurveRequest = {
        type: 'renderFiniteCurve',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        /** Working resolution; internal engine px size = round(resolution*150) */
        resolution: number,
        contrast: number,
        /** 0..255, matches the engine's internal raw scale */
        whiteCutoff: number,
        invert: boolean,
    }

    export type RenderCopperplateFlowRequest = {
        type: 'renderCopperplateFlow',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        brightness: number,
        contrast: number,
        blackPoint: number,
        whitePoint: number,
        gamma: number,
        detailBoost: number,
        densityScale: number,
        flowSmoothness: number,
        backgroundAngleDeg: number,
        protectHighlights: boolean,
        plateBorder: boolean,
        penWidthMm: number,
        penSpec?: Partial<PenSpec>,
        /** Optional multi-pen kit specs for color / mixed-tip Copperplate Flow. */
        penSpecs?: Partial<PenSpec>[],
        /** 'auto' picks the best subset up to maxPens; 'all' uses every provided pen. */
        penSelectionMode?: 'auto' | 'all',
        /** Maximum number of pens/passes when penSelectionMode === 'auto'. */
        maxPens?: number,
        /** Color saturation multiplier (0.5..1.6, default 1.05). */
        colorSaturation?: number,
        maxBytes?: number,
        skipSvgJson?: boolean,
        imageLeft: number,
        imageTop: number,
        imageRight: number,
        imageBottom: number,
    }

    export type OptimizeCopperplateFlowRequest = {
        type: 'optimizeCopperplateFlow',
        imageData: ImageData,
        widthMm: number,
        heightMm: number,
        homeX: number,
        homeY: number,
        penWidthMm: number,
        penSpec?: Partial<PenSpec>,
        penSpecs?: Partial<PenSpec>[],
        penSelectionMode?: 'auto' | 'all',
        maxPens?: number,
        colorSaturation?: number,
        machine: MachineTimingConfig,
        /** Drawing time limit in seconds, or null for unlimited time. */
        timeLimitSec: number | null,
        maxBytes: number,
        viewingDistanceM?: number,
        initialParams?: Partial<OptimizedCopperplateParams>,
        lockedParams?: Partial<OptimizedCopperplateParams>,
        feedback?: OptimizeFeedback | null,
        imageLeft: number,
        imageTop: number,
        imageRight: number,
        imageBottom: number,
    }
}

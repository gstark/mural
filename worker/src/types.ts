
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
import type { EdgeOptions } from './edges';
import type { ContourOptions } from './contours';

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
        brightness: number,
        contrast: number,
        blackPoint: number,
        whitePoint: number,
        gamma: number,
        angle: number,
        continuousPath: boolean,
        /** amplitude: darker is a taller zig-zag. frequency: darker is more zig-zags of a fixed height. */
        modulation: 'amplitude' | 'frequency',
        /** The darkness sets the ink coverage of the zig-zag, so that the print has the tones of the image. */
        matchTones: boolean,
        /** Width of the line that the pen draws [mm]. */
        penWidthMm: number,
        /** Lift the pen over the background: transparent pixels, and runs of nearly white ones. */
        liftOnBackground: boolean,
        /** Bounding box of the actual image content within the canvas (mm).
         *  Points outside this rectangle are always skipped, regardless of trimWhite. */
        imageLeft: number,
        imageTop: number,
        imageRight: number,
        imageBottom: number,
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
}
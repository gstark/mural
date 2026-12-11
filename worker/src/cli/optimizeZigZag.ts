#!/usr/bin/env node
// Headless CLI for automatic and agent-driven Mural Zig-Zag rendering & optimization.
// Shares the exact same TypeScript core (penModel, rasterField, zigzag, commandRasterizer,
// printScore, timing, zigZagOptimizer) as the browser Web Worker.
//
// Usage (from ui/ directory using bundled vite-node):
//   npx vite-node --script ../worker/src/cli/optimizeZigZag.ts -- \
//     --image path/to/input.png --width-mm 600 \
//     --pen-style marker --pen-width 1.5 --surface paper \
//     --time-limit-min 60 --max-kb 2400 --top-distance 1200 --speed 2000 \
//     --out-dir ./out/run1 [--override '{"angle":30,"gamma":1.1}']

import * as fs from 'fs';
import * as path from 'path';
import { decodePngRgba, encodePngRgba } from './pngCodec';
import { PenStyle, SurfaceAbsorbency, normalizePenSpec, resolvePenPhysics } from '../penModel';
import { parseCommandStrokes, renderCommandPreview, defaultViewingDistanceM } from '../commandRasterizer';
import { OptimizedZigZagParams, optimizeRasterZigZag } from '../zigZagOptimizer';
import { generateZigZagCommands } from '../zigzagCore';
import { createLinearSourceField } from '../rasterField';
import { evaluatePrintScore } from '../printScore';
import { measureDrawingSecondsExact } from '../timing';

function parseArgs(argv: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith('--')) continue;
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (!next || next.startsWith('--')) {
            out[key] = 'true';
        } else {
            out[key] = next;
            i++;
        }
    }
    return out;
}

function makeComparisonSheet(
    srcData: Uint8ClampedArray,
    srcW: number,
    srcH: number,
    previewRgba: Uint8ClampedArray,
    outW: number,
    outH: number,
): { width: number; height: number; rgba: Uint8ClampedArray } {
    const gap = 16;
    const totalW = outW * 2 + gap;
    const rgba = new Uint8ClampedArray(totalW * outH * 4);
    rgba.fill(245);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

    // Nearest/bilinear scale source into left panel (composited over white).
    for (let y = 0; y < outH; y++) {
        const sy = Math.min(srcH - 1, Math.floor((y * srcH) / outH));
        for (let x = 0; x < outW; x++) {
            const sx = Math.min(srcW - 1, Math.floor((x * srcW) / outW));
            const si = (sy * srcW + sx) * 4;
            const a = srcData[si + 3] / 255;
            const di = (y * totalW + x) * 4;
            rgba[di] = Math.round(srcData[si] * a + 255 * (1 - a));
            rgba[di + 1] = Math.round(srcData[si + 1] * a + 255 * (1 - a));
            rgba[di + 2] = Math.round(srcData[si + 2] * a + 255 * (1 - a));
            rgba[di + 3] = 255;
        }
        // Copy physical preview into right panel.
        for (let x = 0; x < outW; x++) {
            const pi = (y * outW + x) * 4;
            const di = (y * totalW + (outW + gap + x)) * 4;
            rgba[di] = previewRgba[pi];
            rgba[di + 1] = previewRgba[pi + 1];
            rgba[di + 2] = previewRgba[pi + 2];
            rgba[di + 3] = 255;
        }
    }
    return { width: totalW, height: outH, rgba };
}

export function runCli(argv: string[] = process.argv.slice(2)) {
    const args = parseArgs(argv);
    if (args.help || !args.image) {
        console.log([
            'Mural Zig-Zag Headless Optimizer & Previewer',
            'Usage:',
            '  --image <png>           Input 8-bit PNG image (required)',
            '  --width-mm <mm>         Drawing width in mm (default 600)',
            '  --height-mm <mm>        Drawing height in mm (defaults from image aspect)',
            '  --pen-style <style>     fine | ballpoint | marker | chisel (default inferred)',
            '  --pen-width <mm>        Tip width in mm (default 1.5)',
            '  --minor-width <mm>      Chisel narrow width in mm',
            '  --nib-angle <deg>       Chisel mounted angle in degrees',
            '  --surface <kind>        smooth | paper | wall (default paper)',
            '  --time-limit-min <min>  Drawing time limit in minutes (default 60)',
            '  --max-kb <kb>           ESP32 command byte budget in KB (default 2400)',
            '  --top-distance <mm>     Mural top nail spacing in mm (default 1200)',
            '  --speed <steps/s>       Mural drawing speed (default 2000)',
            '  --distance-m <m>        Viewing distance in meters (auto from diagonal)',
            '  --mode <mode>           optimize (default) | render',
            '  --override <json>       JSON overrides / locked params',
            '  --out-dir <dir>         Output directory (default ./zigzag-out)',
        ].join('\n'));
        process.exit(args.help ? 0 : 1);
    }

    const imgBuf = fs.readFileSync(args.image);
    const decoded = decodePngRgba(imgBuf);
    const imageData = {
        data: decoded.data,
        width: decoded.width,
        height: decoded.height,
        colorSpace: 'srgb',
    } as ImageData;

    const parsePosNumber = (raw: string | undefined, fallback: number, name: string): number => {
        if (raw === undefined) return fallback;
        const v = Number(raw);
        if (!Number.isFinite(v) || v <= 0) {
            throw new Error(`Invalid --${name}: expected positive finite number, got "${raw}"`);
        }
        return v;
    };
    const parseFiniteNumber = (raw: string | undefined, fallback: number, name: string): number => {
        if (raw === undefined) return fallback;
        const v = Number(raw);
        if (!Number.isFinite(v)) {
            throw new Error(`Invalid --${name}: expected finite number, got "${raw}"`);
        }
        return v;
    };

    const widthMm = parsePosNumber(args['width-mm'], 600, 'width-mm');
    const heightMm = parsePosNumber(args['height-mm'], Math.round((widthMm * decoded.height) / decoded.width), 'height-mm');
    const penWidth = parsePosNumber(args['pen-width'], 1.5, 'pen-width');
    const penSpec = normalizePenSpec({
        style: args['pen-style'] as PenStyle | undefined,
        tipWidthMm: penWidth,
        minorWidthMm: args['minor-width'] !== undefined ? parsePosNumber(args['minor-width'], 1.0, 'minor-width') : undefined,
        nibAngleDeg: args['nib-angle'] !== undefined ? parseFiniteNumber(args['nib-angle'], 35, 'nib-angle') : undefined,
        surface: (args.surface as SurfaceAbsorbency | undefined) ?? 'paper',
    }, penWidth);
    const physics = resolvePenPhysics(penSpec);

    const topDistance = parsePosNumber(args['top-distance'], Math.max(1000, Math.round(widthMm / 0.6)), 'top-distance');
    const drawSpeed = parsePosNumber(args.speed, 2000, 'speed');
    const homeX = parseFiniteNumber(args['home-x'], widthMm / 2, 'home-x');
    const homeY = parseFiniteNumber(args['home-y'], 350, 'home-y');
    const rawTimeLimit = args['time-limit-min'];
    const timeLimitSec =
        rawTimeLimit !== undefined && (rawTimeLimit.toLowerCase() === 'unlimited' || rawTimeLimit === '0')
            ? null
            : parsePosNumber(rawTimeLimit, 60, 'time-limit-min') * 60;
    const maxBytes = parsePosNumber(args['max-kb'], 2400, 'max-kb') * 1024;
    const viewingDistanceM = args['distance-m'] !== undefined
        ? parsePosNumber(args['distance-m'], defaultViewingDistanceM(widthMm, heightMm), 'distance-m')
        : defaultViewingDistanceM(widthMm, heightMm);
    const overrides: Partial<OptimizedZigZagParams> = args.override ? JSON.parse(args.override) : {};
    const outDir = args['out-dir'] ?? './zigzag-out';
    fs.mkdirSync(outDir, { recursive: true });

    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm };
    const machine = { topDistance, drawSpeed, pusherPen: true };
    const t0 = Date.now();

    let bestParams: OptimizedZigZagParams;
    let commands: string[];
    let seconds: number;
    let score;
    let metaExtra: Record<string, unknown> = {};

    if (args.mode === 'render') {
        const source = createLinearSourceField(imageData, widthMm, heightMm);
        const s = overrides.lineSpacing ?? Math.max(2.5, Math.round(physics.effectiveWidthMm * 3.5 * 2) / 2);
        const ampRatio = overrides.maxAmplitudeRatio ?? 0.5;
        bestParams = {
            lineSpacing: s,
            amplitude: s * ampRatio,
            maxAmplitudeRatio: ampRatio,
            minPitchScale: overrides.minPitchScale ?? 1.05,
            modulation: overrides.modulation ?? 'hybrid',
            matchTones: overrides.matchTones ?? true,
            angle: overrides.angle ?? 0,
            continuousPath: overrides.continuousPath ?? true,
            liftOnBackground: overrides.liftOnBackground ?? true,
            whiteLiftThreshold: overrides.whiteLiftThreshold ?? 0.05,
            brightness: overrides.brightness ?? 0,
            contrast: overrides.contrast ?? 0,
            blackPoint: overrides.blackPoint ?? source.suggestedBlackPoint,
            whitePoint: overrides.whitePoint ?? source.suggestedWhitePoint,
            gamma: overrides.gamma ?? 1.0,
            detailBoost: overrides.detailBoost ?? 0.15,
        };
        const gen = generateZigZagCommands(source, physics, {
            widthMm,
            heightMm,
            homeX,
            homeY,
            ...bestParams,
            blackPoint: bestParams.blackPoint / 100,
            whitePoint: bestParams.whitePoint / 100,
            maxBytes,
            bounds,
        });
        commands = gen.commands;
        seconds = measureDrawingSecondsExact(commands, machine);
        score = evaluatePrintScore(commands, source, physics, { bounds, viewingDistanceM, maxGridPx: 720 });
        metaExtra = { distanceMm: gen.distance, drawDistanceMm: gen.drawDistance, penLiftCount: gen.penLiftCount, commandBytes: gen.commandBytes };
    } else {
        const res = optimizeRasterZigZag({
            imageData,
            widthMm,
            heightMm,
            homeX,
            homeY,
            bounds,
            penSpec,
            penWidthMm: penSpec.tipWidthMm,
            machine,
            timeLimitSec,
            maxBytes,
            viewingDistanceM,
            lockedParams: overrides,
        });
        bestParams = res.bestParams;
        commands = res.generated.commands;
        seconds = res.seconds;
        score = res.score;
        metaExtra = {
            distanceMm: res.generated.distance,
            drawDistanceMm: res.generated.drawDistance,
            penLiftCount: res.generated.penLiftCount,
            commandBytes: res.generated.commandBytes,
            withinTimeLimit: res.withinTimeLimit,
            withinByteLimit: res.withinByteLimit,
            limitedByBudget: res.limitedByBudget,
            evaluations: res.evaluations,
            estimatedMinPossibleSec: res.estimatedMinPossibleSec,
            alternatives: res.alternatives,
        };
    }

    // Write commands & visual inspection artifacts.
    fs.writeFileSync(path.join(outDir, 'commands.txt'), commands.join('\n'), 'utf8');

    const parsed = parseCommandStrokes(commands);
    const previewMaxDim = 960;
    const scale = previewMaxDim / Math.max(widthMm, heightMm);
    const outW = Math.max(64, Math.round(widthMm * scale));
    const outH = Math.max(64, Math.round(heightMm * scale));

    const wallPreview = renderCommandPreview(parsed, widthMm, heightMm, physics, {
        outWidth: outW,
        outHeight: outH,
        mode: 'wall',
        viewingDistanceM,
    });
    fs.writeFileSync(path.join(outDir, 'preview-wall.png'), encodePngRgba(wallPreview.width, wallPreview.height, wallPreview.rgba));

    const soakPreview = renderCommandPreview(parsed, widthMm, heightMm, physics, {
        outWidth: outW,
        outHeight: outH,
        mode: 'soak',
    });
    fs.writeFileSync(path.join(outDir, 'soak-map.png'), encodePngRgba(soakPreview.width, soakPreview.height, soakPreview.rgba));

    // 1:1 close-up crop centered on canvas (60x60 mm window at 10 px/mm).
    const cropMm = Math.min(80, widthMm * 0.4, heightMm * 0.4);
    const closeup = renderCommandPreview(parsed, widthMm, heightMm, physics, {
        outWidth: 640,
        outHeight: 640,
        mode: 'actual',
        viewport: {
            left: (widthMm - cropMm) * 0.5,
            top: (heightMm - cropMm) * 0.5,
            width: cropMm,
            height: cropMm,
        },
    });
    fs.writeFileSync(path.join(outDir, 'preview-closeup.png'), encodePngRgba(closeup.width, closeup.height, closeup.rgba));

    const comp = makeComparisonSheet(decoded.data, decoded.width, decoded.height, wallPreview.rgba, wallPreview.width, wallPreview.height);
    fs.writeFileSync(path.join(outDir, 'comparison.png'), encodePngRgba(comp.width, comp.height, comp.rgba));

    const report = {
        elapsedMs: Date.now() - t0,
        penSpec,
        widthMm,
        heightMm,
        viewingDistanceM,
        seconds: Number(seconds.toFixed(1)),
        params: bestParams,
        score,
        ...metaExtra,
    };
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
}

const invokedDirectly =
    typeof process !== 'undefined' &&
    Array.isArray(process.argv) &&
    process.argv.slice(1).some((a) => typeof a === 'string' && /optimizeZigZag\.(ts|js|mjs|cjs)$/.test(a));

if (invokedDirectly) {
    runCli(process.argv.slice(2));
}

import { describe, expect, it } from 'vitest';
import {
    createBlankPixelChecker,
    parseSvgSegments,
    PathSegment,
    splitBridgeJumps,
    strokesToFiniteCurveCommands,
} from './finiteCurve';
import { Point } from './strokes';

function makeLineSegments(points: Point[]): PathSegment[] {
    const segs: PathSegment[] = [];
    for (let i = 1; i < points.length; i++) {
        segs.push({ from: points[i - 1], to: points[i], points: [points[i]] });
    }
    return segs;
}

function makeChain(startX: number, startY: number, count: number, step = 10): Point[] {
    const pts: Point[] = [];
    for (let i = 0; i <= count; i++) {
        pts.push({ x: startX + i * step, y: startY + (i % 2) * step });
    }
    return pts;
}

function makeImageData(
    width: number,
    height: number,
    pixel: (x: number, y: number) => [number, number, number, number],
) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = pixel(x, y);
            const off = (y * width + x) * 4;
            data[off] = r;
            data[off + 1] = g;
            data[off + 2] = b;
            data[off + 3] = a;
        }
    }
    return { width, height, data };
}

describe('parseSvgSegments', () => {
    it('preserves anchor boundaries for cubic and line segments', () => {
        const svg = `<svg><path d='M 10 20 C 12,20 18,20 20,20 22,20 28,20 30,20' /></svg>`;
        const segs = parseSvgSegments(svg);
        expect(segs).toHaveLength(2);
        expect(segs[0].from).toEqual({ x: 10, y: 20 });
        expect(segs[0].to).toEqual({ x: 20, y: 20 });
        expect(segs[0].points).toHaveLength(10);
        expect(segs[1].from).toEqual({ x: 20, y: 20 });
        expect(segs[1].to).toEqual({ x: 30, y: 20 });
    });
});

describe('splitBridgeJumps', () => {
    it('drops a leading stray-speck diagonal bridge at the start of the path', () => {
        const main = makeChain(400, 400, 30, 10);
        const segs = makeLineSegments([{ x: 37, y: 37 }, ...main]);
        const strokes = splitBridgeJumps(segs, () => true);

        expect(strokes).toHaveLength(1);
        expect(strokes[0][0]).toEqual(main[0]);
        expect(strokes[0][strokes[0].length - 1]).toEqual(main[main.length - 1]);
    });

    it('drops a trailing stray-speck bridge at the end of the path', () => {
        const main = makeChain(200, 200, 30, 10);
        const segs = makeLineSegments([...main, { x: 800, y: 50 }]);
        const strokes = splitBridgeJumps(segs, () => true);

        expect(strokes).toHaveLength(1);
        expect(strokes[0][0]).toEqual(main[0]);
        expect(strokes[0][strokes[0].length - 1]).toEqual(main[main.length - 1]);
    });

    it('drops a tiny 2-segment isolated speck island when a main subject exists', () => {
        const main = makeChain(400, 400, 30, 10);
        const tinySpeck: Point[] = [{ x: 30, y: 30 }, { x: 38, y: 32 }, { x: 35, y: 38 }];
        const segs = makeLineSegments([...tinySpeck, ...main]);
        const strokes = splitBridgeJumps(segs, () => true);

        expect(strokes).toHaveLength(1);
        expect(strokes[0][0]).toEqual(main[0]);
    });

    it('splits two real disconnected regions across blank background into separate strokes', () => {
        const left = makeChain(50, 200, 25, 10);
        const right = makeChain(600, 200, 25, 10);
        const segs = makeLineSegments([...left, ...right]);
        const strokes = splitBridgeJumps(segs, (x) => x > 310 && x < 590);

        expect(strokes).toHaveLength(2);
        expect(strokes[0][0]).toEqual(left[0]);
        expect(strokes[0][strokes[0].length - 1]).toEqual(left[left.length - 1]);
        expect(strokes[1][0]).toEqual(right[0]);
        expect(strokes[1][strokes[1].length - 1]).toEqual(right[right.length - 1]);

        const cmds = strokesToFiniteCurveCommands(strokes, 0, 0);
        expect(cmds.filter(c => c === 'p1')).toHaveLength(2);
        expect(cmds.filter(c => c === 'p0')).toHaveLength(3);
    });

    it('does not split a ~100px segment that stays over ink', () => {
        const a = makeChain(100, 100, 25, 10);
        const last = a[a.length - 1];
        const b = makeChain(last.x, last.y + 103, 25, 10);
        const segs = makeLineSegments([...a, ...b]);
        // Image is dark everywhere -> crossesBlankBackground is false and 103 <= extremeBridgePx (150)
        const strokes = splitBridgeJumps(segs, () => false);

        expect(strokes).toHaveLength(1);
        expect(strokes[0][0]).toEqual(a[0]);
        expect(strokes[0][strokes[0].length - 1]).toEqual(b[b.length - 1]);
    });

    it('treats semi-transparent off-white background as blank even when whiteCutoff is 254', () => {
        // Matches tower3_source.png's rgba(250, 248, 246, 111) background (composited gray ~252)
        const img = makeImageData(100, 100, (x) => (x < 30 ? [40, 40, 40, 255] : [250, 248, 246, 111]));
        const isBlank = createBlankPixelChecker(img, 1000, 1000, 254, false);
        expect(isBlank(100, 500)).toBe(false);
        expect(isBlank(600, 500)).toBe(true);
    });

    it('handles invert=true when checking blank background', () => {
        // Dark background becomes bright (>240) when inverted
        const img = makeImageData(100, 100, (x) => (x < 50 ? [255, 255, 255, 255] : [5, 5, 5, 255]));
        const isBlank = createBlankPixelChecker(img, 1000, 1000, 240, true);
        expect(isBlank(250, 500)).toBe(false);
        expect(isBlank(750, 500)).toBe(true);
    });

    it('joins consecutive strokes without a pen lift when their endpoints meet within 0.5mm', () => {
        const cmds = strokesToFiniteCurveCommands(
            [
                [{ x: 10, y: 10 }, { x: 20, y: 10 }],
                [{ x: 20.3, y: 10 }, { x: 30, y: 10 }],
            ],
            0,
            0,
        );
        expect(cmds.filter(c => c === 'p1')).toHaveLength(1);
        expect(cmds[cmds.length - 1]).toBe('p0');
    });
});

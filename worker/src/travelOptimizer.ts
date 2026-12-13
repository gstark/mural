// Global pen-up travel optimizer for oriented plotter paths / strokes.
// Minimizes total pen-up traversal (including start-from-home and return-to-home) and,
// when a `canJoin` predicate is provided, jointly minimizes pen lifts via:
//   1. Optional shortest-edge multi-fragment pre-chaining of pen-down joinable strokes
//   2. Spatial-grid nearest-neighbor tour construction
//   3. Single-element orientation flips
//   4. Global spatial-candidate 2-opt (reversing oriented sub-tours across the whole canvas)
//   5. Global spatial-candidate Or-opt (relocating 1-, 2-, and 3-element blocks)

export interface TravelPt {
    x: number;
    y: number;
}

export interface OrientedItem {
    sx: number;
    sy: number;
    ex: number;
    ey: number;
    /** Closed loops have identical start/end and need not be reversed on flip. */
    closed?: boolean;
}

export interface OptimizeOrderOptions {
    /** Include the return-to-home jump in the objective (true for Mural, which always returns home). */
    returnToHome?: boolean;
    /** Optional pen-down join test between two endpoints within `maxJoinDist`. */
    canJoin?: (a: TravelPt, b: TravelPt) => boolean;
    maxJoinDist?: number;
    /** Equivalent travel distance penalty [mm] for a pen lift when `canJoin` is provided. */
    liftPenaltyMm?: number;
    /** Number of spatially nearest endpoint neighbors to inspect per slot in 2-opt / Or-opt. */
    candidateK?: number;
    /** Max outer improvement rounds (flip + 2-opt + Or-opt). */
    maxRounds?: number;
}

export interface OrderedResult {
    /** Original index of each item in the optimized order. */
    order: Int32Array;
    /** 1 if the item at slot k should be traversed reversed (end -> start), else 0. */
    flipped: Uint8Array;
}

/**
 * Spatial hash grid over 2*n endpoints (start = 2*id, end = 2*id + 1) for fast O(1) amortized
 * k-nearest-neighbor queries across the entire canvas.
 */
class EndpointGrid {
    private readonly invCell: number;
    private readonly minX: number;
    private readonly minY: number;
    private readonly nx: number;
    private readonly ny: number;
    private readonly head: Int32Array;
    private readonly next: Int32Array;
    private readonly px: Float64Array;
    private readonly py: Float64Array;

    constructor(px: Float64Array, py: Float64Array, count: number) {
        this.px = px;
        this.py = py;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i < count; i++) {
            const x = px[i], y = py[i];
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        }
        const span = Math.max(maxX - minX, maxY - minY, 1);
        // Target ~4-8 endpoints per cell for tight ring searches.
        const targetCellsPerAxis = Math.max(4, Math.min(128, Math.ceil(Math.sqrt(count / 4))));
        const cell = span / targetCellsPerAxis;
        this.invCell = 1 / cell;
        this.minX = minX;
        this.minY = minY;
        this.nx = Math.ceil((maxX - minX) * this.invCell) + 1;
        this.ny = Math.ceil((maxY - minY) * this.invCell) + 1;
        this.head = new Int32Array(this.nx * this.ny);
        this.head.fill(-1);
        this.next = new Int32Array(count);

        for (let i = 0; i < count; i++) {
            const cx = Math.max(0, Math.min(this.nx - 1, Math.floor((px[i] - minX) * this.invCell)));
            const cy = Math.max(0, Math.min(this.ny - 1, Math.floor((py[i] - minY) * this.invCell)));
            const cellIdx = cy * this.nx + cx;
            this.next[i] = this.head[cellIdx];
            this.head[cellIdx] = i;
        }
    }

    /** Returns up to `k` nearest endpoint IDs (excluding `skipItem` if >= 0). */
    kNearest(qx: number, qy: number, k: number, skipItem = -1): Int32Array {
        const bestId = new Int32Array(k);
        const bestD2 = new Float64Array(k);
        let found = 0;
        let worstIdx = 0;
        let worstD2 = Infinity;

        const qcx = Math.max(0, Math.min(this.nx - 1, Math.floor((qx - this.minX) * this.invCell)));
        const qcy = Math.max(0, Math.min(this.ny - 1, Math.floor((qy - this.minY) * this.invCell)));
        const maxRing = Math.max(qcx, this.nx - 1 - qcx, qcy, this.ny - 1 - qcy);
        const cellSize = 1 / this.invCell;

        for (let ring = 0; ring <= maxRing; ring++) {
            if (ring > 0 && found === k) {
                const rPrev = ring - 1;
                const boxL = this.minX + (qcx - rPrev) * cellSize;
                const boxR = this.minX + (qcx + rPrev + 1) * cellSize;
                const boxT = this.minY + (qcy - rPrev) * cellSize;
                const boxB = this.minY + (qcy + rPrev + 1) * cellSize;
                const minD = Math.max(0, Math.min(qx - boxL, boxR - qx, qy - boxT, boxB - qy));
                if (minD * minD >= worstD2) break;
            }

            const y0 = Math.max(0, qcy - ring);
            const y1 = Math.min(this.ny - 1, qcy + ring);
            const x0 = Math.max(0, qcx - ring);
            const x1 = Math.min(this.nx - 1, qcx + ring);

            for (let cy = y0; cy <= y1; cy++) {
                const row = cy * this.nx;
                const onYBorder = cy === qcy - ring || cy === qcy + ring;
                for (let cx = x0; cx <= x1; cx++) {
                    if (!onYBorder && cx !== qcx - ring && cx !== qcx + ring) continue;
                    let idx = this.head[row + cx];
                    while (idx !== -1) {
                        if ((idx >> 1) !== skipItem) {
                            const dx = this.px[idx] - qx;
                            const dy = this.py[idx] - qy;
                            const d2 = dx * dx + dy * dy;
                            if (found < k) {
                                bestId[found] = idx;
                                bestD2[found] = d2;
                                found++;
                                if (found === k) {
                                    worstIdx = 0;
                                    worstD2 = bestD2[0];
                                    for (let w = 1; w < k; w++) {
                                        if (bestD2[w] > worstD2) {
                                            worstD2 = bestD2[w];
                                            worstIdx = w;
                                        }
                                    }
                                }
                            } else if (d2 < worstD2) {
                                bestId[worstIdx] = idx;
                                bestD2[worstIdx] = d2;
                                worstIdx = 0;
                                worstD2 = bestD2[0];
                                for (let w = 1; w < k; w++) {
                                    if (bestD2[w] > worstD2) {
                                        worstD2 = bestD2[w];
                                        worstIdx = w;
                                    }
                                }
                            }
                        }
                        idx = this.next[idx];
                    }
                }
            }
        }

        // Sort ascending by distance.
        const out = bestId.subarray(0, found);
        const d2s = bestD2.subarray(0, found);
        for (let i = 1; i < found; i++) {
            const id = out[i];
            const d2 = d2s[i];
            let j = i - 1;
            while (j >= 0 && d2s[j] > d2) {
                out[j + 1] = out[j];
                d2s[j + 1] = d2s[j];
                j--;
            }
            out[j + 1] = id;
            d2s[j + 1] = d2;
        }
        return out;
    }

    /** Calls `cb(endpointId, d2)` for every endpoint within Euclidean radius `radius`. */
    forEachWithin(qx: number, qy: number, radius: number, cb: (endpointId: number, d2: number) => void) {
        const r2 = radius * radius;
        const rCells = Math.ceil(radius * this.invCell);
        const qcx = Math.floor((qx - this.minX) * this.invCell);
        const qcy = Math.floor((qy - this.minY) * this.invCell);
        const y0 = Math.max(0, qcy - rCells);
        const y1 = Math.min(this.ny - 1, qcy + rCells);
        const x0 = Math.max(0, qcx - rCells);
        const x1 = Math.min(this.nx - 1, qcx + rCells);

        for (let cy = y0; cy <= y1; cy++) {
            const row = cy * this.nx;
            for (let cx = x0; cx <= x1; cx++) {
                let idx = this.head[row + cx];
                while (idx !== -1) {
                    const dx = this.px[idx] - qx;
                    const dy = this.py[idx] - qy;
                    const d2 = dx * dx + dy * dy;
                    if (d2 <= r2) cb(idx, d2);
                    idx = this.next[idx];
                }
            }
        }
    }
}

/**
 * Optimizes traversal order & orientation of oriented items to minimize pen-up travel distance
 * (and pen lifts when `canJoin` is provided).
 */
export function optimizeOrientedOrder(
    items: OrientedItem[],
    homeX: number,
    homeY: number,
    options?: OptimizeOrderOptions,
): OrderedResult {
    const n = items.length;
    if (n === 0) {
        return { order: new Int32Array(0), flipped: new Uint8Array(0) };
    }
    if (n === 1) {
        const it = items[0];
        const dFwd = Math.hypot(it.sx - homeX, it.sy - homeY) + (options?.returnToHome !== false ? Math.hypot(it.ex - homeX, it.ey - homeY) : 0);
        const dRev = Math.hypot(it.ex - homeX, it.ey - homeY) + (options?.returnToHome !== false ? Math.hypot(it.sx - homeX, it.sy - homeY) : 0);
        const flipped = new Uint8Array(1);
        flipped[0] = !it.closed && dRev + 1e-6 < dFwd ? 1 : 0;
        const order = new Int32Array(1);
        order[0] = 0;
        return { order, flipped };
    }

    const returnToHome = options?.returnToHome ?? true;
    const canJoin = options?.canJoin;
    const maxJoinDist = options?.maxJoinDist ?? 0;
    const maxJoinD2 = maxJoinDist * maxJoinDist;
    const liftPenalty = canJoin && maxJoinDist > 0 ? (options?.liftPenaltyMm ?? 28) : 0;
    const candidateK = Math.min(n * 2, options?.candidateK ?? 24);
    const maxRounds = options?.maxRounds ?? 18;

    // Flat original endpoints (2*id = start, 2*id + 1 = end) for spatial indexing.
    const origPx = new Float64Array(n * 2);
    const origPy = new Float64Array(n * 2);
    const origClosed = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const it = items[i];
        origPx[i * 2] = it.sx;
        origPy[i * 2] = it.sy;
        origPx[i * 2 + 1] = it.ex;
        origPy[i * 2 + 1] = it.ey;
        origClosed[i] = it.closed ? 1 : 0;
    }

    const grid = new EndpointGrid(origPx, origPy, n * 2);

    // Precompute spatial candidate item lists for every original endpoint (start and end).
    const candOffsets = new Int32Array(n * 2 + 1);
    const candItemLists: Int32Array[] = new Array(n * 2);
    let totalCands = 0;
    for (let ep = 0; ep < n * 2; ep++) {
        const nearest = grid.kNearest(origPx[ep], origPy[ep], candidateK, ep >> 1);
        candItemLists[ep] = nearest;
        candOffsets[ep] = totalCands;
        totalCands += nearest.length;
    }
    candOffsets[n * 2] = totalCands;
    const candItems = new Int32Array(totalCands);
    for (let ep = 0; ep < n * 2; ep++) {
        const list = candItemLists[ep];
        const base = candOffsets[ep];
        for (let k = 0; k < list.length; k++) {
            candItems[base + k] = list[k] >> 1;
        }
    }

    const ptA: TravelPt = { x: 0, y: 0 };
    const ptB: TravelPt = { x: 0, y: 0 };

    const edgeCost = (ax: number, ay: number, bx: number, by: number, allowPenDownJoin: boolean): number => {
        const dx = bx - ax;
        const dy = by - ay;
        const d2 = dx * dx + dy * dy;
        const d = Math.sqrt(d2);
        if (allowPenDownJoin && liftPenalty > 0 && d2 <= maxJoinD2 && canJoin) {
            ptA.x = ax; ptA.y = ay;
            ptB.x = bx; ptB.y = by;
            if (canJoin(ptA, ptB)) return d;
        }
        return d + (allowPenDownJoin ? liftPenalty : 0);
    };

    // -----------------------------------------------------------------------
    // Phase 1: Spatial Nearest-Neighbor Construction (join-aware when enabled)
    // -----------------------------------------------------------------------
    const order = new Int32Array(n);
    const flipped = new Uint8Array(n);
    const sx = new Float64Array(n);
    const sy = new Float64Array(n);
    const ex = new Float64Array(n);
    const ey = new Float64Array(n);
    const used = new Uint8Array(n);

    let cx = homeX;
    let cy = homeY;
    let prevEp = -1;

    for (let step = 0; step < n; step++) {
        let bestCost = Infinity;
        let bestIdx = -1;
        let bestFlip = 0;
        const allowJoin = step > 0 && liftPenalty > 0;

        // First probe precomputed spatial candidates of the previous endpoint for O(K) hit.
        if (prevEp >= 0) {
            const cStart = candOffsets[prevEp];
            const cEnd = candOffsets[prevEp + 1];
            for (let c = cStart; c < cEnd; c++) {
                const i = candItems[c];
                if (used[i]) continue;
                const c0 = edgeCost(cx, cy, origPx[i * 2], origPy[i * 2], allowJoin);
                if (c0 < bestCost) {
                    bestCost = c0;
                    bestIdx = i;
                    bestFlip = 0;
                }
                if (!origClosed[i]) {
                    const c1 = edgeCost(cx, cy, origPx[i * 2 + 1], origPy[i * 2 + 1], allowJoin);
                    if (c1 < bestCost) {
                        bestCost = c1;
                        bestIdx = i;
                        bestFlip = 1;
                    }
                }
            }
        }

        // Fall back to full scan if all local spatial candidates are already visited.
        if (bestIdx === -1) {
            for (let i = 0; i < n; i++) {
                if (used[i]) continue;
                const c0 = edgeCost(cx, cy, origPx[i * 2], origPy[i * 2], allowJoin);
                if (c0 < bestCost) {
                    bestCost = c0;
                    bestIdx = i;
                    bestFlip = 0;
                }
                if (!origClosed[i]) {
                    const c1 = edgeCost(cx, cy, origPx[i * 2 + 1], origPy[i * 2 + 1], allowJoin);
                    if (c1 < bestCost) {
                        bestCost = c1;
                        bestIdx = i;
                        bestFlip = 1;
                    }
                }
            }
        }

        used[bestIdx] = 1;
        order[step] = bestIdx;
        flipped[step] = bestFlip;
        if (bestFlip) {
            sx[step] = origPx[bestIdx * 2 + 1];
            sy[step] = origPy[bestIdx * 2 + 1];
            ex[step] = origPx[bestIdx * 2];
            ey[step] = origPy[bestIdx * 2];
            prevEp = bestIdx * 2;
        } else {
            sx[step] = origPx[bestIdx * 2];
            sy[step] = origPy[bestIdx * 2];
            ex[step] = origPx[bestIdx * 2 + 1];
            ey[step] = origPy[bestIdx * 2 + 1];
            prevEp = bestIdx * 2 + 1;
        }
        cx = ex[step];
        cy = ey[step];
    }

    // Position lookup: posOf[origItem] = current slot index in [0..n-1].
    const posOf = new Int32Array(n);
    const rebuildPos = () => {
        for (let k = 0; k < n; k++) posOf[order[k]] = k;
    };
    rebuildPos();

    const EPS = 1e-4;

    // Helper: cost of boundary jump entering slot `slot` (from home if slot === 0)
    // or exiting slot `slot` (to home if slot === n - 1 and returnToHome).
    const jumpBefore = (slot: number): number => {
        if (slot === 0) return edgeCost(homeX, homeY, sx[0], sy[0], false);
        return edgeCost(ex[slot - 1], ey[slot - 1], sx[slot], sy[slot], true);
    };
    const jumpAfter = (slot: number): number => {
        if (slot === n - 1) return returnToHome ? edgeCost(ex[n - 1], ey[n - 1], homeX, homeY, false) : 0;
        return edgeCost(ex[slot], ey[slot], sx[slot + 1], sy[slot + 1], true);
    };

    const reverseSlice = (i: number, j: number) => {
        let lo = i;
        let hi = j;
        while (lo < hi) {
            const tOrd = order[lo];
            order[lo] = order[hi];
            order[hi] = tOrd;

            const tFlip = flipped[lo];
            flipped[lo] = origClosed[order[lo]] ? 0 : (flipped[hi] ^ 1);
            flipped[hi] = origClosed[order[hi]] ? 0 : (tFlip ^ 1);

            const loSx = sx[lo], loSy = sy[lo], loEx = ex[lo], loEy = ey[lo];
            sx[lo] = ex[hi]; sy[lo] = ey[hi]; ex[lo] = sx[hi]; ey[lo] = sy[hi];
            sx[hi] = loEx;   sy[hi] = loEy;   ex[hi] = loSx;   ey[hi] = loSy;

            posOf[order[lo]] = lo;
            posOf[order[hi]] = hi;
            lo++;
            hi--;
        }
        if (lo === hi && !origClosed[order[lo]]) {
            flipped[lo] ^= 1;
            const tx = sx[lo], ty = sy[lo];
            sx[lo] = ex[lo]; sy[lo] = ey[lo];
            ex[lo] = tx;     ey[lo] = ty;
        }
    };

    // Relocate block [i .. i+len-1] (optionally reversed) so it sits right after `targetSlot`
    // (targetSlot === -1 means insert at the very beginning, slot 0).
    const tmpOrd = new Int32Array(3);
    const tmpFlip = new Uint8Array(3);
    const tmpSx = new Float64Array(3);
    const tmpSy = new Float64Array(3);
    const tmpEx = new Float64Array(3);
    const tmpEy = new Float64Array(3);

    const relocateBlock = (i: number, len: number, targetSlot: number, revBlock: boolean) => {
        for (let k = 0; k < len; k++) {
            const src = revBlock ? i + len - 1 - k : i + k;
            const item = order[src];
            tmpOrd[k] = item;
            if (revBlock && !origClosed[item]) {
                tmpFlip[k] = flipped[src] ^ 1;
                tmpSx[k] = ex[src]; tmpSy[k] = ey[src];
                tmpEx[k] = sx[src]; tmpEy[k] = sy[src];
            } else {
                tmpFlip[k] = flipped[src];
                tmpSx[k] = sx[src]; tmpSy[k] = sy[src];
                tmpEx[k] = ex[src]; tmpEy[k] = ey[src];
            }
        }

        let insertAt: number;
        if (targetSlot < i) {
            insertAt = targetSlot + 1;
            // Shift [insertAt .. i-1] right by `len`.
            for (let p = i - 1; p >= insertAt; p--) {
                const dst = p + len;
                order[dst] = order[p];
                flipped[dst] = flipped[p];
                sx[dst] = sx[p]; sy[dst] = sy[p];
                ex[dst] = ex[p]; ey[dst] = ey[p];
                posOf[order[dst]] = dst;
            }
        } else {
            insertAt = targetSlot - len + 1;
            // Shift [i+len .. targetSlot] left by `len`.
            for (let p = i + len; p <= targetSlot; p++) {
                const dst = p - len;
                order[dst] = order[p];
                flipped[dst] = flipped[p];
                sx[dst] = sx[p]; sy[dst] = sy[p];
                ex[dst] = ex[p]; ey[dst] = ey[p];
                posOf[order[dst]] = dst;
            }
        }

        for (let k = 0; k < len; k++) {
            const dst = insertAt + k;
            order[dst] = tmpOrd[k];
            flipped[dst] = tmpFlip[k];
            sx[dst] = tmpSx[k]; sy[dst] = tmpSy[k];
            ex[dst] = tmpEx[k]; ey[dst] = tmpEy[k];
            posOf[order[dst]] = dst;
        }
    };

    // Helper: original endpoint index currently acting as start/end of slot `s`.
    const startEpOfSlot = (s: number) => order[s] * 2 + (flipped[s] ? 1 : 0);
    const endEpOfSlot = (s: number) => order[s] * 2 + (flipped[s] ? 0 : 1);

    // -----------------------------------------------------------------------
    // Phase 2: Iterative Flip + Spatial 2-opt + Spatial Or-opt (L = 1, 2, 3)
    // -----------------------------------------------------------------------
    const seenMark = new Int32Array(n);
    let markToken = 1;

    for (let round = 0; round < maxRounds; round++) {
        let improved = false;

        // 2a. Single-item orientation flips.
        for (let i = 0; i < n; i++) {
            if (origClosed[order[i]]) continue;
            const prevX = i === 0 ? homeX : ex[i - 1];
            const prevY = i === 0 ? homeY : ey[i - 1];
            const hasNext = i < n - 1;
            const nextX = hasNext ? sx[i + 1] : homeX;
            const nextY = hasNext ? sy[i + 1] : homeY;
            const useEnd = hasNext || returnToHome;

            const oldCost = edgeCost(prevX, prevY, sx[i], sy[i], i > 0)
                + (useEnd ? edgeCost(ex[i], ey[i], nextX, nextY, hasNext) : 0);
            const newCost = edgeCost(prevX, prevY, ex[i], ey[i], i > 0)
                + (useEnd ? edgeCost(sx[i], sy[i], nextX, nextY, hasNext) : 0);
            if (newCost + EPS < oldCost) {
                reverseSlice(i, i);
                improved = true;
            }
        }

        // 2b. Global spatial-candidate 2-opt.
        // Reversing [i..j] replaces edge before i and edge after j with:
        //   (prev(i) -> end(j)) and (start(i) -> next(j)).
        // Good candidates for j are items whose end is spatially close to prev(i),
        // OR items whose successor next(j) is spatially close to start(i).
        for (let i = 0; i < n; i++) {
            const prevX = i === 0 ? homeX : ex[i - 1];
            const prevY = i === 0 ? homeY : ey[i - 1];
            const siX = sx[i], siY = sy[i];
            const oldPrev = edgeCost(prevX, prevY, siX, siY, i > 0);
            // Skip tiny/zero-cost joins unless we want to explore globally; still check if oldPrev > 0.1.
            if (oldPrev <= 0.1) continue;

            let bestJ = -1;
            let bestGain = EPS;

            const tryJ = (j: number) => {
                if (j < i || j >= n) return;
                if (seenMark[j] === markToken) return;
                seenMark[j] = markToken;
                const ejX = ex[j], ejY = ey[j];
                const hasNext = j < n - 1;
                const useEnd = hasNext || returnToHome;
                const nextX = hasNext ? sx[j + 1] : homeX;
                const nextY = hasNext ? sy[j + 1] : homeY;

                const oldNext = useEnd ? edgeCost(ejX, ejY, nextX, nextY, hasNext) : 0;
                const newPrev = edgeCost(prevX, prevY, ejX, ejY, i > 0);
                const newNext = useEnd ? edgeCost(siX, siY, nextX, nextY, hasNext) : 0;
                const gain = (oldPrev + oldNext) - (newPrev + newNext);
                if (gain > bestGain) {
                    bestGain = gain;
                    bestJ = j;
                }
            };

            markToken++;
            // Candidates near prev(i) -> check their slot as j.
            if (i > 0) {
                const ep = endEpOfSlot(i - 1);
                for (let c = candOffsets[ep]; c < candOffsets[ep + 1]; c++) {
                    tryJ(posOf[candItems[c]]);
                }
            }
            // Candidates near start(i) -> check slot - 1 as j (so next(j) is near start(i)).
            const sEp = startEpOfSlot(i);
            for (let c = candOffsets[sEp]; c < candOffsets[sEp + 1]; c++) {
                tryJ(posOf[candItems[c]] - 1);
            }
            // Always test reversing all the way to the end (optimizes return-to-home!).
            tryJ(n - 1);

            if (bestJ >= i) {
                reverseSlice(i, bestJ);
                improved = true;
            }
        }

        // 2c. Global spatial-candidate Or-opt (relocate blocks of length 1, 2, and 3).
        for (let blockLen = 1; blockLen <= 3; blockLen++) {
            if (n <= blockLen + 1) continue;
            for (let i = 0; i <= n - blockLen; i++) {
                const j = i + blockLen - 1;
                const cBefore = jumpBefore(i);
                const cAfter = jumpAfter(j);
                // If both ends of this block are already tight pen-down joins, don't rip it out.
                if (cBefore + cAfter <= 1.0) continue;

                // Cost of closing the gap left when removing [i..j].
                const prevX = i === 0 ? homeX : ex[i - 1];
                const prevY = i === 0 ? homeY : ey[i - 1];
                const hasNext = j < n - 1;
                const nextX = hasNext ? sx[j + 1] : homeX;
                const nextY = hasNext ? sy[j + 1] : homeY;
                const gapClosed = (hasNext || returnToHome)
                    ? edgeCost(prevX, prevY, nextX, nextY, i > 0 && hasNext)
                    : 0;
                const removeSaving = (cBefore + cAfter) - gapClosed;
                if (removeSaving <= EPS) continue;

                const blkSx = sx[i], blkSy = sy[i];
                const blkEx = ex[j], blkEy = ey[j];

                let bestTarget = -2;
                let bestRev = false;
                let bestGain = EPS;

                const tryInsertAfter = (t: number) => {
                    // Inserting right after slot `t` (-1 means before slot 0).
                    // Skip no-op positions adjacent to [i..j].
                    if (t >= i - 1 && t <= j) return;
                    if (t < -1 || t >= n) return;
                    const markKey = t + 1;
                    if (markKey < n && seenMark[markKey] === markToken) return;
                    if (markKey < n) seenMark[markKey] = markToken;

                    const tPrevX = t === -1 ? homeX : ex[t];
                    const tPrevY = t === -1 ? homeY : ey[t];
                    const tHasNext = t < n - 1;
                    const tNextX = tHasNext ? sx[t + 1] : homeX;
                    const tNextY = tHasNext ? sy[t + 1] : homeY;
                    const tUseEnd = tHasNext || returnToHome;

                    const oldEdge = tUseEnd
                        ? edgeCost(tPrevX, tPrevY, tNextX, tNextY, t >= 0 && tHasNext)
                        : 0;

                    // Forward insertion: tPrev -> blkStart ... blkEnd -> tNext
                    const addFwd = edgeCost(tPrevX, tPrevY, blkSx, blkSy, t >= 0)
                        + (tUseEnd ? edgeCost(blkEx, blkEy, tNextX, tNextY, tHasNext) : 0)
                        - oldEdge;
                    const gainFwd = removeSaving - addFwd;
                    if (gainFwd > bestGain) {
                        bestGain = gainFwd;
                        bestTarget = t;
                        bestRev = false;
                    }

                    // Reversed insertion: tPrev -> blkEnd ... blkStart -> tNext
                    const addRev = edgeCost(tPrevX, tPrevY, blkEx, blkEy, t >= 0)
                        + (tUseEnd ? edgeCost(blkSx, blkSy, tNextX, tNextY, tHasNext) : 0)
                        - oldEdge;
                    const gainRev = removeSaving - addRev;
                    if (gainRev > bestGain) {
                        bestGain = gainRev;
                        bestTarget = t;
                        bestRev = true;
                    }
                };

                markToken++;
                // Check insertion near spatial neighbors of blkStart and blkEnd.
                const epS = startEpOfSlot(i);
                for (let c = candOffsets[epS]; c < candOffsets[epS + 1]; c++) {
                    const p = posOf[candItems[c]];
                    tryInsertAfter(p);
                    tryInsertAfter(p - 1);
                }
                const epE = endEpOfSlot(j);
                for (let c = candOffsets[epE]; c < candOffsets[epE + 1]; c++) {
                    const p = posOf[candItems[c]];
                    tryInsertAfter(p);
                    tryInsertAfter(p - 1);
                }
                // Also test moving to the very start or very end of the tour.
                tryInsertAfter(-1);
                tryInsertAfter(n - 1);

                if (bestTarget >= -1) {
                    relocateBlock(i, blockLen, bestTarget, bestRev);
                    improved = true;
                }
            }
        }

        if (!improved) break;
    }

    return { order, flipped };
}

/**
 * Multi-fragment shortest-edge pre-chaining of strokes that satisfy `canJoin`.
 * Merges compatible stroke endpoints greedily from shortest bridge upward (avoiding cycles),
 * maximizing pen-down continuity before global TSP tour ordering runs on the resulting chains.
 */
export function mergeJoinableStrokes<T extends TravelPt[]>(
    strokes: T[],
    canJoin: (a: TravelPt, b: TravelPt) => boolean,
    maxJoinDist: number,
): TravelPt[][][] {
    const n = strokes.length;
    if (n === 0) return [];
    if (n === 1 || !(maxJoinDist > 0)) return strokes.map((s) => [s]);

    const px = new Float64Array(n * 2);
    const py = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
        const s = strokes[i];
        px[i * 2] = s[0].x;
        py[i * 2] = s[0].y;
        px[i * 2 + 1] = s[s.length - 1].x;
        py[i * 2 + 1] = s[s.length - 1].y;
    }

    const grid = new EndpointGrid(px, py, n * 2);
    const edges: { a: number; b: number; d2: number }[] = [];
    const ptA: TravelPt = { x: 0, y: 0 };
    const ptB: TravelPt = { x: 0, y: 0 };

    for (let epA = 0; epA < n * 2; epA++) {
        ptA.x = px[epA];
        ptA.y = py[epA];
        grid.forEachWithin(ptA.x, ptA.y, maxJoinDist, (epB, d2) => {
            if (epB <= epA) return;
            if ((epA >> 1) === (epB >> 1)) return;
            ptB.x = px[epB];
            ptB.y = py[epB];
            if (canJoin(ptA, ptB)) {
                edges.push({ a: epA, b: epB, d2 });
            }
        });
    }

    edges.sort((u, v) => u.d2 - v.d2);

    // Track open chain ends: mate[ep] = connected endpoint id (-1 if still free).
    // otherEnd[ep] = the opposite free endpoint of the chain currently ending at `ep`.
    const mate = new Int32Array(n * 2).fill(-1);
    const otherEnd = new Int32Array(n * 2);
    for (let i = 0; i < n; i++) {
        otherEnd[i * 2] = i * 2 + 1;
        otherEnd[i * 2 + 1] = i * 2;
    }

    for (let e = 0; e < edges.length; e++) {
        const { a, b } = edges[e];
        if (mate[a] !== -1 || mate[b] !== -1) continue;
        // Avoid closing a cycle (a and b are opposite ends of the same chain).
        if (otherEnd[a] === b) continue;
        mate[a] = b;
        mate[b] = a;
        const farA = otherEnd[a];
        const farB = otherEnd[b];
        otherEnd[farA] = farB;
        otherEnd[farB] = farA;
    }

    // Reconstruct chains starting from each free endpoint (mate[ep] === -1).
    const visitedStroke = new Uint8Array(n);
    const chains: TravelPt[][][] = [];
    for (let ep = 0; ep < n * 2; ep++) {
        if (mate[ep] !== -1) continue;
        const strokeIdx = ep >> 1;
        if (visitedStroke[strokeIdx]) continue;

        const chain: TravelPt[][] = [];
        let curEp = ep;
        while (curEp !== -1) {
            const si = curEp >> 1;
            if (visitedStroke[si]) break;
            visitedStroke[si] = 1;
            const reversed = (curEp & 1) === 1;
            chain.push(reversed ? [...strokes[si]].reverse() : strokes[si]);
            const exitEp = curEp ^ 1;
            curEp = mate[exitEp];
        }
        chains.push(chain);
    }

    return chains;
}

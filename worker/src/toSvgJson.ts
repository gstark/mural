import paper from 'paper';
import {updateStatusFn} from './types';
import {flattenCubicAdaptive, parseCurveCommand} from './curveFit';

/** The last step of each renderer: the drawing as Paper.js JSON, for the preview of the page. */
export const RESULT_STEP = "Rendering result";
// The part of this step that makes the paths. The rest is the export, which cannot count its work.
const RESULT_PATHS_PART = 0.5;

export function renderCommandsToSvgJson(commands: string[], width: number, height: number, updateStatusFn: updateStatusFn): string {
    updateStatusFn(RESULT_STEP);
    const size = new paper.Size(width, height);
    paper.setup(size);

    const layer = paper.project.activeLayer;

    let pathPoints: paper.Point[] = [];

    let penUp = true;
    function handlePenChange(newPenUp: boolean) {
        if (penUp === newPenUp) {
            // no change in state, nothing to do
            return;
        }

        if (penUp) {
            // the pen was up, now it's down
            // discard whatever points we've accumulated while not drawing except the last one, which
            // is our starting

            penUp = false;
            if (pathPoints.length > 1) {
                pathPoints = [pathPoints[pathPoints.length - 1]];
            }
        } else {
            penUp = true;
            // then pen was down, now it's up
            // create a path out of path points we've traveled so far
            if (pathPoints.length > 1) {
                const segments = pathPoints.map(p => new paper.Segment(p));
                const path = new paper.Path(segments);
                path.fillColor = new paper.Color('transparent');
                path.strokeColor = new paper.Color('black');
                layer.addChild(path);

                pathPoints = [pathPoints[pathPoints.length - 1]];
            }
        }
    }
    
    for (const [commandIndex, command] of commands.entries()) {
        if (commandIndex % 1024 === 0) {
            updateStatusFn(RESULT_STEP, RESULT_PATHS_PART * commandIndex / commands.length);
        }
        const firstChar = command.charAt(0);
        if (firstChar === 'd') {
            console.log(`Total distance ${command.slice(1)}`);
            continue;
        } else if (firstChar === 'h') {
            console.log(`Drawing height is ${command.slice(1)}`);
            continue;
        } else if (firstChar === 'p') {
            const secondChar = command.charAt(1);
            if (secondChar === '1') {
                handlePenChange(false);
            } else if (secondChar === '0') {
                handlePenChange(true);
            }
        } else if (firstChar === 'c') {
            const curve = parseCurveCommand(command);
            if (curve) {
                const p0 = pathPoints.length > 0
                    ? { x: pathPoints[pathPoints.length - 1].x, y: pathPoints[pathPoints.length - 1].y }
                    : curve.end;
                for (const pt of flattenCubicAdaptive(p0, curve.c1, curve.c2, curve.end, 0.15)) {
                    pathPoints.push(new paper.Point(pt.x, pt.y));
                }
            }
        } else {
            const coords = command.split(' ');
            const x = parseFloat(coords[0]);
            const y = parseFloat(coords[1]);
            pathPoints.push(new paper.Point(x, y));
        }
    }

    handlePenChange(true);

    // No background here: the UI preview paints the wall color behind the ink.
    return paper.project.exportJSON({
        asString: true,
    });
}
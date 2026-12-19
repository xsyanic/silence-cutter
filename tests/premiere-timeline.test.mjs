import assert from "node:assert/strict";
import test from "node:test";
import { createPremiereTimeline } from "../js/premiere-timeline.mjs";

test("drops sub-frame source segments and keeps the remaining clips contiguous", () => {
    const sampleRate = 48000;
    const fps = 25;
    const frameSamples = (sampleRate) / fps;
    const result = createPremiereTimeline(
        [
            [0, frameSamples],
            [3 * frameSamples, 19 * frameSamples],
            [136.8 * frameSamples, 137.2 * frameSamples],
            [231 * frameSamples, 274 * frameSamples],
        ],
        sampleRate,
        fps,
    );

    assert.deepEqual(result, {
        clips: [
            { sourceStartFrame: 0, sourceEndFrame: 1, timelineStart: 0, timelineEnd: 1 },
            { sourceStartFrame: 3, sourceEndFrame: 19, timelineStart: 1, timelineEnd: 17 },
            { sourceStartFrame: 231, sourceEndFrame: 274, timelineStart: 17, timelineEnd: 60 },
        ],
        durationFrames: 60,
    });
});

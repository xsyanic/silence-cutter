export function createPremiereTimeline(keepSegments, sampleRate, fps) {
    let timelineFrame = 0;
    const clips = [];

    for (const [startSample, endSample] of keepSegments) {
        const sourceStartFrame = Math.round((startSample * fps) / sampleRate);
        const sourceEndFrame = Math.round((endSample * fps) / sampleRate);
        if (sourceEndFrame <= sourceStartFrame) continue;

        const duration = sourceEndFrame - sourceStartFrame;
        clips.push({
            sourceStartFrame,
            sourceEndFrame,
            timelineStart: timelineFrame,
            timelineEnd: timelineFrame + duration,
        });
        timelineFrame += duration;
    }

    return { clips, durationFrames: timelineFrame };
}

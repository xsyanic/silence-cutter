// ---------- WAV encoding ----------
export function encodeWav(buf) {
    const numCh = buf.numberOfChannels;
    const sr = buf.sampleRate;
    const len = buf.length;
    const bytesPerSample = 2;
    const blockAlign = numCh * bytesPerSample;
    const dataSize = len * blockAlign;
    const arrBuf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(arrBuf);

    function writeStr(offset, str) {
        for (let i = 0; i < str.length; i++)
            view.setUint8(offset + i, str.charCodeAt(i));
    }

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataSize, true);

    const channels = [];
    for (let c = 0; c < numCh; c++)
        channels.push(buf.getChannelData(c));

    let offset = 44;
    for (let i = 0; i < len; i++) {
        for (let c = 0; c < numCh; c++) {
            let sample = Math.max(
                -1,
                Math.min(1, channels[c][i]),
            );
            sample =
                sample < 0 ? sample * 0x8000 : sample * 0x7fff;
            view.setInt16(offset, sample, true);
            offset += 2;
        }
    }
    return new Blob([arrBuf], { type: "audio/wav" });
}

// ---------- MP3 encoding ----------
export async function encodeMp3(buf) {
    const numCh = buf.numberOfChannels;
    const sr = buf.sampleRate;
    const bitRate = 320;

    const supportedRates = [
        8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000,
    ];
    let targetSr = sr;
    if (!supportedRates.includes(sr)) {
        targetSr = sr > 44100 ? 44100 : 22050;
        const ratio = targetSr / sr;
        const offlineCtx = new OfflineAudioContext(
            numCh,
            Math.ceil(buf.length * ratio),
            targetSr,
        );
        const src = offlineCtx.createBufferSource();
        src.buffer = buf;
        src.connect(offlineCtx.destination);
        src.start();
        buf = await offlineCtx.startRendering();
    }

    const encoder = new window.lamejs.Mp3Encoder(numCh, targetSr, bitRate);
    const mp3Data = [];

    const channels = [];
    for (let c = 0; c < numCh; c++)
        channels.push(buf.getChannelData(c));

    const blockSize = 1152;
    const totalLen = channels[0].length;

    for (let i = 0; i < totalLen; i += blockSize) {
        const end = Math.min(i + blockSize, totalLen);
        const left = new Int16Array(end - i);
        for (let j = 0; j < end - i; j++) {
            const s = Math.max(-1, Math.min(1, channels[0][i + j]));
            left[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        let mp3buf;
        if (numCh === 1) {
            mp3buf = encoder.encodeBuffer(left);
        } else {
            const right = new Int16Array(end - i);
            for (let j = 0; j < end - i; j++) {
                const s = Math.max(-1, Math.min(1, channels[1][i + j]));
                right[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }
            mp3buf = encoder.encodeBuffer(left, right);
        }
        if (mp3buf.length > 0) mp3Data.push(mp3buf);
    }

    const flushBuf = encoder.flush();
    if (flushBuf.length > 0) mp3Data.push(flushBuf);

    return new Blob(mp3Data, { type: "audio/mp3" });
}

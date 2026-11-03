// Makes the spoken tutor follow the page's volume (system-files/dev/page-volume.js), so the
// narration bar's slider and mute control it and the card needs no volume control of its own.
//
// The voice client plays the tutor through its own AudioContext and has no volume setting. So
// while a call starts, it is given a slightly different AudioContext whose outputs pass through a
// gain stage that follows the page volume:
//   - the context's own `destination`, which the client falls back to, and
//   - the stream destination the client builds to play through an <audio> element.
// This relies on how the voice client (agents/voice/client, version pinned in tools/modules/package.json) builds
// its playback. If a newer version changes that, the volume stops taking effect: the tutor plays
// at full volume, and nothing breaks.

/**
 * @param {typeof AudioContext} Base - The browser's AudioContext.
 * @param {{ subscribe: (listener: (state: { volume: number, muted: boolean }) => void) => () => void }} volume - The page volume.
 */
export function volumeContext(Base, volume) {
    return class VolumeContext extends Base {
        constructor(...args) {
            super(...args)
            this.stopFollowing = []
            const real = this.destination
            const master = this.createGain()
            master.connect(real)
            this.follow(master)
            // Anything connected to the context's destination now goes through the gain.
            Object.defineProperty(this, "destination", { value: master, configurable: true })
        }

        createMediaStreamDestination() {
            const real = super.createMediaStreamDestination()
            const gain = this.createGain()
            gain.connect(real)
            // The voice client reads `.stream` off the destination to feed its <audio> element.
            gain.stream = real.stream
            this.follow(gain)
            return gain
        }

        /** Keeps a gain node at the page volume: set at once the first time, eased after that. */
        follow(gain) {
            let first = true
            this.stopFollowing.push(volume.subscribe((state) => {
                const level = state.muted ? 0 : state.volume
                if (first) {
                    gain.gain.value = level
                    first = false
                } else {
                    gain.gain.setTargetAtTime(level, this.currentTime, 0.015)
                }
            }))
        }

        close() {
            for (const stop of this.stopFollowing) stop()
            this.stopFollowing = []
            return super.close()
        }
    }
}

/**
 * Wraps a voice client so that its audio follows the page volume. The client builds its
 * AudioContext while a call starts, so the browser's is swapped for ours just for that call.
 * Does nothing on a page without page-volume.js.
 * @param {{ startCall: () => Promise<void> }} client - A VoiceClient.
 * @param {Window} [win] - The page's window.
 */
export function withPageVolume(client, win = window) {
    const startCall = client.startCall.bind(client)
    client.startCall = async () => {
        const Real = win.AudioContext
        const volume = win.availaVolume
        if (!volume || typeof Real !== "function") return startCall()
        win.AudioContext = volumeContext(Real, volume)
        try {
            return await startCall()
        } finally {
            win.AudioContext = Real
        }
    }
    return client
}

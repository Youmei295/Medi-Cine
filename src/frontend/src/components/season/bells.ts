/**
 * Sleigh bells (D37): one real recording of a bell strap (The Midnite Wolf, CC0), cut into
 * eight shakes and played in a trot. Nothing is downloaded before the first ride, browsers
 * keep it silent until the visitor has clicked or typed (a click during the ride is enough),
 * and the choice on/off is remembered.
 */
const KEY = 'medi-cine.bells'
const RECORDING = '/audio/sleigh-bells.mp3'
/** The long final shake. */
export const LAST_SHAKE = 7

let context: AudioContext | null = null
let volume: GainNode
let panner: StereoPannerNode
let recording: AudioBuffer | null = null
let starts: number[] = []
let beat = 0
let previous = -1
let enabled = readChoice()

function readChoice(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

/** The browser starts the sound only from a real click or key, so wait for one and then stop listening. */
function wake() {
  if (enabled) void context?.resume().catch(() => undefined)
}
function wakeOnGesture(ctx: AudioContext) {
  const listen = () => {
    const change = ctx.state === 'running' ? window.removeEventListener : window.addEventListener
    change('pointerup', wake, true)
    change('keydown', wake, true)
  }
  ctx.addEventListener('statechange', listen)
  listen()
}

/** A short outdoor echo, so the bells sit in the night instead of next to the ear. */
function echo(ctx: AudioContext): AudioNode {
  const length = Math.floor(ctx.sampleRate * 1.3)
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate)
  for (let channel = 0; channel < 2; channel++) {
    const samples = impulse.getChannelData(channel)
    for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3.4
  }
  const reverb = ctx.createConvolver()
  const level = ctx.createGain()
  reverb.buffer = impulse
  level.gain.value = 0.2
  reverb.connect(level).connect(ctx.destination)
  return reverb
}

/** Where each of the eight shakes really begins, past the silence before it. */
function findStarts(buffer: AudioBuffer): number[] {
  const samples = buffer.getChannelData(0)
  const rate = buffer.sampleRate
  return Array.from({ length: LAST_SHAKE + 1 }, (_, k) => {
    let i = Math.floor(k * 1.05 * rate)
    const end = i + rate * 0.16
    while (i < end && Math.abs(samples[i]) < 0.06) i++
    return Math.max(0, i / rate - 0.004)
  })
}

export const bells = {
  get on() {
    return enabled
  },

  /** Prepares the sound; call it from a click when possible. */
  ready() {
    if (!enabled) return
    if (!context) {
      if (!window.AudioContext) return
      context = new AudioContext()
      wakeOnGesture(context)
      volume = context.createGain()
      volume.gain.value = 0
      panner = context.createStereoPanner()
      volume.connect(panner).connect(context.destination)
      panner.connect(echo(context))
      const ctx = context
      fetch(RECORDING)
        .then((response) => response.arrayBuffer())
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => {
          starts = findStarts(buffer)
          recording = buffer
        })
        .catch(() => undefined) // No sound is fine, it is decoration.
    }
    void context.resume().catch(() => undefined)
  },

  shake(level: number, which: number) {
    if (!enabled || !recording || context?.state !== 'running') return
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = recording
    source.playbackRate.value = 0.98 + Math.random() * 0.05
    gain.gain.value = level
    source.connect(gain).connect(volume)
    source.start(0, starts[which], which === LAST_SHAKE ? 1 : 0.6)
  },

  /** Strong, light, medium, light; never the same shake twice in a row. */
  trot(level = 1) {
    const accent = [1, 0.42, 0.72, 0.42][beat++ % 4]
    const choices = (accent > 0.9 ? [0, 3, 4] : [1, 2, 5, 6]).filter((k) => k !== previous)
    previous = choices[Math.floor(Math.random() * choices.length)]
    this.shake(accent * level, previous)
  },

  /** Loudness 0 to 1 and position -1 (left) to 1 (right). */
  place(level: number, pan: number) {
    if (!context) return
    volume.gain.setTargetAtTime(level, context.currentTime, 0.08)
    panner.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, pan)), context.currentTime, 0.08)
  },

  toggle(): boolean {
    enabled = !enabled
    try {
      localStorage.setItem(KEY, enabled ? 'on' : 'off')
    } catch {
      // Storage blocked: the choice lasts until the page closes.
    }
    if (enabled) {
      this.ready()
      this.place(0.75, 0)
      window.setTimeout(() => this.shake(0.9, LAST_SHAKE), 150)
    } else {
      this.place(0, 0)
    }
    return enabled
  },
}

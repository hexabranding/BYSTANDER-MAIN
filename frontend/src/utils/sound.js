/**
 * Audio Alert Utility for Caretaker Broadcast Notifications
 *
 * Plays /notification-sound.mp3 for standard bookings and
 * /urgent-notification-sound.m4a for urgent dispatch bookings.
 * Includes debouncing, Web Audio fallback, and browser autoplay unlocking.
 */

const SOUND_CONFIG = {
  normal: {
    src: '/notification-sound.mp3',
    label: 'incoming job notification chime',
  },
  urgent: {
    src: '/urgent-notification-sound.m4a',
    label: 'urgent booking dispatch alert',
  },
}

const audioCache = {}
let lastPlayTimestamp = 0
let audioUnlocked = false

/**
 * Determine whether a booking payload represents an urgent dispatch request.
 * @param {Object} booking
 * @returns {boolean}
 */
export function isUrgentBookingPayload(booking) {
  if (!booking || typeof booking !== 'object') return false
  return Boolean(
    booking.isUrgent ||
      booking.metadata?.isUrgent ||
      String(booking.patientDetails?.specialInstructions || '')
        .toUpperCase()
        .includes('URGENT'),
  )
}

/**
 * Lazily initialize and configure the audio element for a given alert type.
 * @param {'normal'|'urgent'} type
 */
function getAudioElement(type = 'normal') {
  if (typeof window === 'undefined') return null
  const cfg = SOUND_CONFIG[type] || SOUND_CONFIG.normal
  if (!audioCache[type]) {
    try {
      const el = new Audio(cfg.src)
      el.preload = 'auto'
      el.volume = 1.0
      audioCache[type] = el
    } catch (err) {
      console.warn(`[Audio] Failed to initialize ${type} Audio element:`, err)
      audioCache[type] = null
    }
  }
  return audioCache[type]
}

/**
 * Web Audio API synthesizer fallback (runs if audio file is blocked or fails to decode).
 * @param {boolean} [urgent=false]
 */
function playSynthesizedChime(urgent = false) {
  if (typeof window === 'undefined') return
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext
    if (!AudioContextClass) return
    const ctx = new AudioContextClass()

    const playTone = (freq, startTime, duration, peakGain = 0.25) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()

      osc.type = urgent ? 'triangle' : 'sine'
      osc.frequency.setValueAtTime(freq, startTime)

      gain.gain.setValueAtTime(0, startTime)
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration)

      osc.connect(gain)
      gain.connect(ctx.destination)

      osc.start(startTime)
      osc.stop(startTime + duration)
    }

    const now = ctx.currentTime
    if (urgent) {
      // Rising urgent two-phrase dispatch triad (F#5 -> A5 -> C#6)
      const notes = [
        [739.99, 0.0, 0.25, 0.28],
        [880.0, 0.13, 0.25, 0.3],
        [1108.73, 0.26, 0.45, 0.35],
        [739.99, 0.72, 0.25, 0.28],
        [880.0, 0.85, 0.25, 0.3],
        [1108.73, 0.98, 0.65, 0.38],
      ]
      for (const [freq, offset, dur, peak] of notes) {
        playTone(freq, now + offset, dur, peak)
      }
    } else {
      // Pleasant two-tone chime (587.33 Hz [D5] -> 880.00 Hz [A5])
      playTone(587.33, now, 0.25)
      playTone(880.0, now + 0.18, 0.45)
    }

    setTimeout(() => {
      ctx.close().catch(() => {})
    }, urgent ? 2000 : 1200)
  } catch (err) {
    console.warn('[Audio] Synthesizer fallback error:', err)
  }
}

/**
 * Prime and unlock audio playback on first user gesture to comply with browser autoplay policies.
 */
export function initAudioUnlock() {
  if (typeof window === 'undefined' || audioUnlocked) return

  const unlock = () => {
    if (audioUnlocked) return
    audioUnlocked = true

    for (const type of Object.keys(SOUND_CONFIG)) {
      const audio = getAudioElement(type)
      if (audio) {
        // Keep muted and zero-volume while priming browser autoplay so reload/first-click is completely silent
        audio.muted = true
        audio.volume = 0
        audio
          .play()
          .then(() => {
            audio.pause()
            audio.currentTime = 0
            audio.muted = false
            audio.volume = 1.0
          })
          .catch(() => {
            audio.muted = false
            audio.volume = 1.0
          })
      }
    }

    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext
      if (AudioContextClass) {
        const tempCtx = new AudioContextClass()
        if (tempCtx.state === 'suspended') {
          tempCtx.resume().catch(() => {})
        }
        setTimeout(() => tempCtx.close().catch(() => {}), 800)
      }
    } catch (_) {}

    window.removeEventListener('click', unlock, true)
    window.removeEventListener('touchstart', unlock, true)
    window.removeEventListener('keydown', unlock, true)
  }

  window.addEventListener('click', unlock, true)
  window.addEventListener('touchstart', unlock, true)
  window.addEventListener('keydown', unlock, true)
}

// Auto-register unlock listeners upon module evaluation
if (typeof window !== 'undefined') {
  initAudioUnlock()
}

/**
 * Play the broadcast notification sound for incoming caretaker jobs.
 * Debounced by 1.5 seconds to avoid overlapping multiple simultaneous alerts.
 *
 * @param {Object} [options]
 * @param {boolean} [options.force=false] - Ignore debounce check (used for user testing)
 * @param {boolean} [options.urgent=false] - Play the urgent dispatch alert sound
 * @returns {Promise<boolean>} True if sound played successfully
 */
export async function playBroadcastSound({ force = false, urgent = false } = {}) {
  const now = Date.now()
  if (!force && now - lastPlayTimestamp < 1500) {
    return false // Debounced
  }
  lastPlayTimestamp = now

  const type = urgent ? 'urgent' : 'normal'
  const cfg = SOUND_CONFIG[type]

  if (typeof window !== 'undefined') {
    console.log(`[Audio] 🔔 Playing ${cfg.label} (${cfg.src})`)
  }

  const audio = getAudioElement(type)

  if (audio) {
    try {
      audio.muted = false
      audio.currentTime = 0
      audio.volume = 1.0
      await audio.play()
      return true
    } catch (err) {
      console.warn(`[Audio] ${type} audio.play() failed, using synthesizer fallback:`, err.message)
      playSynthesizedChime(urgent)
      return true
    }
  } else {
    playSynthesizedChime(urgent)
    return true
  }
}

/**
 * Play the urgent broadcast notification sound directly.
 * @param {Object} [options]
 * @param {boolean} [options.force=false]
 */
export async function playUrgentBroadcastSound({ force = false } = {}) {
  return await playBroadcastSound({ force, urgent: true })
}

/**
 * Explicit test trigger allowing caretakers to verify their sound / speakers.
 * @param {Object} [options]
 * @param {boolean} [options.urgent=false]
 */
export async function testBroadcastSound({ urgent = false } = {}) {
  return await playBroadcastSound({ force: true, urgent })
}


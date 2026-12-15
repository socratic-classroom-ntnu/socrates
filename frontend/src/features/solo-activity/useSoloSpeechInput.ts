import { useEffect, useRef, useState } from 'react'
import { continuation, type SpeechSegment } from './dictationPlacement'

type SpeechRecognitionConstructor = new () => SpeechRecognition

function recognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null
  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null
}

export function speechLanguage(locale: string): string {
  if (locale === 'zh-Hans') return 'zh-CN'
  if (locale === 'en') return 'en-US'
  if (locale === 'es') return 'es-ES'
  return 'zh-TW'
}

// A listening session that ends within this long of starting did not really run.
const QUICK_MS = 1500
// After a session that died at once, wait before starting the next: the browser may not have let go
// of the microphone yet. After this many in a row, give up and say so.
const RETRY_AFTER_MS = [300, 1000, 2000]
// After a normal end the iPhone does not give the microphone back for about 45 seconds. A press in
// that time hears nothing, and 40 seconds later the browser reports audio-capture (logs
// 2026-12-14: presses 1-2 s after a stop failed that way, presses 47 s after one worked at once).
// One that ended with an error is back at once. The wait is the device's, not the page's, so it is
// kept across a new composer too.
const COOLDOWN_MS = 50_000
let cooldownUntil = 0
function cooldownLeft(): number {
  return Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000))
}
/** For tests: the wait belongs to the device, so it outlives a composer. */
export function clearSpeechCooldown() {
  cooldownUntil = 0
}

/** iPhones and iPads (an iPad can report itself as a Mac with a touch screen). Their recognizer
 * comes back silent when it is started soon after one ended: the next start looks fine (it reports
 * that it started and that audio began) but hears nothing, for about 45 seconds, and reloading the
 * page does not help. A recognizer that is never ended has no such trouble: it kept listening for
 * minutes, through pauses (measured on iOS 18, 2026-12). So once dictation starts there, the
 * microphone stays open until the student leaves the conversation: the microphone button pauses
 * and resumes the words instead of ending it. */
function isApplePhone(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** Set localStorage 'speechDebug' to '1' to log what the browser's recognizer reports (console,
 * level debug): for finding out why a real microphone stops. */
function trace(event: string, detail?: unknown) {
  try {
    if (localStorage.getItem('speechDebug') === '1') console.debug('[speech]', new Date().toISOString().slice(11, 23), event, detail ?? '')
  } catch {
    // no storage: no trace
  }
}

/** Why the last dictation stopped without text, for a note under the box (PR-19: in Helium the
 * microphone switched off at once and said nothing). */
export type SpeechNote = 'network' | 'denied' | 'noMic' | 'noSpeech' | 'language' | 'other' | 'hidden'

export function speechNote(code: string | undefined): SpeechNote {
  switch (code) {
    case 'network': return 'network'
    case 'not-allowed':
    case 'service-not-allowed': return 'denied'
    case 'audio-capture': return 'noMic'
    case 'no-speech': return 'noSpeech'
    case 'language-not-supported': return 'language'
    default: return 'other'
  }
}

/** onHeard gets everything heard in the current listening session, sentence by sentence, each time
 * it changes. The browser ends a session by itself after a while (about a minute, or after some
 * silence); the hook then listens again, as a new `session` whose sentences count from the start.
 * Only the student's own second press ends dictation. On an iPhone or iPad (`keepsListening`) the
 * second press only pauses: the microphone stays open, the words heard meanwhile are dropped, and
 * a new `session` starts counting from the next word after the resume. */
export function useSoloSpeechInput(locale: string, onHeard: (segments: SpeechSegment[], session: number) => void) {
  const Constructor = recognitionConstructor()
  const recognitionRef = useRef<SpeechRecognition | null>(null)
  const heardRef = useRef(onHeard)
  const wantedRef = useRef(false)
  const retryRef = useRef<number | null>(null)
  const keepsListening = Constructor !== null && isApplePhone()
  // Paused (iPhone): the recognizer keeps listening, but what it hears is not passed on. `latest` is
  // everything heard in the session so far; `base` marks the part of it that belongs to the time
  // before the last resume (a sentence that was still being spoken then counts up to `consumed`
  // characters); `epoch` is the session number the receiver sees, which changes at every resume.
  const pausedRef = useRef(false)
  const latestRef = useRef<SpeechSegment[]>([])
  const baseRef = useRef({ index: 0, consumed: 0 })
  const epochRef = useRef(0)
  const [paused, setPaused] = useState(false)
  // Ended because the page was hidden (screen lock, another app): the wait starts when it is back.
  const hiddenEndRef = useRef(false)
  const [recording, setRecording] = useState(false)
  // Seconds until the microphone can be pressed again (iPhone only), 0 when it can.
  const [cooling, setCooling] = useState(cooldownLeft)
  const isCooling = cooling > 0
  useEffect(() => {
    if (!isCooling) return undefined
    const tick = window.setInterval(() => setCooling(cooldownLeft()), 1000)
    return () => window.clearInterval(tick)
  }, [isCooling])
  const [note, setNote] = useState<SpeechNote | null>(null)
  heardRef.current = onHeard

  useEffect(() => () => {
    wantedRef.current = false
    if (retryRef.current !== null) window.clearTimeout(retryRef.current)
    recognitionRef.current?.stop()
    recognitionRef.current = null
  }, [])

  const stopRef = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!keepsListening) return undefined
    // Locking the phone or switching to another app takes the microphone away from the page. The
    // recognizer then goes on looking alive but hears nothing, and for a good while after the page
    // is back (logs 2026-12-15: starts 9 and 13 s after an unlock were silent, whether or not the
    // page took hold of the microphone again). So end it now, and make the student wait on return.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!wantedRef.current) return
        trace('hidden: ending')
        hiddenEndRef.current = true
        stopRef.current()
      } else if (hiddenEndRef.current) {
        hiddenEndRef.current = false
        trace('visible again: waiting')
        cooldownUntil = Date.now() + COOLDOWN_MS
        setCooling(cooldownLeft())
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [keepsListening])

  function pauseOrResume() {
    if (pausedRef.current) {
      // Everything heard so far, a sentence still being spoken included, is from before: the words
      // that come after it are the new ones.
      const heardSoFar = latestRef.current
      const last = heardSoFar.length - 1
      baseRef.current = last < 0 ? { index: 0, consumed: 0 }
        : heardSoFar[last].isFinal ? { index: heardSoFar.length, consumed: 0 }
          : { index: last, consumed: heardSoFar[last].transcript.trim().length }
      epochRef.current += 1
      pausedRef.current = false
      setPaused(false)
      trace('resume', baseRef.current)
    } else {
      pausedRef.current = true
      setPaused(true)
      trace('pause')
    }
  }

  function stop() {
    wantedRef.current = false
    if (retryRef.current !== null) {
      // Between two sessions, waiting to start the next: nothing is running, so end it here.
      window.clearTimeout(retryRef.current)
      retryRef.current = null
      recognitionRef.current = null
      setRecording(false)
      return
    }
    recognitionRef.current?.stop()
  }

  stopRef.current = stop

  function toggle() {
    if (recording) {
      if (keepsListening) pauseOrResume()
      else stop()
      return
    }
    if (!Constructor) return
    if (keepsListening && cooldownLeft() > 0) return

    const recognition = new Constructor()
    let heard = false
    let failed = false
    let session = 0
    let startedAt = Date.now()
    let sessionHeard = false
    let quickEnds = 0
    recognition.lang = speechLanguage(locale)
    // Q9: single-shot recognition ended at the first pause (about half a second). Keep listening
    // until the student presses the microphone again, and show the words while they are spoken
    // (interim results), not only once the browser settles a sentence. Every event carries all the
    // sentences so far, the finished ones and the current guess; the receiver keeps track of where
    // each one sits in the box, so nothing is ever added twice.
    recognition.continuous = true
    recognition.interimResults = true
    recognition.onresult = event => {
      trace('result', Array.from(event.results).map(result => `${result.isFinal ? 'F' : 'i'}:${result[0]?.transcript ?? ''}`))
      const segments = Array.from(event.results).map(result => ({
        transcript: result[0]?.transcript ?? '',
        isFinal: result.isFinal === true,
      }))
      latestRef.current = segments
      if (pausedRef.current) return
      // Only what was said since the last resume.
      const { index, consumed } = baseRef.current
      const fresh = index === 0 && consumed === 0 ? segments : segments.slice(index).map((segment, at) => (
        at === 0 && consumed > 0 ? { ...segment, transcript: continuation(segment.transcript, consumed).words } : segment
      ))
      if (fresh.some(segment => segment.transcript.trim())) {
        heard = true
        sessionHeard = true
        heardRef.current(fresh, epochRef.current)
      }
    }
    function giveUp(note: SpeechNote | null) {
      wantedRef.current = false
      pausedRef.current = false
      setPaused(false)
      if (keepsListening && !failed) {
        cooldownUntil = Date.now() + COOLDOWN_MS
        setCooling(cooldownLeft())
      }
      recognitionRef.current = null
      setRecording(false)
      if (note) setNote(note)
    }
    function startAgain(): boolean {
      try {
        session += 1
        epochRef.current += 1
        baseRef.current = { index: 0, consumed: 0 }
        latestRef.current = []
        startedAt = Date.now()
        sessionHeard = false
        trace('start', { session })
        recognition.start()
        return true
      } catch {
        return false
      }
    }
    recognition.onend = () => {
      trace('end', { session, lasted: Date.now() - startedAt, sessionHeard, wanted: wantedRef.current, failed })
      // The browser ends a listening session by itself, after about a minute or after a stretch of
      // silence (for instance while the student types). Dictation is the student's to end: listen
      // again, unless it failed or never got going.
      if (!wantedRef.current || failed) return giveUp(hiddenEndRef.current ? 'hidden' : !heard && !failed ? 'noSpeech' : null)
      // An iPhone that ends it by itself cannot be asked to listen again at once: the new session
      // would hear nothing. Say so, and the wait starts.
      if (keepsListening) return giveUp('other')
      const lasted = Date.now() - startedAt
      if (!heard && lasted < QUICK_MS) return giveUp('noSpeech')
      quickEnds = sessionHeard || lasted >= QUICK_MS ? 0 : quickEnds + 1
      if (quickEnds > RETRY_AFTER_MS.length) return giveUp('other')
      if (quickEnds === 0) {
        if (!startAgain()) giveUp('other')
        return
      }
      retryRef.current = window.setTimeout(() => {
        retryRef.current = null
        if (!wantedRef.current || recognitionRef.current !== recognition) return
        if (!startAgain()) giveUp('other')
      }, RETRY_AFTER_MS[quickEnds - 1])
    }
    recognition.onerror = event => {
      trace('error', event.error)
      // Silence is not a failure once the session has run for a while; the end that follows
      // listens again.
      if ((event.error === 'no-speech' || event.error === 'aborted') && wantedRef.current && (heard || Date.now() - startedAt >= QUICK_MS)) return
      failed = true
      wantedRef.current = false
      pausedRef.current = false
      setPaused(false)
      recognitionRef.current = null
      setRecording(false)
      setNote(speechNote(event.error))
    }
    recognitionRef.current = recognition
    wantedRef.current = true
    pausedRef.current = false
    setPaused(false)
    epochRef.current = 0
    baseRef.current = { index: 0, consumed: 0 }
    latestRef.current = []
    setNote(null)
    setRecording(true)
    try {
      trace('start', { session })
      recognition.start()
    } catch {
      wantedRef.current = false
      recognitionRef.current = null
      setRecording(false)
      setNote('other')
    }
  }

  return { supported: Constructor !== null, recording, paused, note, toggle, stop, keepsListening, cooling }
}

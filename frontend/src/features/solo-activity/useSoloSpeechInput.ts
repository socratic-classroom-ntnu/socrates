import { useEffect, useRef, useState } from 'react'
import type { SpeechSegment } from './dictationPlacement'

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

/** Set localStorage 'speechDebug' to '1' to log what the browser's recognizer reports (console,
 * level debug): for finding out why a real microphone stops. */
function trace(event: string, detail?: unknown) {
  try {
    if (localStorage.getItem('speechDebug') === '1') console.debug('[speech]', new Date().toISOString().slice(11, 23), event, detail ?? '')
  } catch {
    // no storage: no trace
  }
}

/** iPhones and iPads (an iPad can report itself as a Mac with a touch screen). Their recognizer kept
 * the microphone for about a minute after stop(): the next press heard nothing until it let go
 * (logs 2026-12-08). abort() lets go at once. */
function isApplePhone(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** Let go of a recognizer for good: no more events, microphone released. */
function release(recognition: SpeechRecognition) {
  recognition.onresult = null
  recognition.onerror = null
  recognition.onend = null
  try {
    recognition.abort()
  } catch {
    // already finished: nothing to let go of
  }
}

/** Why the last dictation stopped without text, for a note under the box (PR-19: in Helium the
 * microphone switched off at once and said nothing). */
export type SpeechNote = 'network' | 'denied' | 'noMic' | 'noSpeech' | 'language' | 'other'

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
 * Only the student's own second press ends dictation. `stop` asks the browser for the words it has
 * not delivered yet (not on an iPhone, which must let go of the microphone at once); `discard` is
 * for a send, when the words that come later are of no use. */
export function useSoloSpeechInput(locale: string, onHeard: (segments: SpeechSegment[], session: number) => void) {
  const Constructor = recognitionConstructor()
  const recognitionRef = useRef<SpeechRecognition | null>(null)
  const heardRef = useRef(onHeard)
  const wantedRef = useRef(false)
  const retryRef = useRef<number | null>(null)
  // The recognizer of the last press, so the next press lets go of it before it starts its own.
  const lastRef = useRef<SpeechRecognition | null>(null)
  // The student sent the message: that nothing was heard is not worth a note.
  const quietRef = useRef(false)
  const [recording, setRecording] = useState(false)
  const [note, setNote] = useState<SpeechNote | null>(null)
  heardRef.current = onHeard

  useEffect(() => () => {
    wantedRef.current = false
    if (retryRef.current !== null) window.clearTimeout(retryRef.current)
    if (recognitionRef.current) release(recognitionRef.current)
    recognitionRef.current = null
  }, [])

  function end(discard: boolean) {
    wantedRef.current = false
    quietRef.current = discard
    if (retryRef.current !== null) {
      // Between two sessions, waiting to start the next: nothing is running, so end it here.
      window.clearTimeout(retryRef.current)
      retryRef.current = null
      recognitionRef.current = null
      setRecording(false)
      return
    }
    const recognition = recognitionRef.current
    if (!recognition) return
    // abort() lets go of the microphone at once; stop() waits for the last words, and an iPhone
    // then keeps listening for about a minute. The words heard so far are already in the box.
    if (discard || isApplePhone()) recognition.abort()
    else recognition.stop()
  }
  const stop = () => end(false)
  const discard = () => end(true)

  function toggle() {
    if (recording) {
      stop()
      return
    }
    if (!Constructor) return

    // The last press may not have let go of the microphone: do it now, and ignore what it reports
    // on its way out.
    if (lastRef.current) release(lastRef.current)
    quietRef.current = false
    const recognition = new Constructor()
    lastRef.current = recognition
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
      if (segments.some(segment => segment.transcript.trim())) {
        heard = true
        sessionHeard = true
        heardRef.current(segments, session)
      }
    }
    function giveUp(note: SpeechNote | null) {
      wantedRef.current = false
      recognitionRef.current = null
      setRecording(false)
      if (note) setNote(note)
    }
    function startAgain(): boolean {
      try {
        session += 1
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
      if (!wantedRef.current || failed) return giveUp(!heard && !failed && !quietRef.current ? 'noSpeech' : null)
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
      // The recognizer answering the student's own stop (or send) with 'aborted' is not a failure.
      if (event.error === 'aborted' && !wantedRef.current) return
      // Silence is not a failure once the session has run for a while; the end that follows
      // listens again.
      if ((event.error === 'no-speech' || event.error === 'aborted') && wantedRef.current && (heard || Date.now() - startedAt >= QUICK_MS)) return
      failed = true
      wantedRef.current = false
      recognitionRef.current = null
      setRecording(false)
      setNote(speechNote(event.error))
    }
    recognitionRef.current = recognition
    wantedRef.current = true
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

  return { supported: Constructor !== null, recording, note, toggle, stop, discard }
}

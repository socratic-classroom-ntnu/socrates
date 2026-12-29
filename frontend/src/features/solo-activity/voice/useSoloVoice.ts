import { useCallback, useEffect, useRef, useState } from 'react'
import { openSoloVoiceSocket } from '../../../contract/classroomClient'
import { can, REVIEW_STATES, type SoloAction, type SoloAttemptView } from '../soloView'
import { demoLevel } from './sphere/hoberman'
import { audioContextClass, level, Player, toPcm16 } from './voiceAudio'

export type VoiceStatus = 'off' | 'connecting' | 'listening' | 'thinking' | 'speaking'
/** ``forbidden``: refused for good (4403); ``unavailable``: not at this moment of the attempt (4409). */
export type VoiceError = 'micDenied' | 'micLost' | 'unsupported' | 'forbidden' | 'unavailable' | 'service'
export type VoiceEnd = { reason: string; text: string }
/** What was said and no view holds yet, in order: shown in the chat before the backend stores it. */
export type VoiceSaid = { role: 'student' | 'tutor'; text: string }[]

type ServerMessage =
  | { type: 'caption'; text: string; opening?: boolean }
  | { type: 'student'; text: string }
  // ``unstored``: said already and not in this view (the tutor is still analysing an earlier turn).
  | { type: 'view'; view: SoloAttemptView; unstored?: VoiceSaid }
  | { type: 'interrupted' }
  | { type: 'cut'; text: string; unstored?: VoiceSaid }
  | { type: 'turn_complete' }
  | { type: 'to_typing'; reason: string; text: string }

// The voice demo's end-of-speech check, on its 0–100 decibel scale (sphere/hoberman demoLevel): the
// student is talking above 34, and has finished after 0.65 s below 20. The sphere then turns to
// Thinking at once, instead of waiting for the voice model to start its reply.
const SPEECH = { on: 34, off: 20, hangMs: 650, giveUpMs: 8000 }

// Talking over Socrates (Fizzy 12/11), on the same scale: while he is playing, the student is
// talking over him above 62 (the voice demo's bargeIn) held for 0.2 s, so his own voice from the
// speakers, already reduced by echo cancellation, does not count. Meanwhile the microphone is not
// sent to the backend at all, so the voice model cannot hear him either; once the student talks
// over him, the last 0.3 s (the demo's preRollMs) goes first, so their first words are not lost.
// Cover the relay's 20 s voice deadline even if the connection disappears before its ack.
const RECOVERY_MS = 22000
// A reply owed this long is not coming: the backend's own limit (attempt_machine STALE_SECONDS).
const STALE_MS = 150000
const LOOK_AGAIN_MS = [1000, 2500, 5000, 8000, 11000, 14000, 17000, 20000]

function rememberExit(key: string, until: number) {
  try {
    if (until) sessionStorage.setItem(key, String(until))
    else sessionStorage.removeItem(key)
  } catch { /* Private browsing can disable storage. */ }
}

function exitDeadline(key: string) {
  try { return Number(sessionStorage.getItem(key)) || 0 } catch { return 0 }
}
const BARGE_IN = { on: 62, holdMs: 200, preRollMs: 300 }

// Actions a spoken answer can press: a message, or 對／不太對 on a scenario's or the final summary.
const SPOKEN_ACTIONS: SoloAction[] = ['send_message', 'confirm_viewpoint', 'submit_reflection']

async function microphonePermission() {
  try {
    return await navigator.permissions?.query({ name: 'microphone' as PermissionName })
  } catch {
    // Some browsers expose Permissions but don't accept microphone queries.
    return undefined
  }
}

/** Whether the microphone may be open: only when the backend offers a spoken step. */
export function micAllowed(view: SoloAttemptView): boolean {
  return SPOKEN_ACTIONS.some(action => can(view, action))
}

// A reply left half said is stored whole, one cut short ends in ⋯.
const bare = (text: string) => text.replace(/⋯+$/, '')

/** The kept lines an attempt read again does not hold yet: each newly stored message takes the
 * first line of its side that begins it, or that it begins. */
function notStored(lines: VoiceSaid, stored: SoloAttemptView['messages']): VoiceSaid {
  const rest = [...lines]
  for (const message of stored) {
    const text = bare(message.text)
    const at = rest.findIndex(line => line.role === message.role
      && (text.startsWith(bare(line.text)) || bare(line.text).startsWith(text)))
    if (at >= 0) rest.splice(at, 1)
  }
  return rest
}

/**
 * ``onSaid`` gets what was said and is not stored yet: the student's line as soon as it is heard, and
 * Socrates' reply sentence by sentence as it passes the checks (the full-screen caption). The backend
 * stores the same words once the tutor has analysed the turn (3–14 s), one turn after another, while
 * the conversation goes on: each view replaces, in the same update, the lines it now holds with the
 * stored messages, and keeps the ones it says are not stored yet (``unstored``).
 *
 * Leaving voice (切換回文字模式, or a lost connection) does not end an exchange under way: the
 * backend finishes it and stores Socrates' whole reply. So the lines said stay on the page, and
 * ``onLeft`` asks the page to read the attempt again; each goes when it shows the stored message.
 */
export function useSoloVoice(
  view: SoloAttemptView,
  onView: (view: SoloAttemptView) => void,
  onSaid?: (said: VoiceSaid) => void,
  onLeft?: () => void | Promise<void>,
) {
  const [status, setStatus] = useState<VoiceStatus>('off')
  const [caption, setCaption] = useState('')
  const [heard, setHeard] = useState('')
  const [error, setError] = useState<VoiceError | null>(null)
  const [ended, setEnded] = useState<VoiceEnd | null>(null)
  const socket = useRef<WebSocket | null>(null)
  const context = useRef<AudioContext | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const unwatchMic = useRef<(() => void) | null>(null)
  const player = useRef<Player | null>(null)
  const processor = useRef<ScriptProcessorNode | null>(null)
  // Each start gets its own number; stop (and unmount) moves it on, so a start still waiting
  // for the microphone, or an old connection's late events, can tell they are no longer current.
  const run = useRef(0)
  const micOpen = useRef(micAllowed(view))
  const viewRef = useRef(onView)
  viewRef.current = onView
  const saidRef = useRef(onSaid)
  saidRef.current = onSaid
  const leftRef = useRef(onLeft)
  leftRef.current = onLeft
  const exitKey = 'solo:voice-exit:' + view.id
  const [finishing, setFinishing] = useState(() => exitDeadline(exitKey) > Date.now())
  const draining = useRef<WebSocket | null>(null)
  const dialogue = useRef(false)
  dialogue.current = can(view, 'send_message') || view.state === 'awaiting_tutor'
  const said = useRef<VoiceSaid>([])
  // Voice was left with lines not stored yet: how many stored messages the page showed then.
  const leftWith = useRef<number | null>(null)
  const messages = useRef(view.messages)
  messages.current = view.messages
  const replyOwed = useRef(false)
  replyOwed.current = view.state === 'awaiting_tutor'
  // Whether Socrates' current reply is still being said: its captions grow one item, a new reply starts another.
  const replying = useRef(false)
  const statusNow = useRef<VoiceStatus>('off')
  const micLevel = useRef(0)
  // guessedAt: when the microphone alone said the student had finished (0 once the backend confirms).
  const speech = useRef({ talking: false, quietSince: 0, guessedAt: 0 })
  // Fizzy 12/08: when voice ends (the final summary, the message limit, the end of the attempt),
  // what Socrates is still saying plays out first. Meanwhile the microphone is closed, and a view
  // that would take the page to the final summary is held until then.
  const closing = useRef(false)
  const held = useRef<SoloAttemptView | null>(null)
  const timers = useRef<number[]>([])
  // Replies are numbered by the turn_complete messages received before them, as the backend counts
  // them: the report of how long a stopped reply played names it by that number.
  const reply = useRef({ completed: 0, fresh: true, playing: -1 })
  const barge = useRef<{ loudMs: number; preRoll: { pcm: ArrayBuffer; ms: number }[] }>({ loudMs: 0, preRoll: [] })
  useEffect(() => { statusNow.current = status }, [status])
  const publish = useCallback((next: VoiceSaid) => {
    if (next.length === 0 && said.current.length === 0) return
    said.current = next
    saidRef.current?.(next)
  }, [])
  micOpen.current = micAllowed(view)

  const releaseMic = useCallback(() => {
    unwatchMic.current?.()
    unwatchMic.current = null
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    micLevel.current = 0
  }, [])

  // Serialise GETs so a slow initial read cannot overwrite the final one. The server
  // acknowledges the switch only after the last transcript and its answer have settled.
  const recover = useCallback((until: number, ws: WebSocket | null) => {
    const mine = run.current
    let reading: Promise<void> | void
    let done = false
    setFinishing(true)
    rememberExit(exitKey, until)
    const read = () => {
      if (!done && mine === run.current && !replyOwed.current && !reading) {
        const request = leftRef.current?.()
        if (request) reading = request.finally(() => { reading = undefined })
      }
    }
    const finish = async () => {
      if (done || mine !== run.current) return
      done = true
      draining.current = null
      ws?.close()
      if (reading) await reading
      if (mine !== run.current) return
      await leftRef.current?.()
      if (mine !== run.current) return
      rememberExit(exitKey, 0)
      // The kept lines go with the page's next update (below), unless a reply is still owed.
      setFinishing(false)
    }
    read()
    for (const ms of LOOK_AGAIN_MS) timers.current.push(window.setTimeout(read, ms))
    timers.current.push(window.setTimeout(() => { void finish() }, Math.max(0, until - Date.now())))
    if (ws) {
      draining.current = ws
      ws.onmessage = event => {
        if (typeof event.data !== 'string') return
        try { if (JSON.parse(event.data)?.type === 'voice_left') void finish() } catch { /* ignore */ }
      }
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send('leave_voice') } catch { ws.close() }
      }
    }
  }, [exitKey])

  /** ``gone``: the page itself is going away (unmount), so nothing is kept or read again. */
  const shut = useCallback((gone: boolean) => {
    const ws = socket.current
    const wasOn = ws !== null
    const keep = !gone && !closing.current && dialogue.current && wasOn && !!leftRef.current
      && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CLOSED)
    if (gone) {
      draining.current?.close()
      draining.current = null
    }
    run.current += 1
    timers.current.forEach(timer => window.clearTimeout(timer))
    timers.current = []
    closing.current = false
    if (processor.current) processor.current.onaudioprocess = null
    processor.current = null
    // Detach before closing, so this socket's own onclose sees it is no longer current.
    socket.current = null
    if (!keep || ws?.readyState !== WebSocket.OPEN) ws?.close()
    releaseMic()
    player.current?.stop()
    player.current = null
    void context.current?.close().catch(() => undefined)
    context.current = null
    statusNow.current = 'off'
    setStatus('off')
    speech.current = { talking: false, quietSince: 0, guessedAt: 0 }
    replying.current = false
    reply.current = { completed: 0, fresh: true, playing: -1 }
    barge.current = { loudMs: 0, preRoll: [] }
    // A view held for the end of the playback goes to the page now.
    const view = held.current
    held.current = null
    if (gone || view || !dialogue.current) {
      leftWith.current = null
      publish([])
    } else if (said.current.length > 0) {
      // An exchange is under way: its lines stay until the attempt read again shows them stored.
      leftWith.current = messages.current.length
    }
    if (view) viewRef.current(view)
    else if (keep) recover(Date.now() + RECOVERY_MS, ws?.readyState === WebSocket.OPEN ? ws : null)
    else if (!gone && wasOn) void leftRef.current?.()
  }, [publish, recover, releaseMic])
  const stop = useCallback(() => shut(false), [shut])

  /** Voice is ending: the microphone goes off now, while what Socrates is saying plays out. */
  const closeMic = useCallback(() => {
    closing.current = true
    releaseMic()
  }, [releaseMic])

  /** Runs ``then`` once the audio already queued has played out (at once when nothing is). */
  const afterPlayback = useCallback((then: () => void) => {
    const left = player.current?.pending() ?? 0
    if (left <= 0) { then(); return }
    timers.current.push(window.setTimeout(then, left * 1000))
  }, [])

  useEffect(() => {
    const until = exitDeadline(exitKey)
    if (until > Date.now()) recover(Math.min(until, Date.now() + RECOVERY_MS), null)
    const remember = () => {
      if (socket.current && dialogue.current) rememberExit(exitKey, Date.now() + RECOVERY_MS)
    }
    window.addEventListener('pagehide', remember)
    return () => {
      window.removeEventListener('pagehide', remember)
      shut(true)
    }
  }, [exitKey, recover, shut])

  // The attempt read again after voice was left: the stored messages take the kept lines' place.
  // The student's line is stored first, Socrates' reply once it has ended, and sentences said one
  // after another are stored one turn at a time: until then a line stays, also past the wait for the
  // backend's acknowledgement (``finishing``). Once that is over and no reply is owed (the tutor
  // failed, the activity ended), or nothing was stored for STALE_MS, nothing more is coming.
  const storedNow = view.messages.length
  const owed = view.state === 'awaiting_tutor'
  useEffect(() => {
    if (leftWith.current === null) return
    const drop = () => {
      leftWith.current = null
      publish([])
    }
    if (storedNow > leftWith.current || !finishing) {
      const rest = notStored(said.current, messages.current.slice(leftWith.current))
      // With no reply owed the rest goes too, unless the backend is still storing what was said.
      if (!owed && (!draining.current || rest.length === 0)) {
        drop()
        return
      }
      leftWith.current = storedNow
      if (rest.length !== said.current.length) publish(rest)
    }
    if (!owed) return
    const timer = window.setTimeout(drop, STALE_MS)
    return () => window.clearTimeout(timer)
  }, [finishing, publish, storedNow, owed])

  /**
   * Socrates stops at once, and the backend is told how many milliseconds of the reply played: a
   * number only, never text (it works out the words heard itself).
   */
  const cutOff = useCallback(() => {
    const playing = player.current
    if (!playing) return
    // Only a reply still playing is reported: a second stop for the same one (the server's, after
    // the browser's own) has nothing left to report.
    const wasPlaying = playing.pending() > 0
    const played = playing.played()
    playing.stop()
    const ws = socket.current
    if (wasPlaying && reply.current.playing >= 0 && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'heard', reply: reply.current.playing, ms: played }))
    }
    statusNow.current = 'listening'
    setStatus('listening')
    speech.current = { talking: true, quietSince: 0, guessedAt: 0 }
  }, [])

  const onMessage = useCallback((event: MessageEvent) => {
    if (event.data instanceof ArrayBuffer) {
      if (reply.current.fresh) {
        player.current?.startReply()
        reply.current = { ...reply.current, fresh: false, playing: reply.current.completed }
      }
      player.current?.play(event.data)
      speech.current = { talking: false, quietSince: 0, guessedAt: 0 }
      setStatus('speaking')
      return
    }
    let message: ServerMessage
    try { message = JSON.parse(String(event.data)) as ServerMessage } catch { return }
    if (message.type === 'caption') {
      setCaption(message.text)
      // A scenario's opening is already on the page (the view brought it): not shown again.
      if (message.opening) return
      const before = said.current
      const growing = replying.current && before.at(-1)?.role === 'tutor'
      publish([...(growing ? before.slice(0, -1) : before), { role: 'tutor', text: message.text }])
      replying.current = true
    } else if (message.type === 'student') {
      setHeard(message.text); setCaption(''); setStatus('thinking')
      speech.current = { talking: false, quietSince: 0, guessedAt: 0 }
      replying.current = false
      publish([...said.current, { role: 'student', text: message.text }])
    } else if (message.type === 'view') {
      const view = message.view
      if (REVIEW_STATES.includes(view.state) && (player.current?.pending() ?? 0) > 0) {
        // The final summary replaces voice on the page: not before Socrates has finished.
        closeMic()
        held.current = view
        afterPlayback(() => {
          if (held.current !== view) return
          held.current = null
          viewRef.current(view)
          publish([])
        })
        return
      }
      // Same handler, same update: the stored messages come in as these go, so nothing shows twice.
      viewRef.current(view)
      publish(message.unstored ?? [])
    } else if (message.type === 'interrupted') {
      cutOff()
    } else if (message.type === 'cut') {
      // The reply the student talked over, as the backend keeps it: it replaces Socrates' last line
      // in the chat (no new one) and the caption.
      setCaption(message.text)
      // A reply older than the newest line: the backend sends the lines as they are now.
      if (message.unstored) {
        publish(message.unstored)
        return
      }
      const before = said.current
      const at = before.map(line => line.role).lastIndexOf('tutor')
      if (at >= 0) publish([...before.slice(0, at), { role: 'tutor', text: message.text }, ...before.slice(at + 1)])
    } else if (message.type === 'turn_complete') {
      reply.current = { ...reply.current, completed: reply.current.completed + 1, fresh: true }
      replying.current = false
      const left = player.current?.pending() ?? 0
      window.setTimeout(() => setStatus(current => (current === 'speaking' ? 'listening' : current)), left * 1000)
    } else if (message.type === 'to_typing') {
      setEnded({ reason: message.reason, text: message.text })
      closeMic()
      afterPlayback(stop)
    }
  }, [afterPlayback, closeMic, cutOff, publish, stop])

  /** The microphone alone decides when the student has finished, as the demo does (SPEECH). */
  const hearSpeech = useCallback((db: number, now: number) => {
    const s = speech.current
    const turn = (next: VoiceStatus) => { statusNow.current = next; setStatus(next) }
    if (statusNow.current === 'listening') {
      if (db >= SPEECH.on) { s.talking = true; s.quietSince = 0 }
      else if (s.talking && db < SPEECH.off) {
        s.quietSince ||= now
        if (now - s.quietSince > SPEECH.hangMs) {
          speech.current = { talking: false, quietSince: 0, guessedAt: now }
          turn('thinking')
        }
      } else s.quietSince = 0
    } else if (statusNow.current === 'thinking' && s.guessedAt) {
      // Not confirmed yet: talking again, or no reply for a long while, means it was only a pause.
      if (db >= SPEECH.on) { speech.current = { talking: true, quietSince: 0, guessedAt: 0 }; turn('listening') }
      else if (now - s.guessedAt > SPEECH.giveUpMs) { speech.current = { talking: false, quietSince: 0, guessedAt: 0 }; turn('listening') }
    }
  }, [])

  /** Loudness (0–1) for the sphere, read on every frame: Socrates' voice as it plays, else the microphone. */
  const levelNow = useCallback(() => {
    const playing = player.current
    return playing && playing.pending() > 0 ? playing.level() : micLevel.current
  }, [])

  /** Called from the button press: the press unlocks audio on phones. */
  const start = useCallback(async () => {
    if (finishing || draining.current || socket.current || stream.current || context.current) return
    leftWith.current = null
    publish([])
    const mine = (run.current += 1)
    setError(null)
    setEnded(null)
    const Context = audioContextClass()
    if (!Context || !navigator.mediaDevices?.getUserMedia) { setError('unsupported'); return }
    let audio: AudioContext
    try {
      audio = new Context()
    } catch {
      setError('unsupported')
      return
    }
    context.current = audio
    void audio.resume().catch(() => undefined)
    setStatus('connecting')

    // Watch permission even while getUserMedia is pending. Neither a late query nor a
    // device event during the final playback may stop a different session.
    let permission: PermissionStatus | undefined
    let tracks: MediaStreamTrack[] = []
    const current = () => run.current === mine && !closing.current
    const lost = () => {
      if (!current()) return
      const denied = permission?.state === 'denied'
      setError(denied ? 'micDenied' : 'micLost')
      stop()
      // The track may end before PermissionStatus changes. Release everything immediately,
      // then refine only this session's message if the browser confirms a denial.
      if (!denied) {
        const stopped = run.current
        void microphonePermission().then(status => {
          if (run.current === stopped && status?.state === 'denied') setError('micDenied')
        })
      }
    }
    const checkPermission = () => {
      if (permission?.state === 'denied') lost()
    }
    unwatchMic.current = () => {
      permission?.removeEventListener?.('change', checkPermission)
      tracks.forEach(track => track.removeEventListener?.('ended', lost))
    }
    void microphonePermission().then(status => {
      if (!current() || !status) return
      permission = status
      permission.addEventListener?.('change', checkPermission)
      checkPermission()
    })

    let media: MediaStream
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch (reason) {
      if (run.current !== mine) return
      const denied = reason instanceof DOMException && (reason.name === 'NotAllowedError' || reason.name === 'SecurityError')
      setError(denied ? 'micDenied' : 'unsupported')
      stop()
      return
    }
    if (run.current !== mine) {
      // Cancelled (or unmounted, or started again) while the browser asked for the microphone.
      media.getTracks().forEach(track => track.stop())
      return
    }
    stream.current = media
    // Only audio was requested. A temporary mute is not the end of an audio source.
    tracks = media.getTracks()
    tracks.forEach(track => track.addEventListener?.('ended', lost))
    const trackEnded = () => tracks.some(track => track.readyState === 'ended')
    if (!tracks.length || trackEnded()) {
      lost()
      return
    }
    let ws: WebSocket
    try {
      player.current = new Player(audio)
      ws = openSoloVoiceSocket(view.id)
    } catch {
      setError('service')
      stop()
      return
    }
    socket.current = ws
    ws.onmessage = event => { if (socket.current === ws) onMessage(event) }
    let opened = false
    ws.onopen = () => {
      opened = true
      if (socket.current === ws) setStatus('listening')
    }
    ws.onclose = closed => {
      if (socket.current !== ws) return
      // Once the backend has handed off (to_typing), afterPlayback owns the remaining audio.
      const handedOff = closing.current
      const refused = closed.code === 4403 || closed.code === 4409
      if (refused) setError(closed.code === 4403 ? 'forbidden' : 'unavailable')
      else if (closed.code !== 1000) setError('service')
      if (handedOff) return
      // A connection refused before a voice turn cannot have any speech to collect.
      if (!opened || refused) closing.current = true
      stop()
    }
    const source = audio.createMediaStreamSource(media)
    const node = audio.createScriptProcessor(4096, 1, 1)
    processor.current = node
    node.onaudioprocess = frame => {
      if (!current()) return
      if (trackEnded() || permission?.state === 'denied') {
        lost()
        return
      }
      if (!micOpen.current || ws.readyState !== WebSocket.OPEN) return
      const samples = frame.inputBuffer.getChannelData(0)
      const pcm = toPcm16(samples, audio.sampleRate)
      micLevel.current = level(samples)
      const b = barge.current
      if ((player.current?.pending() ?? 0) > 0) {
        // Socrates is playing: nothing goes to the backend unless the student talks over him.
        const ms = (samples.length / audio.sampleRate) * 1000
        b.preRoll.push({ pcm, ms })
        while (b.preRoll.reduce((sum, chunk) => sum + chunk.ms, 0) - b.preRoll[0].ms >= BARGE_IN.preRollMs) b.preRoll.shift()
        b.loudMs = demoLevel(micLevel.current) >= BARGE_IN.on ? b.loudMs + ms : 0
        if (b.loudMs < BARGE_IN.holdMs) return
        cutOff()
        b.preRoll.forEach(chunk => ws.send(chunk.pcm))
        barge.current = { loudMs: 0, preRoll: [] }
        return
      }
      if (b.preRoll.length || b.loudMs) barge.current = { loudMs: 0, preRoll: [] }
      ws.send(pcm)
      hearSpeech(demoLevel(micLevel.current), performance.now())
    }
    source.connect(node)
    node.connect(audio.destination)
  }, [cutOff, finishing, hearSpeech, onMessage, publish, stop, view.id])

  return { finishing, status, caption, heard, error, ended, level: levelNow, active: status !== 'off', start, stop }
}

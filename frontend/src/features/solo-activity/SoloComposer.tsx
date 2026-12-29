import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useT } from '../../i18n/useT'
import { IconButton } from '../../ui'
import { answerExcess, AnswerTooLong } from './answerLimit'
import { afterEdit, afterSend, applyResults, newDictation, type Dictation, type SpeechSegment } from './dictationPlacement'
import { dropSentSoloDraft, soloDraftKey, unsentSoloDraft, writeSoloDraft } from './soloDraft'
import { can, type SoloAttemptView, type SoloSendMessageBody } from './soloView'
import { useSoloArrived } from './useSoloArrived'
import { useSoloSpeechInput, type SpeechNote } from './useSoloSpeechInput'
import { HobermanSphere } from './voice/HobermanSphere'
import type { VoiceEntry } from './voice/VoiceMode'

const VOICE_NOTE: Record<SpeechNote, string> = {
  network: 'composer.voiceNetwork',
  denied: 'composer.voiceDenied',
  noMic: 'composer.voiceNoMic',
  noSpeech: 'composer.voiceNoSpeech',
  language: 'composer.voiceLanguage',
  other: 'composer.voiceOther',
  hidden: 'composer.voiceHidden',
}

type Props = {
  view: SoloAttemptView
  pending: boolean
  finishing?: boolean
  sending?: boolean
  voiceEntry?: VoiceEntry
  onSend(body: SoloSendMessageBody): Promise<boolean>
  /** 整理我的想法: a new summary card from what was said since the last one (refresh_summary) */
  onSummarize?(): void
  /** On a phone, the 老師的資料／查一查 buttons right above the answer box (SoloSide puts them there) */
  dock?: ReactNode
}

/** Whether SoloComposer draws anything for this view. When it does not (確認想法, 回顧, 最後反思),
 * the page puts the phone's 老師的資料／查一查 dock on its own instead of inside it. */
export function composerShown(view: SoloAttemptView): boolean {
  // Waiting students can prepare the next message. Sending still requires a server action.
  return view.state === 'tutor_unavailable' || view.state === 'awaiting_tutor' || can(view, 'send_message')
}

export function SoloComposer({ view, pending, finishing = false, sending = false, voiceEntry, onSend, onSummarize, dock = null }: Props) {
  const { t, locale } = useT('solo')
  const draftKey = soloDraftKey(view.id, view.scenario_index)
  const [text, setText] = useState(() => unsentSoloDraft(view))
  const [reviseHint, setReviseHint] = useState<NonNullable<SoloSendMessageBody['revise_hint']> | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const canSend = can(view, 'send_message')
  // Where the spoken words sit in the box; null when not dictating. They go at the student's
  // cursor, a guess that is still changing is replaced in place, and typing or moving the cursor
  // while the microphone listens neither stops it nor loses words. Sending ends it: a later guess
  // must not refill a box that was just sent.
  const dictation = useRef<Dictation | null>(null)
  // The cursor as last seen, for when the box is not focused (reading it from a box that is not
  // focused is not reliable once its text was changed from code).
  const caretRef = useRef(0)
  // An input method (注音, 拼音) is composing in the box: setting the text from code now would cut
  // the composition off, so what is heard waits and is placed once the composition is done.
  const composing = useRef(false)
  const waiting = useRef<SpeechSegment[] | null>(null)
  // Everything heard in this listening session so far, for placing a send in it (afterSend).
  const heardRef = useRef<SpeechSegment[]>([])
  // A message is on its way and the microphone is still open (an iPhone): words heard meanwhile
  // wait until the box has been emptied, then go into it.
  const holding = useRef(false)
  function place(segments: SpeechSegment[]) {
    const state = dictation.current
    const input = inputRef.current
    if (!state || !input) return
    const caret = document.activeElement === input ? (input.selectionStart ?? input.value.length) : caretRef.current
    const placed = applyResults(state, input.value, caret, segments)
    dictation.current = placed.state
    caretRef.current = placed.caret
    // Draw now: the browser moves the cursor to the end whenever the text is set from code, so it
    // is put back right away, and the next event finds the box already up to date.
    flushSync(() => updateText(placed.text))
    if (document.activeElement === input) input.setSelectionRange(placed.caret, placed.caret)
  }
  // Which listening session the dictation state belongs to: the browser ends one by itself after
  // a while and the next starts counting sentences from the beginning.
  const sessionRef = useRef(0)
  const speech = useSoloSpeechInput(locale, (segments, session) => {
    if (session !== sessionRef.current) {
      sessionRef.current = session
      if (dictation.current) dictation.current = newDictation()
    }
    heardRef.current = segments
    if (composing.current || holding.current) waiting.current = segments
    else place(segments)
  })
  function compositionDone() {
    composing.current = false
    // After this event the input method has written its final text into the box.
    window.setTimeout(() => {
      const segments = waiting.current
      waiting.current = null
      if (segments && !composing.current) place(segments)
    }, 0)
  }
  // Some input methods and browsers never report the end of a composition (the box loses focus in
  // the middle of it): the next input event or a blur says it is over, so spoken words are never
  // held back for good.
  function noCompositionNow() {
    if (composing.current) compositionDone()
  }
  function toggleDictation() {
    const starting = !speech.recording
    const input = inputRef.current
    if (starting) {
      dictation.current = newDictation()
      heardRef.current = []
      sessionRef.current = 0
      caretRef.current = input?.selectionStart ?? text.length
    }
    speech.toggle()
    // Pressing the microphone moves the cursor to the button. Put it back where it was, so the
    // student sees it travel with the words and keeps it when dictation ends. On a touch screen,
    // focusing would raise the keyboard over the dictation: inputmode=none gives the cursor
    // without it (set here, before focusing, so the keyboard never flashes up); tapping the box
    // or the end of dictation brings it back, so typing works again.
    if (!input) return
    if ((starting || speech.paused) && !window.matchMedia?.('(pointer: fine)').matches) input.setAttribute('inputmode', 'none')
    input.focus()
    input.setSelectionRange(caretRef.current, caretRef.current)
  }
  useEffect(() => {
    if (!speech.recording || speech.paused) inputRef.current?.removeAttribute('inputmode')
  })
  // Tapping the box while it listens means the student wants to type: let the keyboard up. Focus
  // again so the phone notices the input mode changed; listening goes on.
  function wantKeyboard() {
    const input = inputRef.current
    if (!speech.recording || !input?.hasAttribute('inputmode')) return
    input.removeAttribute('inputmode')
    input.blur()
    input.focus()
  }

  // The tutor's reply re-enables the box: put the cursor back so the student can keep typing
  // without touching the mouse. Only on a device with a mouse or trackpad (a touch screen would
  // raise the keyboard by itself), and only after this student sent something.
  const wasDisabled = useRef(false)
  const sentRef = useRef(false)
  const drafting = !pending && (finishing || view.state === 'awaiting_tutor')
  const boxDisabled = pending || (!canSend && !drafting)
  useEffect(() => {
    if (boxDisabled) {
      wasDisabled.current = true
      return
    }
    if (!wasDisabled.current) return
    wasDisabled.current = false
    if (!sentRef.current) return
    sentRef.current = false
    if (!window.matchMedia?.('(pointer: fine)').matches) return
    // Do not pull the cursor away from another field the student has moved to meanwhile.
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== inputRef.current && active.matches('input, textarea, select, [contenteditable]')) return
    inputRef.current?.focus()
  }, [boxDisabled])

  // Sent before this page was reloaded, left or cut off, and stored since.
  useSoloArrived(view, pending, arrived => {
    dropSentSoloDraft(draftKey, arrived)
    if (text.trim() !== arrived) return
    setText('')
    caretRef.current = 0
    setReviseHint(null)
  })

  // The first message of a scenario is the student's own answer, in the same box.
  const answering = view.state === 'answering'
  // X2: the retry lives in the conversation; here only a note that answering resumes later.
  if (view.state === 'tutor_unavailable') {
    return <section className="solo-composer" data-feedback-avoid="">{dock}<p className="solo-composer__paused">{t('composer.unavailablePlaceholder')}</p></section>
  }

  if (!composerShown(view)) return null

  const disabled = pending || finishing || !canSend
  const tooLong = answerExcess(text) > 0
  async function submit() {
    const message = text.trim()
    if (!message || disabled || tooLong) return
    const body: SoloSendMessageBody = { text: message }
    if (view.revising && reviseHint) body.revise_hint = reviseHint
    // Dictation no longer stops by itself: end it, or later words would land after the send. On an
    // iPhone it cannot be started again soon after it ended (it comes back silent), so it stays
    // open instead: what was heard so far is the message, the next words go to the next one.
    const stayOpen = speech.keepsListening && speech.recording
    if (stayOpen) {
      dictation.current = afterSend(heardRef.current)
      holding.current = true
    } else {
      speech.stop()
      dictation.current = null
    }
    waiting.current = null
    sentRef.current = true
    const sent = await onSend(body)
    if (!sent) sentRef.current = false
    if (sent) {
      // Left and come back meanwhile, the student may have begun the next message: only this one goes.
      dropSentSoloDraft(draftKey, message)
      // Drawn now, so that words held back meanwhile are placed into an empty box.
      flushSync(() => setText(''))
      caretRef.current = 0
      // The composer outlives the confirmation that follows; a later 不太對 starts fresh.
      setReviseHint(null)
    }
    holding.current = false
    const late = waiting.current
    if (stayOpen && late && dictation.current && !composing.current) {
      waiting.current = null
      place(late)
    }
  }

  function updateText(next: string) {
    setText(next)
    writeSoloDraft(draftKey, next)
  }

  const quick: Array<{ value: NonNullable<SoloSendMessageBody['revise_hint']>; label: string }> = [
    { value: 'stance', label: t('revise.quickPosition') },
    { value: 'reason', label: t('revise.quickReason') },
    { value: 'condition', label: t('revise.quickConditions') },
    { value: 'changed_mind', label: t('revise.quickChanged') },
  ]
  function chooseHint(value: NonNullable<SoloSendMessageBody['revise_hint']>) {
    const next = reviseHint === value ? null : value
    setReviseHint(next)
    // A quick option only adds structured metadata. Keep the student's own words intact and
    // put the cursor back where they were writing.
    window.requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }

  const selectedHint = quick.find(option => option.value === reviseHint)?.label
  // 只放當下動作的回饋（送出中、草稿等上一句、已選的快速選項）；常駐說明都拿掉了
  const hint = sending
    ? t('composer.sendingHint')
    : drafting ? t('composer.finishing')
    : selectedHint ? t('revise.selectedHint', { option: selectedHint }) : null
  const sendDisabled = disabled || !text.trim() || tooLong

  const label = <label htmlFor="solo-answer">{view.revising ? t('revise.label') : answering ? t('composer.answerLabel') : t('composer.label')}</label>

  // data-feedback-avoid：意見回饋按鈕浮在輸入區上方
  // --voice-entry: on phones the sphere takes the idle dictation microphone's place; a site
  // without voice mode has no sphere, so the microphone stays (solo.css).
  return <section className={voiceEntry ? 'solo-composer solo-composer--voice-entry' : 'solo-composer'} data-feedback-avoid="">
    {dock}
    {view.revising && canSend && <div className="solo-composer__quick" role="group" aria-label={t('revise.quickLabel')}>
      <strong>{t('revise.quickPrompt')}</strong>
      {quick.map(option => <button
        key={option.value}
        type="button"
        className="solo-chip"
        aria-pressed={reviseHint === option.value}
        disabled={disabled}
        onClick={() => chooseHint(option.value)}
      >{reviseHint === option.value && <span aria-hidden="true">✓</span>}{option.label}</button>)}
    </div>}
    {onSummarize && can(view, 'refresh_summary')
      ? <div className="solo-composer__head">
        {label}
        <button className="solo-secondary" type="button" disabled={pending || finishing} onClick={onSummarize}>{t('refreshSummary')}</button>
      </div>
      : label}
    <div className="solo-composer__entry">
      <textarea
        ref={inputRef}
        id="solo-answer"
        value={text}
        aria-invalid={tooLong || undefined}
        aria-describedby={tooLong ? 'solo-answer-limit' : undefined}
        disabled={boxDisabled}
        placeholder={drafting ? t('composer.draft') : disabled ? t('composer.waitingPlaceholder') : answering ? t('composer.answerPlaceholder') : t('composer.placeholder')}
        onChange={event => {
          if (dictation.current) dictation.current = afterEdit(dictation.current, text, event.target.value)
          caretRef.current = event.target.selectionStart
          if (!(event.nativeEvent as InputEvent).isComposing) noCompositionNow()
          updateText(event.target.value)
        }}
        onSelect={event => { caretRef.current = event.currentTarget.selectionStart }}
        onClick={wantKeyboard}
        onBlur={noCompositionNow}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={compositionDone}
        onKeyDown={event => {
          // fb003: Enter sends, Shift+Enter starts a new line. Enter that picks an IME candidate
          // (注音、拼音) is the input method's, not a send.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          void submit()
        }}
      />
      {speech.supported && <button
        className="solo-composer__voice"
        type="button"
        aria-label={!speech.recording ? t('composer.voice') : speech.keepsListening ? t(speech.paused ? 'composer.resumeVoice' : 'composer.pauseVoice') : t('composer.stopVoice')}
        aria-pressed={speech.recording && !speech.paused}
        disabled={disabled || (speech.cooling > 0 && !speech.recording)}
        onClick={toggleDictation}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
      </button>}
      {voiceEntry && <IconButton
        className="solo-composer__voice-mode"
        label={t('voice.start')}
        disabled={disabled || !voiceEntry.startable}
        onClick={voiceEntry.startFull}
      >
        <HobermanSphere status="off" level={() => 0} tone="dark" />
      </IconButton>}
      {canSend && <button className="solo-composer__send" type="button" aria-label={t('composer.send')} disabled={sendDisabled} onClick={() => { void submit() }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
      </button>}
    </div>
    <AnswerTooLong text={text} id="solo-answer-limit" />
    {speech.recording && !speech.paused && <p className="solo-composer__hint solo-composer__listening" role="status">{t(speech.keepsListening ? 'composer.voiceListeningOpen' : 'composer.voiceListening')}</p>}
    {speech.paused && <p className="solo-composer__hint solo-composer__voice-paused" role="status">{t('composer.voicePaused')}</p>}
    {speech.note && !speech.recording && <p className="solo-composer__hint solo-composer__voice-note" role="status">{t(VOICE_NOTE[speech.note])}</p>}
    {speech.cooling > 0 && !speech.recording && <p className="solo-composer__hint solo-composer__voice-cooling" role="status">{t('composer.voiceCooling', { seconds: speech.cooling })}</p>}
    {/* 輸入框下面不放常駐小字（12/14）：平常、第一次回答、修改整理時這裡都是空的 */}
    {hint && <p className="solo-composer__hint">{hint}</p>}
  </section>
}

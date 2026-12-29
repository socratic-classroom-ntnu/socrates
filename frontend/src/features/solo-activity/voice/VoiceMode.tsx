import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/useT'
import { IconButton } from '../../../ui'
import { useFloatingVoiceCard } from './useFloatingVoiceCard'
import { HobermanSphere } from './HobermanSphere'
import { MaximizeIcon, MinimizeIcon, MoonIcon, SunIcon } from './VoiceIcons'
import type { SoloAttemptView } from '../soloView'
import { micAllowed, useSoloVoice, type VoiceSaid, type VoiceStatus } from './useSoloVoice'

const STATUS_KEY: Record<Exclude<VoiceStatus, 'off'>, string> = {
  connecting: 'voice.connecting',
  listening: 'voice.listening',
  thinking: 'voice.thinking',
  speaking: 'voice.speaking',
}

/** Why the backend hands back to typing, as said in the reader's language (voice.end). The text it
 * sends along is Chinese, and only shown for a reason not listed here. */
const END_REASONS = ['done', 'capped', 'ended', 'quota', 'disabled', 'idle', 'error']

/** One star polygon {count/step} of the Hoberman sphere, as SVG points around (0, 0). */
/** Voice mode for the solo dialogue: the entry, the 蘇格拉底 card and the full screen.
 *
 * Shown only when the 後台 switch is on with its key set (public-config) and the backend offers a
 * spoken step; the microphone itself is open only while ``available_actions`` allow it. The card
 * goes into ``slot`` (the left column under the scenario, Figma 749:324) when the page gives one;
 * the full screen covers the page wherever the card is. */
const silent = () => 0

/** The full screen's ground, light (Figma V07–V09) or dark (Figma 「淺深背景」), kept for this browser. */
const THEME_KEY = 'solo:voice-theme'
type Theme = 'light' | 'dark'
function savedTheme(): Theme {
  try { return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}
function saveTheme(theme: Theme) {
  try { window.localStorage.setItem(THEME_KEY, theme) } catch { /* not remembered, still switched */ }
}

const COMPOSER_KEY: Record<Exclude<VoiceStatus, 'off'>, string> = {
  connecting: 'voice.composerConnecting',
  listening: 'voice.composerListening',
  thinking: 'voice.composerThinking',
  speaking: 'voice.composerSpeaking',
}

export type VoiceEntry = { startable: boolean; startFull: () => void }

/**
 * 語音模式（Figma 749:324）：能說話時，「蘇格拉底」卡一直放在頁面給的左欄位置（V01、V06），點球體或
 * 「全螢幕」開始。語音開著時，輸入框換成狀態列與「切換回文字模式」（Fizzy 12/05：打字會跟語音模型
 * 脫節，所以收起打字框、麥克風與送出）。`composer` 是不用語音時的輸入框。
 */
export function VoiceMode({ view, onView, onSaid, onLeft, slot = null, dock = null, barSlot = null, composer = null, practice = false }: {
  view: SoloAttemptView
  onView: (view: SoloAttemptView) => void
  /** What was said since the last view, for the chat (useSoloVoice). */
  onSaid?: (said: VoiceSaid) => void
  /** Voice was left (切換回文字模式, a lost connection): the page reads the attempt again. */
  onLeft?: () => void | Promise<void>
  /** 我的練習: names what is gone when the dialogue can no longer be used. */
  practice?: boolean
  slot?: HTMLElement | null
  /** On a phone, the 老師的資料／查一查 buttons the composer carries; the status bar carries them in its place. */
  dock?: ReactNode
  /** Where the status bar goes instead of in place, when a card with its own bottom buttons is above it */
  barSlot?: HTMLElement | null
  /** The typing composer: given the voice entry for its sphere button, and whether voice is still finishing. */
  composer?: ReactNode | ((entry: VoiceEntry | undefined, finishing: boolean) => ReactNode)
}) {
  const { t } = useT('solo')
  const voice = useSoloVoice(view, onView, onSaid, onLeft)
  const [wantsFull, setWantsFull] = useState(false)
  const full = wantsFull && voice.active
  const cardRef = useFloatingVoiceCard(voice.active, full)
  const [theme, setTheme] = useState<Theme>(savedTheme)
  function switchTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    saveTheme(next)
  }
  const dark = full && theme === 'dark'
  // A lasting refusal holds for this page. A specific end reason takes precedence over a socket
  // error; a bare 4409 (not at this moment of the attempt) leaves the entry for the next step.
  const reason = voice.ended?.reason
  const refused = reason === undefined
    ? voice.error === 'forbidden'
    : reason === 'disabled' || reason === 'quota' || reason === 'unavailable'
  // The card stays in the left column while voice is offered at all; it starts only when the
  // backend offers a spoken step (not while Socrates is still replying to a typed message).
  const offered = view.voice_available && !refused
  const startable = !voice.finishing && micAllowed(view)
  const ended = reason === 'unavailable' ? t(practice ? 'practiceUnavailable' : 'dialogueUnavailable')
    : reason === 'practice_quota' ? t('common:errors.PRACTICE_DAILY_LIMIT')
    : reason && END_REASONS.includes(reason) ? t(`voice.end.${reason}`)
    : voice.ended?.text
  const error = voice.error === 'micLost' ? t('composer.voiceNoMic')
    : voice.error === 'forbidden' ? t('voice.unavailable')
    : voice.error && t(`voice.${voice.error}`)
  const note = voice.active ? null : error ?? ended

  // On phones a long conversation scrolls behind the sticky composer. A new note alone
  // doesn't resize the timeline, so its usual follow-latest observer won't reveal the note.
  const noteRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const column = noteRef.current?.closest<HTMLElement>('.solo-conversation')
    if (column && window.matchMedia?.('(max-width: 767px)').matches) {
      column.scrollTop = column.scrollHeight
    }
  }, [note])

  function begin(fullscreen: boolean) {
    setWantsFull(fullscreen)
    void voice.start()
  }

  const statusText = voice.status === 'off' ? '' : t(STATUS_KEY[voice.status])
  const card = voice.active
    ? <section
      ref={cardRef}
      className={full ? `solo-voice solo-voice--full${dark ? ' solo-voice--dark' : ''}` : 'solo-voice'}
      aria-label={t('voice.panel')}
      role={full ? 'dialog' : 'region'}
      aria-modal={full ? true : undefined}
    >
      {/* Figma V07–V09: full screen has no title, only the minimize icon in the top-right corner;
          the light/dark switch sits beside it (not in Figma yet). */}
      {full
        ? <div className="solo-voice__corner">
          <button
            type="button"
            role="switch"
            className="solo-voice__theme"
            aria-checked={theme === 'dark'}
            aria-label={t('voice.darkTheme')}
            title={t('voice.darkTheme')}
            onClick={switchTheme}
          >
            <span className="solo-voice__theme-sun"><SunIcon /></span>
            <span className="solo-voice__theme-moon"><MoonIcon /></span>
            <span className="solo-voice__theme-thumb" aria-hidden="true" />
          </button>
          <IconButton
            className="solo-voice__minimize"
            label={t('voice.exitFullscreen')}
            title={t('voice.exitFullscreen')}
            onClick={() => setWantsFull(false)}
          ><MinimizeIcon /></IconButton>
        </div>
        : <div className="solo-voice__head">
          <strong>{t('voice.who')}</strong>
          <IconButton tone="quiet" className="solo-voice__toggle" label={t('voice.fullscreen')} title={t('voice.fullscreen')} onClick={() => setWantsFull(true)}>
            <MaximizeIcon size={20} />
          </IconButton>
        </div>}
      <HobermanSphere status={voice.status} level={voice.level} tone={full && !dark ? 'light' : 'dark'} />
      <p className="solo-voice__status" aria-live="polite">{statusText}</p>
      {/* Full screen shows what Socrates is saying below the sphere, the summary included. */}
      {full && voice.caption && <p className="solo-voice__caption">{voice.caption}</p>}
      {voice.heard && voice.status === 'thinking' && <p className="solo-voice__heard">{t('voice.youSaid', { text: voice.heard })}</p>}
    </section>
    : offered
      ? <div className="solo-voice solo-voice--idle">
        <div className="solo-voice__head">
          <strong>{t('voice.who')}</strong>
          <IconButton tone="quiet" className="solo-voice__toggle" label={t('voice.fullscreen')} title={t('voice.fullscreen')} disabled={!startable} onClick={() => begin(true)}>
            <MaximizeIcon size={20} />
          </IconButton>
        </div>
        <button type="button" className="solo-voice__start" aria-label={t('voice.start')} title={t('voice.enterHint')} disabled={!startable} onClick={() => begin(false)}>
          <HobermanSphere status="off" level={silent} tone="dark" />
        </button>
      </div>
      : null

  const bar = <section className="solo-composer solo-composer--voice" data-feedback-avoid={barSlot ? undefined : ''}>
    {dock}
    <span className="solo-composer__voice-label">{t('composer.label')}</span>
    <div className="solo-composer__entry">
      <p className="solo-composer__voice-status" aria-live="polite">
        {voice.status !== 'off' && t(COMPOSER_KEY[voice.status])}
      </p>
      <button type="button" className="solo-composer__to-text" onClick={() => { setWantsFull(false); voice.stop() }}>
        {t('voice.toText')}
      </button>
    </div>
  </section>

  return <>
    {card && (slot && !full ? createPortal(card, slot) : card)}
    {note && <div ref={noteRef} className="solo-voice-entry" data-feedback-avoid=""><p className="solo-voice-entry__note" role="status">{note}</p></div>}
    {voice.active
      ? barSlot ? createPortal(bar, barSlot) : bar
      : typeof composer === 'function'
        ? composer(offered ? { startable, startFull: () => begin(true) } : undefined, voice.finishing)
        : composer}
  </>
}

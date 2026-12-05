import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/useT'
import { useFeatures } from '../../../shared/publicConfig'
import { IconButton } from '../../../ui'
import type { SoloAttemptView } from '../soloView'
import minimizeIcon from './minimize.svg'
import { micAllowed, useSoloVoice, type VoiceStatus } from './useSoloVoice'

const STATUS_KEY: Record<Exclude<VoiceStatus, 'off'>, string> = {
  connecting: 'voice.connecting',
  listening: 'voice.listening',
  thinking: 'voice.thinking',
  speaking: 'voice.speaking',
}

/** One star polygon {count/step} of the Hoberman sphere, as SVG points around (0, 0). */
function star(count: number, step: number, radius: number, turn: number): string {
  const points: string[] = []
  for (let i = 0; i < count; i += 1) {
    const angle = turn + (2 * Math.PI * ((i * step) % count)) / count
    points.push(`${(radius * Math.cos(angle)).toFixed(2)},${(radius * Math.sin(angle)).toFixed(2)}`)
  }
  return points.join(' ')
}

const LAYERS = [
  { count: 12, step: 5, radius: 34, turn: 0 },
  { count: 9, step: 4, radius: 30, turn: 0.35 },
  { count: 7, step: 3, radius: 26, turn: 0.9 },
]

/** The wireframe Hoberman sphere of the Figma 「語音模式」 frames: folded while listening, turning
 * while thinking, and opening with the loudness while Socrates speaks. */
function Sphere({ status, loudness }: { status: VoiceStatus; loudness: number }) {
  const open = status === 'speaking' ? 1.12 + loudness * 0.3 : status === 'listening' ? 0.92 + loudness * 0.15 : 1
  return <svg className={`solo-voice__sphere solo-voice__sphere--${status}`} viewBox="-50 -50 100 100" aria-hidden="true">
    <circle className="solo-voice__ring" r="46" />
    <circle className="solo-voice__ring solo-voice__ring--inner" r="43" />
    <g className="solo-voice__frame" style={{ transform: `scale(${open.toFixed(3)})` }}>
      {LAYERS.map(layer => <polygon key={layer.count} points={star(layer.count, layer.step, layer.radius, layer.turn)} />)}
    </g>
  </svg>
}

/** Voice mode for the solo dialogue: the entry, the 蘇格拉底 card and the full screen.
 *
 * Shown only when the 後台 switch is on with its key set (public-config) and the backend offers a
 * spoken step; the microphone itself is open only while ``available_actions`` allow it. The card
 * goes into ``slot`` (the left column under the scenario, Figma 749:324) when the page gives one;
 * the full screen covers the page wherever the card is. */
const COMPOSER_KEY: Record<Exclude<VoiceStatus, 'off'>, string> = {
  connecting: 'voice.composerConnecting',
  listening: 'voice.composerListening',
  thinking: 'voice.composerThinking',
  speaking: 'voice.composerSpeaking',
}

/**
 * 語音模式（Figma 749:324）：能說話時，「蘇格拉底」卡一直放在頁面給的左欄位置（V01、V06），點球體或
 * 「全螢幕」開始。語音開著時，輸入框換成狀態列與「切換回文字模式」（Fizzy 12/05：打字會跟語音模型
 * 脫節，所以收起打字框、麥克風與送出）。`composer` 是不用語音時的輸入框。
 */
export function VoiceMode({ view, onView, slot = null, composer = null }: {
  view: SoloAttemptView
  onView: (view: SoloAttemptView) => void
  slot?: HTMLElement | null
  composer?: ReactNode
}) {
  const { t } = useT('solo')
  const { features } = useFeatures()
  const voice = useSoloVoice(view, onView)
  const [full, setFull] = useState(false)
  // #281: a private practice that has become unavailable offers no voice until the page reloads.
  const unavailable = voice.ended?.reason === 'unavailable'
  const offered = features.voice_mode === true && micAllowed(view) && !unavailable
  const ended = unavailable ? t('practiceUnavailable')
    : voice.ended?.reason === 'practice_quota' ? t('common:errors.PRACTICE_DAILY_LIMIT')
    : voice.ended?.text
  const note = !voice.active ? (voice.error ? t(`voice.${voice.error}`) : ended) : null

  function begin(fullscreen: boolean) {
    setFull(fullscreen)
    void voice.start()
  }

  const statusText = voice.status === 'off' ? '' : t(STATUS_KEY[voice.status])
  const card = voice.active
    ? <section
      className={full ? 'solo-voice solo-voice--full' : 'solo-voice'}
      aria-label={t('voice.panel')}
      role={full ? 'dialog' : 'region'}
      aria-modal={full ? true : undefined}
    >
      {/* Figma V07–V09: full screen has no title, only the minimize icon in the top-right corner. */}
      {full
        ? <IconButton
          className="solo-voice__minimize"
          label={t('voice.exitFullscreen')}
          title={t('voice.exitFullscreen')}
          onClick={() => setFull(false)}
        ><img src={minimizeIcon} alt="" width={22} height={22} /></IconButton>
        : <div className="solo-voice__head">
          <strong>{t('voice.who')}</strong>
          <button type="button" className="solo-voice__toggle" onClick={() => setFull(true)}>
            <span aria-hidden="true">↗ </span>{t('voice.fullscreen')}
          </button>
        </div>}
      <Sphere status={voice.status} loudness={voice.loudness} />
      <p className="solo-voice__status" aria-live="polite">{statusText}</p>
      {/* Full screen shows what Socrates is saying below the sphere, the summary included. */}
      {full && voice.caption && <p className="solo-voice__caption">{voice.caption}</p>}
      {voice.heard && voice.status === 'thinking' && <p className="solo-voice__heard">{t('voice.youSaid', { text: voice.heard })}</p>}
    </section>
    : offered
      ? <div className="solo-voice solo-voice--idle">
        <div className="solo-voice__head">
          <strong>{t('voice.who')}</strong>
          <button type="button" className="solo-voice__toggle" onClick={() => begin(true)}>
            <span aria-hidden="true">↗ </span>{t('voice.fullscreen')}
          </button>
        </div>
        <button type="button" className="solo-voice__start" aria-label={t('voice.start')} title={t('voice.enterHint')} onClick={() => begin(false)}>
          <Sphere status="off" loudness={0} />
        </button>
      </div>
      : null

  return <>
    {card && (slot && !full ? createPortal(card, slot) : card)}
    {note && <div className="solo-voice-entry"><p className="solo-voice-entry__note" role="status">{note}</p></div>}
    {voice.active
      ? <section className="solo-composer solo-composer--voice" data-feedback-avoid="">
        <span className="solo-composer__voice-label">{t('composer.label')}</span>
        <div className="solo-composer__entry">
          <p className="solo-composer__voice-status" aria-live="polite">
            {voice.status !== 'off' && t(COMPOSER_KEY[voice.status])}
          </p>
          <button type="button" className="solo-composer__to-text" onClick={() => { setFull(false); voice.stop() }}>
            {t('voice.toText')}
          </button>
        </div>
      </section>
      : composer}
  </>
}

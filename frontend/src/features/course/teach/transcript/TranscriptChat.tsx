import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { formatDateTime } from '../../../../i18n/format'
import { useT } from '../../../../i18n/useT'
import { classNames } from '../../../../ui/classNames'
import { MarkTags } from './MarkTags'
import { PendingSummary, ReviewSection } from './TranscriptCards'
import { buildChat, messageIds, stageOf, type Attempt, type ChatItem, type Message, type Stop } from './transcriptModel'
import { firstChar, stageLabel, type T } from './transcriptText'
import type { Focus, Mark } from '../analysis/types'
import { quoteKey, TranslationContext, useOriginalLang, useReading, useScenarioName } from './translation'
import translationStyles from './translation.module.css'

// As the student's own timeline does (SoloTimeline): within this far of the bottom the reader is "at the bottom".
const FOLLOW_LATEST_THRESHOLD = 96
// The reader is "in" the scenario whose start has scrolled past this share of the view's height from the top.
const VIEW_LINE = 0.3
// A jump's scrolling is not the reader's: it is ignored until the browser says it stopped, or after this long where it does not say.
const JUMP_SETTLE_MS = 1000

/** Where a jump lands. Written as one function so a later one can aim at a sentence instead of a scenario's start. */
export function scrollToTarget(container: HTMLElement, target: HTMLElement) {
  // Smooth, so the reader sees how far the scenario was and which way; not for whoever asked their system for less motion.
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  container.scrollTo({ top: Math.max(0, target.offsetTop - 12), behavior: reduced ? 'auto' : 'smooth' })
}

// Where each stop starts in the chat: a scenario's board, and the review's section once it has begun.
const STOP_STARTS = '[data-scenario], [data-review]'
const stopOf = (start: HTMLElement): Stop => start.dataset.review !== undefined ? 'review' : Number(start.dataset.scenario)
const stopSelector = (stop: Stop) => stop === 'review' ? '[data-review]' : `[data-scenario="${stop}"]`

const messageRow = (container: HTMLElement, messageId: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]')).find(row => row.dataset.messageId === messageId) ?? null

/** The stop the reader is in: the last one whose start is above the view line; at the bottom, the latest one. */
function stopInView(container: HTMLElement, atBottom: boolean): Stop | null {
  const starts = Array.from(container.querySelectorAll<HTMLElement>(STOP_STARTS))
  if (starts.length === 0) return null
  if (atBottom) return stopOf(starts[starts.length - 1])
  const line = container.scrollTop + container.clientHeight * VIEW_LINE
  let found = starts[0]
  for (const start of starts) if (start.offsetTop <= line) found = start
  return stopOf(found)
}

export type ChatHandle = { jumpTo(stop: Stop): void; jumpToMessage(messageId: string): void }

type Props = {
  attempt: Attempt; studentName: string; footer: string; onViewing?(stop: Stop): void
  /** Student messages the tutor marked (需要留意), by message id: the bubble is outlined and names the mark. */
  marked?: Record<string, Mark[]>
  /** A sentence to open the chat at; the quoted part of it is highlighted. */
  focus?: Focus | null
  /** Open at the first scenario instead of the latest message. */
  startAtTop?: boolean
  /** Under the header: what acts on the whole conversation. */
  toolbar?: ReactNode
}

export const TranscriptChat = forwardRef<ChatHandle, Props>(function TranscriptChat({ attempt, studentName, footer, onViewing, marked = {}, focus = null, startAtTop = false, toolbar }, ref) {
  const { t, locale } = useT('teach')
  const nameOf = useScenarioName()
  const read = useReading()
  const langOf = useOriginalLang()
  const shown = useContext(TranslationContext)
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(!startAtTop && focus === null)
  const [unseen, setUnseen] = useState(0)
  const items = buildChat(attempt)
  const ids = messageIds(items)
  // What was there when the chat opened is not new, wherever it opened.
  const seen = useRef<Set<string>>(new Set(ids))
  // A card or a system line can arrive without a message, and a translation changes how long a text is: the reader at the bottom follows that too.
  const readyCount = Object.values(shown?.items ?? {}).filter(item => item.status === 'ready').length
  const growthKey = [...items.map(item => item.key), readyCount].join(':')

  // While a jump scrolls, the stop that was clicked stays the viewed one: the chat cannot always bring a short last
  // scenario to the top, and the frames on the way pass over scenarios nobody asked for.
  const jumping = useRef(false)
  const settle = useRef<number | undefined>(undefined)
  function endJump() {
    jumping.current = false
    window.clearTimeout(settle.current)
  }
  useEffect(() => {
    const container = scroller.current
    container?.addEventListener('scrollend', endJump)
    return () => { container?.removeEventListener('scrollend', endJump); window.clearTimeout(settle.current) }
  }, [])

  useImperativeHandle(ref, () => ({
    jumpTo(stop) {
      const container = scroller.current
      const target = container?.querySelector<HTMLElement>(stopSelector(stop))
      if (!container || !target) return
      onViewing?.(stop)
      jumping.current = true
      window.clearTimeout(settle.current)
      settle.current = window.setTimeout(endJump, JUMP_SETTLE_MS)
      scrollToTarget(container, target)
    },
    jumpToMessage(messageId) {
      const container = scroller.current
      const target = container && messageRow(container, messageId)
      if (container && target) scrollToTarget(container, target)
    },
  }))

  // A quote opened from the analysis lands on its sentence, with some of what came before it in view.
  // Translations that arrive later move the texts above it: it lands once more, unless the reader scrolled away since.
  const landed = useRef<{ focus: Focus; top: number } | null>(null)
  useLayoutEffect(() => {
    const container = scroller.current
    const target = container && focus && messageRow(container, focus.message_id)
    if (!container || !target) return
    if (landed.current?.focus === focus && Math.abs(container.scrollTop - landed.current.top) > 2) return
    container.scrollTop = Math.max(0, target.offsetTop - container.clientHeight * VIEW_LINE)
    landed.current = { focus, top: container.scrollTop }
  }, [focus, readyCount])

  function toBottom() {
    const container = scroller.current
    if (container) container.scrollTop = container.scrollHeight
  }

  // Whoever is at the bottom follows the new messages; whoever scrolled up is left where they are and told how many came.
  useLayoutEffect(() => {
    if (atBottom.current) {
      toBottom()
      seen.current = new Set(ids)
      setUnseen(0)
    } else {
      setUnseen(ids.filter(id => !seen.current.has(id)).length)
    }
  }, [growthKey])

  function onScroll() {
    const container = scroller.current
    if (!container) return
    atBottom.current = container.scrollHeight - container.scrollTop - container.clientHeight <= FOLLOW_LATEST_THRESHOLD
    if (atBottom.current) {
      seen.current = new Set(ids)
      setUnseen(0)
    }
    if (!jumping.current) {
      const viewing = stopInView(container, atBottom.current)
      if (viewing !== null) onViewing?.(viewing)
    }
  }

  function showNew() {
    atBottom.current = true
    toBottom()
    seen.current = new Set(ids)
    setUnseen(0)
  }

  const stage = stageLabel(t as T, stageOf(attempt))
  const time = (message: Message) => formatDateTime(message.created_at, locale, 'time')
  const system = (text: string, key: string) => <p key={key} className="tc-system"><strong>{t('transcript.system')}</strong>{text}</p>

  const tutorRow = (key: string, text: string, translationKey: string) => <div key={key} className="tc-row tc-row--tutor">
    <span className="tc-avatar tc-avatar--tutor" aria-hidden="true">{t('transcript.socratesMark')}</span>
    <div className="tc-tutor">
      <span className="tc-tutor__name">{t('transcript.socrates')}</span>
      <p className="tc-bubble tc-bubble--tutor" lang={langOf(text)}>{read(text, translationKey)}</p>
    </div>
  </div>

  /** The scenario in the teacher's language: its translation, or the teacher's own words when the student read a translation of them. */
  function boardText(index: number, text: string, scenario: Attempt['scenarios'][number] | undefined) {
    const own = shown && scenario?.original_lang === shown.locale ? scenario.original_text : null
    const words = read('', `text:${index}`) || own
    return words ? { translated: true, text: words } : { translated: false, text }
  }

  /**
   * A student's words. The sentence a quote was opened from is marked: in the translation where the
   * quote's own translation is found in it, else the whole message.
   */
  function said(message: Message, at: Focus | null) {
    const text = read(message.text, `message:${message.id}`)
    if (!at || at.start === undefined || at.end === undefined) return text
    const marked = (whole: string, start: number, end: number) => <>{whole.slice(0, start)}<mark className="tc-quote">{whole.slice(start, end)}</mark>{whole.slice(end)}</>
    if (text === message.text) return marked(text, at.start, at.end)
    const words = read('', quoteKey(at))
    const start = words ? text.indexOf(words) : -1
    return start < 0 ? marked(text, 0, text.length) : marked(text, start, start + words.length)
  }

  function render(item: ChatItem) {
    switch (item.kind) {
      case 'scenario': {
        const first = item.index === 0
        const scenario = attempt.scenarios[item.index]
        const name = nameOf(scenario).text
        const board = boardText(item.index, item.text, scenario)
        return <div key={item.key} data-scenario={item.index} className="tc-scenario">
          <span className="tc-label">{name ? t('transcript.scenarioNamed', { number: item.index + 1, name }) : t('transcript.scenarioLabel', { number: item.index + 1 })}</span>
          <section className="tc-board" aria-label={t(first ? 'transcript.boardFirst' : 'transcript.boardNext')}>
            <p className="tc-board__title">{t(first ? 'transcript.boardFirst' : 'transcript.boardNext')}</p>
            {board.translated ? <p>{board.text}</p> : <p lang={scenario?.text_lang ?? undefined}>{item.text}</p>}
            {!board.translated && scenario?.original_text && <p className={translationStyles.original} lang={scenario.original_lang ?? undefined}>{t('transcript.translation.original', { text: scenario.original_text })}</p>}
            {scenario?.change && <p className="tc-board__change">{t('transcript.boardChange', {
              condition: read(scenario.change.condition, `change:${item.index}`, 'condition'), before: read(scenario.change.before, `change:${item.index}`, 'before'), after: read(scenario.change.after, `change:${item.index}`, 'after'),
            })}</p>}
          </section>
        </div>
      }
      case 'message': {
        const { message } = item
        if (message.role === 'student') {
          const marks = marked[message.id] ?? []
          const focused = focus?.message_id === message.id
          return <div key={item.key} className={classNames('tc-row tc-row--student', focused && 'tc-row--focus')} data-message-id={message.id}>
            <div className="tc-line">
              <time className="tc-time">{time(message)}</time>
              <div className="tc-said">
                {marks.length > 0 && <MarkTags marks={marks} />}
                <p className={classNames('tc-bubble tc-bubble--student', marks.length > 0 && 'tc-bubble--marked')} lang={langOf(message.text, message.locale)}>{said(message, focused ? focus : null)}</p>
              </div>
            </div>
            <span className="tc-avatar tc-avatar--student" aria-hidden="true">{firstChar(studentName)}</span>
          </div>
        }
        return tutorRow(item.key, message.text, `message:${message.id}`)
      }
      case 'lead': return tutorRow(item.key, item.text, `lead:${item.scenario}`)
      case 'reject':
        return system(item.reason
          ? t('transcript.sys.rejectReason', { name: studentName, reason: t(`transcript.reason.${item.reason}`) })
          : t('transcript.sys.reject', { name: studentName }), item.key)
      case 'rejectFinal': return system(t('transcript.sys.reject', { name: studentName }), item.key)
      case 'confirm': return system(t('transcript.sys.confirm', { name: studentName }), item.key)
      case 'budget': return system(t('transcript.sys.budget', { name: studentName }), item.key)
      case 'pending': return <PendingSummary key={item.key} summary={item.summary} scenarioNumber={attempt.scenario_index + 1} />
      case 'review': return <div key={item.key} data-review=""><ReviewSection attempt={attempt} /></div>
      case 'afterSummary': return system(t('transcript.sys.afterSummary', { name: studentName }), item.key)
    }
  }

  return <section className="transcript-chat" aria-label={t('transcript.chatLabel', { name: studentName })}>
    <header className="transcript-chat__head">
      <span className="tc-avatar tc-avatar--gold" aria-hidden="true">{firstChar(studentName)}</span>
      <h2>{t('transcript.chatTitle', { name: studentName })}</h2>
      <span className={stage.className}>{stage.label}</span>
    </header>
    {toolbar}
    <div className="transcript-chat__body">
      <div ref={scroller} className="transcript-chat__scroll" data-testid="transcript-scroll" onScroll={onScroll}>
        {items.map(render)}
      </div>
      {unseen > 0 && <button type="button" className="transcript-chat__new" onClick={showNew}>{t('transcript.newContent', { count: unseen })}</button>}
    </div>
    <footer className="transcript-chat__foot">{footer}</footer>
  </section>
})

import { useT } from '../../i18n/useT'

/** The backend takes at most this many characters in one message (contracts.py SendMessageBody). */
export const ANSWER_LIMIT = 4000

/** How many characters `text` is over the limit, counted on what would be sent (trimmed), by code
 * point as the backend counts; 0 when it fits. */
export function answerExcess(text: string): number {
  const sent = text.trim()
  // Never fewer UTF-16 units than code points: only a long text needs the exact count.
  return sent.length <= ANSWER_LIMIT ? 0 : Math.max(0, [...sent].length - ANSWER_LIMIT)
}

/** Under an answer box holding too much. The text is kept whole: a cut would lose its end unseen. */
export function AnswerTooLong({ text, id }: { text: string; id: string }) {
  const { t } = useT('solo')
  const excess = answerExcess(text)
  if (excess === 0) return null
  return <p id={id} className="solo-too-long" role="status">{t('tooLong', { excess, limit: ANSWER_LIMIT })}</p>
}

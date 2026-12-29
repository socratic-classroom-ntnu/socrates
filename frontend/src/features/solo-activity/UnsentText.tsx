import { useT } from '../../i18n/useT'
import { CopyButton } from '../../ui'

/** What the student had written but never sent, once the activity takes no more answers: it can no
 * longer be sent, so it stays on the page to read and copy. Nothing written, nothing shown. */
export function UnsentText({ text }: { text: string }) {
  const { t } = useT('solo')
  if (!text.trim()) return null
  return <section className="solo-unsent" aria-labelledby="solo-unsent-title">
    <h2 id="solo-unsent-title">{t('unsent.title')}</h2>
    <p>{text}</p>
    <CopyButton text={text} label={t('unsent.copy')} variant="outline" />
  </section>
}

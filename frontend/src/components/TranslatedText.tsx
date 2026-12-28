import { useState } from 'react'
import { useT } from '../i18n/useT'
import styles from './TranslatedText.module.css'

type Props = {
  text: string
  /** What the teacher wrote, when `text` is a translation of it */
  original?: string | null
  /** Who translated it: only the AI's is called a machine translation */
  origin?: string | null
  textLang?: string | null
  originalLang?: string | null
  id?: string
  className?: string
  /** data-* marks for the text itself, not for the line that says it is a translation */
  textData?: Readonly<Record<`data-${string}`, string>>
  /** Given by a page whose one press shows other originals too; otherwise the text keeps its own */
  shown?: boolean
  onToggle?(): void
}

/** The press alone, for an original with no translated paragraph of its own above it. */
export function OriginalToggle({ shown, onToggle }: { shown: boolean; onToggle(): void }) {
  const { t } = useT('common')
  return <p className={styles.source}>
    <button type="button" onClick={onToggle}>{t(shown ? 'translation.showTranslation' : 'translation.showOriginal')}</button>
  </p>
}

/** The teacher's text as this student was given it; a translated one says so and can show the original. */
export function TranslatedText({ text, original, origin, textLang, originalLang, id, className, textData, shown, onToggle }: Props) {
  const { t } = useT('common')
  const [open, setOpen] = useState(false)
  const showing = (shown ?? open) && Boolean(original)
  return <>
    <p {...textData} id={id} className={className} lang={(showing ? originalLang : textLang) ?? undefined}>{showing ? original : text}</p>
    {original && <p className={styles.source}>
      <span>{t(showing ? 'translation.original' : origin === 'ai' ? 'translation.ai' : 'translation.edited')}</span>
      <button type="button" onClick={onToggle ?? (() => setOpen(value => !value))}>
        {t(showing ? 'translation.showTranslation' : 'translation.showOriginal')}
      </button>
    </p>}
  </>
}

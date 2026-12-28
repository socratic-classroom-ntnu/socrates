import { useState } from 'react'
import { useT } from '../../i18n/useT'
import { lookupText } from './materials/selectedWords'
import styles from './ScenarioText.module.css'
import type { SoloScenario } from './soloView'

/** The scenario as this student was given it; a translated one says so and can show the original. */
export function ScenarioText({ scenario, id, className }: { scenario: SoloScenario; id?: string; className?: string }) {
  const { t } = useT('solo')
  const [original, setOriginal] = useState(false)
  const translated = Boolean(scenario.original_text)
  return <>
    <p {...lookupText} id={id} className={className} lang={(original && translated ? scenario.original_lang : scenario.text_lang) ?? undefined}>{original && translated ? scenario.original_text : scenario.text}</p>
    {translated && <p className={styles.source}>
      <span>{t(original ? 'translation.original' : scenario.translation_origin === 'ai' ? 'translation.ai' : 'translation.edited')}</span>
      <button type="button" onClick={() => setOriginal(value => !value)}>
        {t(original ? 'translation.showTranslation' : 'translation.showOriginal')}
      </button>
    </p>}
  </>
}

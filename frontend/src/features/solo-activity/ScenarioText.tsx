import { TranslatedText } from '../../components/TranslatedText'
import { useT } from '../../i18n/useT'
import { lookupText } from './materials/selectedWords'
import type { SoloScenario } from './soloView'
import styles from './ScenarioText.module.css'

/** The scenario as this student was given it; a translated one says so and can show the original,
 * and one that had no translation when they started says why it is not in their language. */
export function ScenarioText({ scenario, id, className }: { scenario: SoloScenario; id?: string; className?: string }) {
  const { t } = useT('solo')
  return <>
    <TranslatedText id={id} className={className} text={scenario.text} original={scenario.original_text}
      origin={scenario.translation_origin} textLang={scenario.text_lang} originalLang={scenario.original_lang} textData={lookupText} />
    {/* Straight after the text: on a phone it folds away with it (solo.css). */}
    {scenario.translation_origin === 'untranslated' && <p className={styles.untranslated}>{t('board.untranslated')}</p>}
  </>
}

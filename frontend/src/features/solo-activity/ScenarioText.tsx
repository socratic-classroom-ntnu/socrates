import { TranslatedText } from '../../components/TranslatedText'
import { lookupText } from './materials/selectedWords'
import type { SoloScenario } from './soloView'

/** The scenario as this student was given it; a translated one says so and can show the original. */
export function ScenarioText({ scenario, id, className }: { scenario: SoloScenario; id?: string; className?: string }) {
  return <TranslatedText id={id} className={className} text={scenario.text} original={scenario.original_text}
    origin={scenario.translation_origin} textLang={scenario.text_lang} originalLang={scenario.original_lang} textData={lookupText} />
}

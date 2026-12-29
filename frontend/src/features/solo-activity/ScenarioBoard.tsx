import { type ReactNode, useEffect, useState } from 'react'
import { useT } from '../../i18n/useT'
import { ScenarioText } from './ScenarioText'
import type { SoloScenario } from './soloView'

type Props = {
  scenario: SoloScenario
  progress?: ReactNode
  // Where voice mode puts its 蘇格拉底 card (Figma 749:324: under the scenario, in this column).
  voice?: ReactNode
  /** Right under the board: a page that frames the dialogue (試答's 🔒 line, Figma 1718-1895) */
  note?: ReactNode
  /** Last in the column: a page that frames the dialogue (試答's 說明框) */
  footer?: ReactNode
  /** A course activity's tabs (情境 / 老師的資料), above everything */
  tabs?: ReactNode
  /** Another tab's content: shown in place of the board, which stays mounted (voice's card lives in it) */
  panel?: ReactNode
}

// fb002: the column holds the scenario, the answer and the progress only; the notes explaining what
// the page does (who wrote the scenario, what the dialogue is for, why confirm) are gone.
export function ScenarioBoard({ scenario, progress = null, voice = null, note = null, footer = null, tabs = null, panel = null }: Props) {
  const { t } = useT('solo')
  // A0m／A1m: on a phone the board is open for the first answer, then folds to its title so the
  // conversation has the room. Desktop always shows the text and hides the toggle (solo.css).
  // fb019: from the second scenario on, the conversation itself opens with the new scenario's
  // text, so the board starts folded there too (the toggle still opens it).
  const answered = Boolean(scenario.answer)
  const unfolded = !answered && scenario.index === 0
  const [open, setOpen] = useState(unfolded)
  useEffect(() => { setOpen(unfolded) }, [scenario.id, unfolded])
  return <aside className={`solo-question${tabs ? ' solo-question--tabs' : ''}`}>
    {tabs}
    {panel}
    <div
      className={`solo-question__content${panel ? ' solo-question__content--away' : ''}`}
      {...(tabs ? { role: 'tabpanel', id: 'solo-side-panel-scenario', 'aria-labelledby': 'solo-side-tab-scenario' } : {})}
    >
    <section className="solo-question__board" aria-labelledby="solo-scenario-title">
      <div className="solo-question__head">
        <h1 id="solo-scenario-title">{t('scenarioTitle', { number: scenario.index + 1 })}</h1>
        <button
          className="solo-question__toggle"
          type="button"
          aria-expanded={open}
          aria-controls="solo-scenario-text"
          aria-label={t(open ? 'board.collapse' : 'board.expand')}
          onClick={() => setOpen(value => !value)}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      </div>
      <ScenarioText key={scenario.id} scenario={scenario} id="solo-scenario-text" className={`solo-question__scenario${open ? '' : ' solo-question__scenario--folded'}`} />
    </section>
    {note}
    {voice}
    {scenario.answer && <section className="solo-choice" aria-label={t('myAnswer')}>
      <div className="solo-choice__head"><h2>{t('myAnswer')}</h2></div>
      <p className="solo-choice__reason">{scenario.answer}</p>
    </section>}
    {progress}
    {footer}
    </div>
  </aside>
}

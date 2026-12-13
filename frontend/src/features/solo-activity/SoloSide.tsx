import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { api, type ActivityMaterial } from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { ChevronDown } from './materials/icons'
import { MaterialsPanel } from './materials/MaterialsPanel'
import type { SoloScenario } from './soloView'
import styles from './materials/Materials.module.css'

export type SideTab = 'scenario' | 'materials'

type Props = {
  activityId: string
  ended: boolean
  scenario: SoloScenario
  /** The left column itself: ScenarioBoard with these tabs on top and, off the 情境 tab, this panel
   * in place of the board (the board stays mounted: voice mode's card lives in it). */
  children(tabs: ReactNode, panel: ReactNode | null): ReactNode
}

/** The dialogue page's left column for a course activity: 情境 / 老師的資料 (design version 1). */
export function SoloSide({ activityId, ended, scenario, children }: Props) {
  const { t } = useT('materials')
  const [tab, setTab] = useState<SideTab>('scenario')
  const [opened, setOpened] = useState<string | null>(null)
  const [items, setItems] = useState<ActivityMaterial[] | null>(null)
  const [failed, setFailed] = useState(false)
  const tabRefs = useRef<Record<SideTab, HTMLButtonElement | null>>({ scenario: null, materials: null })

  const load = useCallback(() => {
    setFailed(false)
    return (api(`/activities/${encodeURIComponent(activityId)}/materials`) as Promise<{ items: ActivityMaterial[] }>)
      .then(list => setItems(list.items), () => setFailed(true))
  }, [activityId])
  useEffect(() => { void load() }, [load])

  const order: SideTab[] = ['scenario', 'materials']
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = order[(order.indexOf(tab) + step + order.length) % order.length]
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  const tabButton = (id: SideTab, label: ReactNode) => <button
    ref={element => { tabRefs.current[id] = element }}
    type="button"
    role="tab"
    id={`solo-side-tab-${id}`}
    aria-selected={tab === id}
    aria-controls={`solo-side-panel-${id}`}
    tabIndex={tab === id ? 0 : -1}
    className={styles.tab}
    onClick={() => setTab(id)}
  >{label}</button>

  const count = items?.length ?? 0
  const tabs = <div role="tablist" aria-label={t('tabs.label')} className={styles.tabs} onKeyDown={onKeyDown}>
    {tabButton('scenario', t('tabs.scenario'))}
    {tabButton('materials', <>{t('tabs.materials')}{count > 0 && <span className={styles.badge} aria-label={t('tabs.count', { count })}>{count}</span>}</>)}
  </div>

  const panel = tab === 'scenario' ? null : <>
    <div className={styles.strip}>
      <span className={styles.stripLabel}>{t('solo:scenarioTitle', { number: scenario.index + 1 })}</span>
      <span className={styles.stripText}>{scenario.text}</span>
      <button type="button" className={styles.stripToggle} aria-label={t('strip.expand')} onClick={() => setTab('scenario')}><ChevronDown /></button>
    </div>
    <div role="tabpanel" id={`solo-side-panel-${tab}`} aria-labelledby={`solo-side-tab-${tab}`} className={styles.panel}>
      <MaterialsPanel
        activityId={activityId}
        items={items}
        failed={failed}
        onRetry={() => { void load() }}
        ended={ended}
        opened={opened}
        onOpen={setOpened}
      />
    </div>
  </>
  return children(tabs, panel)
}

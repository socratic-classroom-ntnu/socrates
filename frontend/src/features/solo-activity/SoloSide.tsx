import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, type ActivityMaterial } from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { BookIcon, LockIcon, SearchIcon } from './materials/icons'
import { MaterialsPanel } from './materials/MaterialsPanel'
import { SearchPanel } from './materials/SearchPanel'
import { SelectionLookup } from './materials/SelectionLookup'
import { SideDrawer, type DrawerHeight } from './materials/SideDrawer'
import { usePhone } from './materials/usePhone'
import { searchStops, useSoloSearch } from './materials/useSoloSearch'
import { ScenarioText } from './ScenarioText'
import type { SoloScenario } from './soloView'
import styles from './materials/Materials.module.css'

export type SideTab = 'scenario' | 'materials' | 'search'

type Props = {
  activityId: string
  ended: boolean
  scenario: SoloScenario
  /** 回到對話，告訴蘇格拉底: where the student answers */
  onTalk(): void
  /** On a phone: where the 老師的資料／查一查 buttons go, right above the answer box */
  dockSlot?: HTMLElement | null
  /** 老師的資料 (default on). 試答 has none: its column is 情境 and 查一查 only. */
  materials?: boolean
  /** Selecting any part of it in what Socrates says does not offer to look it up */
  studentName?: string
  /** The left column itself: ScenarioBoard with these tabs on top and, off the 情境 tab, this panel
   * alone in place of the board (the board stays mounted: voice mode's card lives in it). */
  children(tabs: ReactNode, panel: ReactNode | null): ReactNode
}

/** The dialogue page's left column for a course activity: 情境 / 老師的資料 / 查一查 (design
 * version 1). 查一查 closes when the activity ends, unless it found something before: that stays
 * readable, with nothing new to ask. Alt+K opens it from anywhere on the page.
 * On a phone the board keeps only the scenario, and two buttons above the answer box open the
 * same tabs in a sheet from the bottom (V1-14). Without 老師的資料 (試答) its tab, its button and
 * 查一查's pointers to it are left out, and the materials are never read. Words selected in the
 * dialogue, the scenario or a material's text can be looked up here too (SelectionLookup). */
export function SoloSide({ activityId, ended, scenario, onTalk, dockSlot, materials = true, studentName, children }: Props) {
  const { t } = useT('materials')
  const [tab, setTab] = useState<SideTab>('scenario')
  const [opened, setOpened] = useState<string | null>(null)
  const [items, setItems] = useState<ActivityMaterial[] | null>(null)
  const [failed, setFailed] = useState(false)
  const tabRefs = useRef<Record<SideTab, HTMLButtonElement | null>>({ scenario: null, materials: null, search: null })
  const searchInput = useRef<HTMLInputElement>(null)
  const search = useSoloSearch(activityId)
  // What was found before can still be read after the end; with nothing found there is nothing to open.
  const kept = search.current?.outcome === 'results' || Boolean(search.list?.items.some(item => item.outcome === 'results'))
  const searchClosed = ended && !kept
  const [searchWords, setSearchWords] = useState('')
  const [focusSearch, setFocusSearch] = useState<'input' | 'tab' | null>(null)
  const phone = usePhone()
  const [drawer, setDrawer] = useState<DrawerHeight | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const searchButton = useRef<HTMLButtonElement>(null)

  const load = useCallback(() => {
    setFailed(false)
    return (api(`/activities/${encodeURIComponent(activityId)}/materials`) as Promise<{ items: ActivityMaterial[] }>)
      .then(list => setItems(list.items), () => setFailed(true))
  }, [activityId])
  useEffect(() => { if (materials) void load() }, [load, materials])

  const openSearch = useCallback(() => {
    if (searchClosed) return
    setTab('search')
    setFocusSearch(ended ? 'tab' : 'input')
    if (phone) setDrawer(current => current ?? 'half')
  }, [ended, searchClosed, phone])
  // On a phone an opened PDF, video or page takes the whole sheet (V1-14c, V1-14e).
  // Only when it opens, not on every change of height: the student may lower it again.
  const sheetOpen = drawer !== null
  // Only on its own tab: 老師的資料 opened meanwhile keeps the height it was given.
  const reading = tab === 'search' ? search.page : null
  useEffect(() => { if ((opened || reading) && sheetOpen) setDrawer('full') }, [opened, reading, sheetOpen])
  useEffect(() => { if (!phone) setDrawer(null) }, [phone])
  useEffect(() => {
    if (!focusSearch || tab !== 'search') return
    setFocusSearch(null)
    const target = focusSearch === 'input' ? searchInput.current : tabRefs.current.search
    target?.focus()
  }, [focusSearch, tab])
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== 'KeyK') return
      event.preventDefault()
      openSearch()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSearch])
  useEffect(() => { if (searchClosed) setTab(current => current === 'search' ? 'scenario' : current) }, [searchClosed])

  /** Selected words, explained (名詞解釋). Focus goes to the tab, not the box: no keyboard comes up
   * over the answer on a phone. */
  function lookUp(words: string) {
    setTab('search')
    setFocusSearch('tab')
    if (phone) {
      opener.current = searchButton.current
      setDrawer(current => current ?? 'half')
    }
    search.run({ kind: 'terms', query: words })
  }
  const stops = searchStops(search)
  const canLookUp = !ended && !search.pending && !stops.usedUp && !stops.unavailable && !stops.ended
  const lookup = canLookUp ? <SelectionLookup studentName={studentName} onLookUp={lookUp} /> : null

  const order = (['scenario', 'materials', 'search'] as SideTab[])
    .filter(id => (id !== 'materials' || materials) && (id !== 'search' || !searchClosed))
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = order[(order.indexOf(tab) + step + order.length) % order.length]
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  const tabButton = (id: SideTab, label: ReactNode, disabled = false) => <button
    ref={element => { tabRefs.current[id] = element }}
    type="button"
    role="tab"
    id={`solo-side-tab-${id}`}
    aria-selected={tab === id}
    aria-controls={tab === id ? `solo-side-panel-${id}` : undefined}
    aria-disabled={disabled || undefined}
    tabIndex={tab === id ? 0 : -1}
    className={styles.tab}
    onClick={() => { if (!disabled) setTab(id) }}
  >{label}</button>

  const count = items?.length ?? 0
  const tabs = <div role="tablist" aria-label={t('tabs.label')} className={styles.tabs} onKeyDown={onKeyDown}>
    {tabButton('scenario', t('tabs.scenario'))}
    {materials && tabButton('materials', <>{t('tabs.materials')}{count > 0 && <span className={styles.badge} aria-label={t('tabs.count', { count })}>{count}</span>}</>)}
    {searchClosed
      ? tabButton('search', <>{t('tabs.search')}<span className={styles.tabLock} aria-label={t('tabs.searchClosed')}><LockIcon /></span></>, true)
      : tabButton('search', <>{t('tabs.search')}{!phone && <kbd className={styles.kbd} aria-label={t('tabs.shortcut')}>Alt K</kbd>}</>)}
  </div>

  const showMaterials = (id: string | null) => {
    setOpened(id)
    setTab('materials')
    // Also when it is the one already open behind the 查一查 tab, with the sheet lowered since.
    if (id) setDrawer(current => current === null ? null : 'full')
  }

  const body = <div role="tabpanel" id={`solo-side-panel-${tab}`} aria-labelledby={`solo-side-tab-${tab}`} className={tab === 'search' && !reading ? `${styles.panel} ${styles.panelFlow}` : styles.panel}>
    {tab === 'search'
      ? <SearchPanel
        search={search}
        activityEnded={ended}
        inputRef={searchInput}
        query={searchWords}
        setQuery={setSearchWords}
        onOpenMaterial={materials ? showMaterials : undefined}
        onShowMaterials={materials ? () => showMaterials(null) : undefined}
        onTalk={() => {
          setDrawer(null)
          onTalk()
        }}
      />
      : <MaterialsPanel
        activityId={activityId}
        items={items}
        failed={failed}
        onRetry={() => { void load() }}
        ended={ended}
        opened={opened}
        onOpen={setOpened}
        emptyAction={ended ? undefined : <button type="button" className={styles.outline} onClick={openSearch}>{t('list.toSearch')}</button>}
      />}
  </div>

  if (phone) {
    const open = (next: SideTab, from: HTMLElement) => {
      opener.current = from
      if (next === 'search') openSearch()
      else {
        setTab(next)
        setDrawer('half')
      }
    }
    const dock = <div className={styles.dock} role="group" aria-label={t('drawer.label')}>
      {materials && <button type="button" className={styles.dockButton} aria-haspopup="dialog" onClick={event => open('materials', event.currentTarget)}>
        <BookIcon />{t('tabs.materials')}{count > 0 && <span className={styles.badge} aria-label={t('tabs.count', { count })}>{count}</span>}
      </button>}
      {searchClosed
        ? <button type="button" className={styles.dockButton} aria-disabled="true"><SearchIcon />{t('tabs.search')}<span className={styles.tabLock} aria-label={t('tabs.searchClosed')}><LockIcon /></span></button>
        : <button ref={searchButton} type="button" className={styles.dockButton} aria-haspopup="dialog" onClick={event => open('search', event.currentTarget)}><SearchIcon />{t('tabs.search')}</button>}
    </div>
    return <>
      {children(null, null)}
      {dockSlot && createPortal(dock, dockSlot)}
      {drawer && <SideDrawer height={drawer} onHeight={setDrawer} onClose={() => setDrawer(null)} opener={opener.current}>
        {tabs}
        <div className={styles.drawerBody}>
          {tab === 'scenario'
            ? <div role="tabpanel" id="solo-side-panel-scenario" aria-labelledby="solo-side-tab-scenario">
              <p className={styles.small}>{t('solo:scenarioTitle', { number: scenario.index + 1 })}</p>
              <ScenarioText key={scenario.id} scenario={scenario} className={styles.drawerScenario} />
            </div>
            : body}
        </div>
      </SideDrawer>}
      {lookup}
    </>
  }

  // Off the 情境 tab the column is the tabs and that tab's panel only: no scenario above it.
  const panel = tab === 'scenario' ? null : body
  return <>{children(tabs, panel)}{lookup}</>
}

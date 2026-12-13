import { useState, type FormEvent, type RefObject } from 'react'
import { useT } from '../../../i18n/useT'
import { PhilosopherQuotes } from './PhilosopherQuotes'
import { BookIcon, ChevronLeft, ExternalIcon, InfoIcon, SearchIcon } from './icons'
import type { SearchKind, SoloSearch, SoloSearchState } from './useSoloSearch'
import styles from './Materials.module.css'

type Props = {
  search: SoloSearchState
  inputRef: RefObject<HTMLInputElement>
  /** 打開 on a matched passage: the material, under 老師的資料 */
  onOpenMaterial(id: string): void
  onShowMaterials(): void
  /** 回到對話，告訴蘇格拉底: the answer box */
  onTalk(): void
}

const DIRECTIONS: SearchKind[] = ['news', 'philosophers', 'opposing', 'terms']

/** 查一查 (V1-05 to V1-11): search beside the dialogue; what is searched stays with the student. */
export function SearchPanel({ search, inputRef, onOpenMaterial, onShowMaterials, onTalk }: Props) {
  const { t } = useT('materials')
  const { list, current, pending, problem, last } = search
  const [query, setQuery] = useState('')
  const [followUp, setFollowUp] = useState('')
  const limit = list?.limit ?? null
  const left = list ? Math.max(0, list.limit - list.used) : null
  const usedUp = problem === 'limit' || left === 0
  const closed = problem === 'ended' || problem === 'unavailable'

  function submit(event: FormEvent) {
    event.preventDefault()
    const words = query.trim()
    if (!words || pending || usedUp || closed) return
    search.run({ kind: 'free', query: words })
  }
  function direction(kind: SearchKind) {
    if (pending || usedUp || closed) return
    setQuery('')
    search.run({ kind, query: '' })
  }
  function ask(words: string) {
    if (pending || usedUp || closed) return
    setQuery(words)
    search.run({ kind: 'free', query: words })
  }

  const note = problem === 'failed' ? t('search.notCountedFailed')
    : current && !current.counted && !pending && !problem ? t('search.notCounted') : ''
  const counter = usedUp && limit !== null ? t('search.usedUp', { used: limit, count: limit })
    : left !== null ? t('search.left', { count: left }) + (note ? ` · ${note}` : '') : ''

  return <div className={styles.search}>
    <div className={styles.listHead}><h3>{t('search.title')}</h3>{counter && <span>{counter}</span>}</div>
    <form role="search" className={styles.searchForm} onSubmit={submit}>
      <label htmlFor="solo-search-input" className={styles.searchLabel}><SearchIcon /><span className={styles.visuallyHidden}>{t('search.title')}</span></label>
      <input
        ref={inputRef}
        id="solo-search-input"
        type="search"
        className={styles.searchInput}
        value={query}
        maxLength={200}
        placeholder={t('search.placeholder')}
        disabled={usedUp || closed}
        onChange={event => setQuery(event.target.value)}
      />
      <button type="submit" className={styles.searchSubmit} disabled={!query.trim() || Boolean(pending) || usedUp || closed}>{t('search.submit')}</button>
    </form>
    <div className={styles.searchBody} aria-live="polite">
      {pending
        ? <div className={styles.searchLoading} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          <strong>{t(pending.kind === 'philosophers' ? 'quotes.loading' : 'search.loading')}</strong>
          {pending.kind !== 'philosophers' && <span>{t('search.loadingHint')}</span>}
          <button type="button" className={styles.outline} onClick={search.cancel}>{t('search.cancel')}</button>
        </div>
        : problem === 'limit' || (usedUp && !current)
          ? <Limit search={search} limit={limit ?? 0} onShowMaterials={onShowMaterials} />
          : problem === 'ended'
            ? <p className={styles.endedNote}><InfoIcon />{t('search.ended')}</p>
            : problem === 'unavailable'
              ? <p className={styles.endedNote} role="alert"><InfoIcon />{t('search.unavailable')}</p>
              : problem === 'failed'
                ? <div className={styles.searchCard} role="alert">
                  <strong>{t('search.failedTitle')}</strong>
                  <p>{t('search.failedBody')}</p>
                  <div className={styles.actions}>
                    <button type="button" className={styles.primary} onClick={() => { if (last) search.run(last) }}>{t('search.retry')}</button>
                    <button type="button" className={styles.outline} onClick={onShowMaterials}>{t('search.toMaterials')}</button>
                  </div>
                </div>
                : current
                  ? <Result
                    found={current}
                    onBack={() => search.show(null)}
                    onOpenMaterial={onOpenMaterial}
                    onTalk={onTalk}
                    onDirection={direction}
                    onAsk={ask}
                    followUp={followUp}
                    setFollowUp={setFollowUp}
                    onFollowUp={() => {
                      const words = followUp.trim()
                      if (!words || usedUp) return
                      setFollowUp('')
                      search.run({ kind: 'free', query: words, after: current.id })
                    }}
                    canFollow={!usedUp}
                  />
                  : <Start search={search} onDirection={direction} />}
    </div>
    <p className={styles.small}>{t('search.private')}</p>
  </div>
}

function Directions({ onDirection, kinds = DIRECTIONS, labelKey }: { onDirection(kind: SearchKind): void; kinds?: SearchKind[]; labelKey: string }) {
  const { t } = useT('materials')
  return <div className={styles.directions}>
    <p className={styles.small}>{t(labelKey)}</p>
    {kinds.map(kind => <button key={kind} type="button" className={styles.direction} onClick={() => onDirection(kind)}>
      <strong>{t(`search.kinds.${kind}`)}</strong>
      <span>{t(`search.kindHints.${kind}`)}</span>
    </button>)}
  </div>
}

function Start({ search, onDirection }: { search: SoloSearchState; onDirection(kind: SearchKind): void }) {
  return <>
    <Directions onDirection={onDirection} labelKey="search.startLabel" />
    {search.list && search.list.items.length > 0 && <History search={search} />}
  </>
}

function History({ search }: { search: SoloSearchState }) {
  const { t } = useT('materials')
  const shown = (search.list?.items ?? []).filter(item => item.outcome === 'results')
  if (!shown.length) return null
  return <div className={styles.history}>
    <h4 className={styles.subhead}>{t('search.history')}</h4>
    {shown.map(item => <button key={item.id} type="button" className={styles.historyItem} onClick={() => search.show(item)}>
      <span>{item.query || t(`search.kinds.${item.kind}`)}</span>
      <span className={styles.small}>{t('search.found', { count: item.kind === 'philosophers' ? item.quotes.length : item.sources.length })}</span>
    </button>)}
  </div>
}

function Limit({ search, limit, onShowMaterials }: { search: SoloSearchState; limit: number; onShowMaterials(): void }) {
  const { t } = useT('materials')
  return <>
    <div className={styles.searchCard}>
      <strong>{t('search.limitTitle', { count: limit })}</strong>
      <p>{t('search.limitBody')}</p>
    </div>
    <History search={search} />
    <button type="button" className={styles.outline} onClick={onShowMaterials}>{t('search.seeMaterials')}</button>
  </>
}

function MaterialLine({ found, onOpenMaterial }: { found: SoloSearch; onOpenMaterial(id: string): void }) {
  const { t } = useT('materials')
  if (!found.material) return <p className={styles.materialLine}><BookIcon />{t('search.noPassage')}</p>
  const material = found.material
  return <div className={styles.materialMatch}>
    <BookIcon />
    <span className={styles.materialMatchText}>
      <strong>{t('search.passageIn', { title: material.title })}</strong>
      <span>{material.excerpt}</span>
    </span>
    <button type="button" className={styles.outline} onClick={() => onOpenMaterial(material.material_id)}>{t('search.openPassage')}</button>
  </div>
}

type ResultProps = {
  found: SoloSearch
  onBack(): void
  onOpenMaterial(id: string): void
  onTalk(): void
  onDirection(kind: SearchKind): void
  onAsk(words: string): void
  followUp: string
  setFollowUp(words: string): void
  onFollowUp(): void
  canFollow: boolean
}

function Result({ found, onBack, onOpenMaterial, onTalk, onDirection, onAsk, followUp, setFollowUp, onFollowUp, canFollow }: ResultProps) {
  const { t } = useT('materials')
  const back = <button type="button" className={styles.back} onClick={onBack}><ChevronLeft />{t('search.back')}</button>
  if (found.outcome === 'declined') {
    return <>
      {back}
      <div className={styles.searchCard}>
        <strong>{t('search.declineTitle')}</strong>
        <p>{t('search.declineBody')}</p>
        <button type="button" className={styles.primary} onClick={onTalk}>{t('search.talk')}</button>
      </div>
      <Directions onDirection={onDirection} labelKey="search.declineLabel" />
    </>
  }
  if (found.outcome === 'empty') {
    return <>
      {back}
      <MaterialLine found={found} onOpenMaterial={onOpenMaterial} />
      <div className={styles.searchCard}>
        <strong>{t('search.emptyTitle')}</strong>
        {found.suggestions.length > 0 && <>
          <p>{t('search.emptyBody')}</p>
          <div className={styles.suggestions}>
            {found.suggestions.map(words => <button key={words} type="button" className={styles.suggestion} onClick={() => onAsk(words)}>{words}</button>)}
          </div>
        </>}
      </div>
    </>
  }
  if (found.kind === 'philosophers') {
    return <>
      {back}
      <MaterialLine found={found} onOpenMaterial={onOpenMaterial} />
      <PhilosopherQuotes key={found.id} found={found} />
    </>
  }
  return <>
    {back}
    <MaterialLine found={found} onOpenMaterial={onOpenMaterial} />
    {found.summary && <p className={styles.summary}>{found.summary}</p>}
    <h4 className={styles.subhead}>{t('search.web')}<span>{t('search.found', { count: found.sources.length })}</span></h4>
    {found.sources.map(source => <a key={source.url} className={styles.source} href={source.url} target="_blank" rel="noopener noreferrer">
      <span className={styles.sourceMeta}>
        <span className={styles.sourceTag}>{t(`search.tags.${found.kind}`)}</span>
        <span className={styles.sourceOutlet}>{source.outlet}</span>
        <span className={styles.sourceOpen}>{t('search.original')}<ExternalIcon /></span>
      </span>
      <strong>{source.title}</strong>
      {source.excerpt && <span className={styles.sourceExcerpt}>{source.excerpt}</span>}
    </a>)}
    {canFollow && <form className={styles.followUp} onSubmit={event => { event.preventDefault(); onFollowUp() }}>
      <label htmlFor="solo-search-follow" className={styles.visuallyHidden}>{t('search.followUp')}</label>
      <input
        id="solo-search-follow"
        className={styles.searchInput}
        value={followUp}
        maxLength={200}
        placeholder={t('search.followUp')}
        onChange={event => setFollowUp(event.target.value)}
      />
      <button type="submit" className={styles.outline} disabled={!followUp.trim()}>{t('search.submit')}</button>
    </form>}
  </>
}

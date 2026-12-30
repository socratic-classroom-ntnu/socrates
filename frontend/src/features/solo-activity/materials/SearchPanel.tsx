import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { useT } from '../../../i18n/useT'
import { ExpertCards } from './ExpertCards'
import { FoundCard } from './FoundCard'
import { FoundPage } from './FoundPage'
import { BookIcon, ChevronDown, ChevronLeft, InfoIcon, LockIcon, PencilIcon, SearchIcon } from './icons'
import { SEARCH_QUERY_LIMIT, searchStops, type SearchKind, type SoloSearch, type SoloSearchState } from './useSoloSearch'
import { useFoundPagePlace } from './useFoundPagePlace'
import styles from './Materials.module.css'

type Props = {
  search: SoloSearchState
  /** The page knows the activity ended: nothing new to ask, what was found stays readable */
  activityEnded?: boolean
  inputRef: RefObject<HTMLInputElement>
  /** What is in the box. Kept by the page: this panel goes away with its tab or the phone's sheet */
  query: string
  setQuery(words: string): void
  /** 打開 on a matched passage: the material, under 老師的資料. Both are left out where there is
   * no 老師的資料 (試答): no passage line and no button pointing there. */
  onOpenMaterial?(id: string): void
  onShowMaterials?(): void
  /** 回到對話，告訴蘇格拉底: the answer box */
  onTalk(): void
}

const DIRECTIONS: SearchKind[] = ['news', 'experts', 'opposing', 'terms']

/** 查一查 (V1-05 to V1-11): search beside the dialogue; what is searched stays with the student. */
export function SearchPanel({ search, activityEnded = false, inputRef, query, setQuery, onOpenMaterial, onShowMaterials, onTalk }: Props) {
  const { t } = useT('materials')
  const { current, pending, problem, last } = search
  const [followUp, setFollowUp] = useState('')
  // No new search when the AI cannot search; what was looked up before stays readable.
  const { usedUp, unavailable, ended: refused } = searchStops(search)
  const ended = activityEnded || refused
  const closed = ended || unavailable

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

  // A result on screen: the top row is 返回 and what was searched (tap it to change the words).
  const showing = current && !pending && !problem ? current : null
  const [focusInput, setFocusInput] = useState(false)
  useEffect(() => {
    if (!focusInput || showing) return
    setFocusInput(false)
    inputRef.current?.focus()
  }, [focusInput, showing, inputRef])
  // A new result (or a follow-up asked at the bottom) starts at the top row: the column or the
  // sheet scrolls back so 查一查 and what was searched are in view.
  const head = useRef<HTMLDivElement>(null)
  const shownId = showing?.id
  useEffect(() => {
    if (shownId) head.current?.scrollIntoView?.({ block: 'nearest' })
  }, [shownId])
  function edit(found: SoloSearch) {
    setQuery(found.query)
    search.show(null)
    setFocusInput(true)
  }

  // A page opened from the results takes the whole panel; the results stay behind it as they were.
  const results = useRef<HTMLDivElement>(null)
  const pageBack = useRef<HTMLButtonElement>(null)
  const scrolled = useFoundPagePlace(search.page, results, pageBack)

  return <><div ref={results} className={styles.search} hidden={search.page !== null} data-shown={shownId}>
    <div ref={head} className={styles.searchHead}>
      <h3 className={styles.searchTitle}>{t('search.title')}</h3>
      <span className={styles.private}><LockIcon />{t('search.private')}</span>
    </div>
    {showing
      ? <div className={styles.resultBar}>
        <button type="button" className={styles.resultBack} aria-label={t('search.back')} onClick={() => search.show(null)}>
          <ChevronLeft /><span className={styles.resultBackLabel} aria-hidden="true">{t('search.title')}</span>
        </button>
        <button type="button" className={styles.resultQuery} aria-label={t('search.editQuery')} onClick={() => edit(showing)}>
          <SearchIcon />
          <span className={styles.resultQueryText}>{showing.query || t(`search.kinds.${showing.kind}`)}</span>
          <PencilIcon />
        </button>
      </div>
      : <form role="search" className={styles.searchForm} onSubmit={submit}>
        <label htmlFor="solo-search-input" className={styles.searchLabel}><SearchIcon /><span className={styles.visuallyHidden}>{t('search.title')}</span></label>
        <input
          ref={inputRef}
          id="solo-search-input"
          type="search"
          className={styles.searchInput}
          value={query}
          maxLength={SEARCH_QUERY_LIMIT}
          placeholder={t('search.placeholder')}
          disabled={usedUp || closed}
          onChange={event => setQuery(event.target.value)}
        />
        <button type="submit" className={styles.searchSubmit} disabled={!query.trim() || Boolean(pending) || usedUp || closed}>{t('search.submit')}</button>
      </form>}
    <div className={styles.searchBody} aria-live="polite">
      {pending
        ? <div className={styles.searchLoading} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          {/* Not what is in the box (words selected on the page, a follow-up): say what it is */}
          {pending.query && pending.query !== query.trim() && <strong className={styles.searchLoadingWords}>{t('search.lookUp', { words: pending.query })}</strong>}
          <strong>{t(pending.kind === 'experts' ? 'experts.loading' : 'search.loading')}</strong>
          {pending.kind !== 'experts' && <span>{t('search.loadingHint')}</span>}
          <button type="button" className={styles.outline} onClick={search.cancel}>{t('search.cancel')}</button>
        </div>
        : ended && (problem || !current)
          ? <>
            <EndedNote search={search} />
            <History search={search} />
          </>
          : problem === 'limit' || (usedUp && !current)
            ? <Limit search={search} onShowMaterials={onShowMaterials} />
            : unavailable && (problem === 'unavailable' || !current)
              ? <>
                <p className={styles.endedNote} role="alert"><InfoIcon />{t(onShowMaterials ? 'search.unavailable' : 'search.unavailableAlone')}</p>
                <History search={search} />
              </>
              : problem === 'refused'
                // The AI declined the words: not searched, not counted; another way of asking may do.
                ? <>
                  <div className={styles.searchCard} role="alert">
                    <strong>{t('search.refusedTitle')}</strong>
                    <p>{t('search.refusedBody')}</p>
                  </div>
                  <Directions onDirection={direction} labelKey="search.declineLabel" />
                </>
              : problem === 'failed'
                ? <div className={styles.searchCard} role="alert">
                  <strong>{t('search.failedTitle')}</strong>
                  <p>{t('search.failedBody')}</p>
                  {query.trim() && <p>{t('search.failedKept')}</p>}
                  <div className={styles.actions}>
                    <button type="button" className={styles.primary} onClick={() => { if (last) search.run(last) }}>{t('search.retry')}</button>
                    {onShowMaterials && <button type="button" className={styles.outline} onClick={onShowMaterials}>{t('search.toMaterials')}</button>}
                  </div>
                </div>
                : current
                  ? <>{ended && <EndedNote search={search} />}<Result
                    found={current}
                    ended={ended}
                    onOpenMaterial={onOpenMaterial}
                    onOpenFound={position => search.openFound(current, current.kind === 'experts' ? 'experts' : 'sources', position, scrolled())}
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
                    canFollow={!usedUp && !closed}
                  /></>
                  : <Start search={search} onDirection={direction} />}
    </div>
  </div>
  {search.page && <FoundPage key={`${search.page.searchId} ${search.page.position}`} page={search.page} back={t(search.page.listed === 'experts' ? 'experts.back' : 'search.backToResults')} backRef={pageBack} onBack={search.closePage} />}
  </>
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
      <span className={styles.small}>{t('search.found', { count: item.kind === 'experts' ? item.experts.length : item.sources.length })}</span>
    </button>)}
  </div>
}

/** Nothing more to ask; says so also above a result that was on screen when the activity ended. */
function EndedNote({ search }: { search: SoloSearchState }) {
  const { t } = useT('materials')
  const kept = search.current?.outcome === 'results' || search.list?.items.some(item => item.outcome === 'results')
  return <p className={styles.endedNote}><InfoIcon />{t(kept ? 'search.endedKept' : 'search.ended')}</p>
}

function Limit({ search, onShowMaterials }: { search: SoloSearchState; onShowMaterials?(): void }) {
  const { t } = useT('materials')
  return <>
    <div className={styles.searchCard}>
      <strong>{t('search.limitTitle')}</strong>
      <p>{t(onShowMaterials ? 'search.limitBody' : 'search.limitBodyAlone')}</p>
    </div>
    <History search={search} />
    {onShowMaterials && <button type="button" className={styles.outline} onClick={onShowMaterials}>{t('search.seeMaterials')}</button>}
  </>
}

function MaterialLine({ found, onOpenMaterial }: { found: SoloSearch; onOpenMaterial?(id: string): void }) {
  const { t } = useT('materials')
  if (!onOpenMaterial) return null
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
  ended: boolean
  onOpenMaterial?(id: string): void
  /** Opens the result at this position of the list on screen, in this column (FoundPage) */
  onOpenFound(position: number): void
  onTalk(): void
  onDirection(kind: SearchKind): void
  onAsk(words: string): void
  followUp: string
  setFollowUp(words: string): void
  onFollowUp(): void
  canFollow: boolean
}

function Result({ found, ended, onOpenMaterial, onOpenFound, onTalk, onDirection, onAsk, followUp, setFollowUp, onFollowUp, canFollow }: ResultProps) {
  const { t, locale } = useT('materials')
  if (found.outcome === 'off_topic') {
    // Nothing to do with the scenario: not searched, not counted; the directions stay on it.
    return <>
      <div className={styles.searchCard} role="status">
        <strong>{t('search.offTopicTitle')}</strong>
        <p>{t('search.offTopicBody')}</p>
      </div>
      <Directions onDirection={onDirection} labelKey="search.declineLabel" />
    </>
  }
  if (found.outcome === 'declined') {
    return <>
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
  if (found.kind === 'experts') {
    return <>
      <MaterialLine found={found} onOpenMaterial={onOpenMaterial} />
      <ExpertCards found={found} ended={ended} onOpen={onOpenFound} />
    </>
  }
  return <>
    <MaterialLine found={found} onOpenMaterial={onOpenMaterial} />
    {found.glossary.length > 0 && <Glossary found={found} />}
    {found.glossary.length === 0 && (found.digest || found.summary) && <Digest found={found} />}
    <h4 className={styles.subhead}>{t('search.web')}<span>{t('search.found', { count: found.sources.length })}</span></h4>
    {found.sources.map((source, position) => <FoundCard key={source.url} url={source.url} position={position} ended={ended} onOpen={onOpenFound} meta={<>
      <span className={styles.sourceTag}>{t(`search.tags.${found.kind}`)}</span>
      <span className={styles.sourceOutlet}>{source.outlet}</span>
      {source.translated_from && <span className={styles.sourceTranslated}>{t('search.translatedFrom', { language: languageName(source.translated_from, locale) })}</span>}
    </>}>
      <strong className={styles.sourceTitle}>{source.title}</strong>
      {source.excerpt
        ? <span className={styles.sourceExcerpt}>{source.excerpt}</span>
        : <span className={styles.sourceNoExcerpt}>{t(ended ? 'search.noExcerptEnded' : 'search.noExcerpt')}</span>}
    </FoundCard>)}
    {canFollow && <form className={styles.followUp} onSubmit={event => { event.preventDefault(); onFollowUp() }}>
      <label htmlFor="solo-search-follow" className={styles.visuallyHidden}>{t('search.followUp')}</label>
      <input
        id="solo-search-follow"
        className={styles.searchInput}
        value={followUp}
        maxLength={SEARCH_QUERY_LIMIT}
        placeholder={t('search.followUp')}
        onChange={event => setFollowUp(event.target.value)}
      />
      <button type="submit" className={styles.outline} disabled={!followUp.trim()}>{t('search.submit')}</button>
    </form>}
  </>
}

/** 名詞解釋: the scenario's terms, each followed by a short, plain meaning, like a word list. */
function Glossary({ found }: { found: SoloSearch }) {
  const { t } = useT('materials')
  return <section className={styles.glossary} aria-label={t('search.glossaryTitle')}>
    <div className={styles.digestHead}><span className={styles.digestTag}>{t('search.glossaryTitle')}</span></div>
    <dl className={styles.glossaryList}>
      {found.glossary.map(item => <div key={item.term} className={styles.glossaryItem}>
        <dt>{item.term}</dt>
        <dd>{item.meaning}</dd>
      </div>)}
    </dl>
  </section>
}

/** 重點卡 (design A): a lead, labelled points and 想一想, the whole summary behind 看完整摘要.
 * A search kept before the card, or one whose AI answered in plain prose, shows the summary. */
function Digest({ found }: { found: SoloSearch }) {
  const { t } = useT('materials')
  const [whole, setWhole] = useState(false)
  const digest = found.digest
  return <section className={styles.digest} aria-label={t('search.aiDigest')}>
    <div className={styles.digestHead}>
      <span className={styles.digestTag}>{t('search.aiDigest')}</span>
      {found.sources.length > 0 && t('search.basedOn', { count: found.sources.length })}
    </div>
    {digest
      ? <>
        <p className={styles.digestLead}>{digest.lead}</p>
        <ul className={styles.points}>
          {digest.points.map((point, index) => <li key={index} className={styles.point}>
            <span className={styles.pointLabel}>{point.label}</span>
            <p>{emphasis(point.text)}</p>
          </li>)}
        </ul>
        <p className={styles.think}><strong>{t('search.think')}</strong>{digest.think}</p>
        {found.summary && <>
          <button type="button" className={styles.wholeToggle} aria-expanded={whole} aria-controls={`solo-search-whole-${found.id}`} onClick={() => setWhole(open => !open)}>
            {t(whole ? 'search.hideSummary' : 'search.fullSummary')}<span className={whole ? styles.chevronUp : undefined}><ChevronDown /></span>
          </button>
          {whole && <p id={`solo-search-whole-${found.id}`} className={styles.summary}>{found.summary}</p>}
        </>}
      </>
      : <p className={styles.summary}>{found.summary}</p>}
  </section>
}

/** A point's **key words** in bold; nothing else of markdown is kept (the server strips it). */
function emphasis(text: string): ReactNode[] {
  return text.split(/\*\*(.+?)\*\*/g).map((part, index) => index % 2 ? <strong key={index}>{part}</strong> : part)
}

/** 譯自〇〇: the page's language named in the student's (英文, 簡體中文, English, inglés…). */
function languageName(tag: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? tag
  } catch {
    return tag
  }
}

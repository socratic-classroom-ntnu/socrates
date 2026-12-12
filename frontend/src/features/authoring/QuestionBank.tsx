import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../contract/classroomClient'
import '../../styles/question-bank.css'
import { BANK_PAGE_SIZE as PAGE_SIZE, BankTags as Tags, bankSearchPath, useBankByline } from '../question-bank/bank'
import { useT } from '../../i18n/useT'
import type { BankItem, BankPage } from '../question-bank/bank'
import type { components } from '../../contract/classroomTypes'

// GET /scripts 的一列（ScriptView）；document 依劇本 schema 讀取
type ScriptRow = Omit<components['schemas']['ScriptView'], 'document'> & { document: components['schemas']['ScriptDocument'] }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function QuestionBank() {
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<BankPage | null>(null)
  const [scripts, setScripts] = useState<ScriptRow[]>([])
  const [preview, setPreview] = useState<BankItem | null>(null)
  const [target, setTarget] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const { t } = useT('bank')
  const byline = useBankByline()
  // 同一個操作重試時沿用同一個 action_id，後端才能去重，不會因網路重送加入兩次
  const pending = useRef<{ key: string; action_id: string } | null>(null)

  const load = useCallback(async () => {
    const revision = ++request.current
    try {
      const result: BankPage = await api(bankSearchPath(term, offset))
      if (revision === request.current) setPage(result)
    } catch (error) {
      if (revision === request.current) setNote(message(error))
    }
  }, [term, offset])
  useEffect(() => { void load(); return () => { request.current++ } }, [load])

  const loadScripts = useCallback(async () => {
    try {
      const rows: ScriptRow[] = await api('/scripts')
      setScripts(rows)
      setTarget(value => (rows.some(row => row.id === value) ? value : rows[0]?.id || ''))
    } catch (error) {
      setNote(message(error))
    }
  }, [])
  useEffect(() => { void loadScripts() }, [loadScripts])

  async function change(path: string, body: Record<string, unknown>) {
    if (busy) return null
    const key = JSON.stringify([path, body])
    const intent = pending.current?.key === key ? pending.current : { key, action_id: crypto.randomUUID() }
    pending.current = intent
    setBusy(true); setNote('')
    try {
      const result = await api(path, 'POST', { ...body, action_id: intent.action_id })
      pending.current = null
      return result
    } catch (error) {
      if (error instanceof ApiError && error.status && error.status < 500) pending.current = null
      setNote(message(error))
      return null
    } finally { setBusy(false) }
  }

  async function open(item: BankItem) {
    setNote('')
    try { setPreview(await api(`/bank/questions/${item.id}`)) } catch (error) { setNote(message(error)) }
  }

  async function addToScript() {
    if (!preview || !target) return
    const result = await change(`/bank/questions/${preview.id}/import`, { script_id: target })
    if (!result) return
    const title = scripts.find(row => row.id === target)?.document.title || t('store.defaultScript')
    setNote(t('store.added', { title, count: result.document.questions.length }))
    void loadScripts()
  }

  async function unpublish() {
    if (!preview || !window.confirm(t('store.confirmUnpublish', { title: preview.title }))) return
    const result = await change(`/bank/questions/${preview.id}/unpublish`, {})
    if (!result) return
    setPreview(null); setNote(t('store.unpublished'))
    void load()
  }

  const pages = page ? Math.max(1, Math.ceil(page.total / PAGE_SIZE)) : 1
  const current = Math.floor(offset / PAGE_SIZE) + 1
  return <section className="class-library bank-store">
    <header className="sc-section-title">
      <div><small>{t('store.eyebrow')}</small><h1>{t('store.title')}</h1><p>{t('store.lead')}</p></div>
    </header>
    <form role="search" className="bank-search" onSubmit={event => { event.preventDefault(); setOffset(0); setTerm(query.trim()) }}>
      <label>{t('search.label')}<input type="search" maxLength={200} value={query} placeholder={t('search.placeholder')} onChange={event => setQuery(event.target.value)}/></label>
      <button className="teacher-primary">{t('search.submit')}</button>
    </form>
    {note && <p role="status" className="teacher-note">{note}</p>}
    {preview && <section className="sc-card bank-preview" aria-label={t('store.previewLabel')}>
      <div className="sc-row"><small>{byline(preview)} · {t('revision', { revision: preview.revision })}</small><button className="teacher-quiet" onClick={() => setPreview(null)}>{t('closePreview')}</button></div>
      <h2>{preview.title}</h2>
      {preview.question && <>
        {preview.question.title !== preview.title && <h3>{preview.question.title}</h3>}
        <p className="bank-scenario">{preview.question.scenario}</p>
        <h3>{t('store.options')}</h3>
        <ol>{preview.question.options.map(option => <li key={option.id}>{option.text}</li>)}</ol>
        <p>{t('store.answerTime', { seconds: preview.question.duration_seconds })} · {preview.question.argument_required ? t('store.reasonRequired') : t('store.reasonOptional')}</p>
      </>}
      <Tags tags={preview.tags}/>
      <div className="sc-row bank-import">
        <label>{t('store.target')}<select aria-label={t('store.target')} value={target} disabled={busy || !scripts.length} onChange={event => setTarget(event.target.value)}>
          <option value="" disabled>{t('store.targetPlaceholder')}</option>
          {scripts.map(script => <option key={script.id} value={script.id}>{t('store.scriptOption', { title: script.document.title, count: script.document.questions.length })}</option>)}
        </select></label>
        <button className="teacher-primary" disabled={busy || !target} onClick={() => void addToScript()}>{busy ? t('store.busy') : t('store.addToScript')}</button>
        {preview.mine && <button className="teacher-quiet" disabled={busy} onClick={() => void unpublish()}>{t('store.unpublish')}</button>}
      </div>
      {!scripts.length && <small>{t('store.noScripts')}</small>}
    </section>}
    {!page && !note && <p role="status">{t('loading')}</p>}
    {page && !page.items.length && <section className="sc-card">
      <h2>{term ? t('store.noMatchTitle') : t('store.emptyTitle')}</h2>
      <p>{term ? t('store.noMatchBody') : t('store.emptyBody')}</p>
    </section>}
    {page && page.items.length > 0 && <>
      <div className="sc-section-title"><h2>{term ? t('store.resultsFor', { term }) : t('store.latest')} <small>{t('store.total', { count: page.total })}</small></h2></div>
      <div className="sc-script-grid">{page.items.map(item => <article key={item.id} className="sc-card">
        <small>{byline(item)}</small>
        <h3>{item.title}</h3>
        <p>{item.scenario_excerpt}</p>
        <span>{t('optionCount', { count: item.option_count })}</span>
        <Tags tags={item.tags}/>
        <button className="teacher-quiet" aria-label={t('store.previewItemAria', { title: item.title })} aria-pressed={preview?.id === item.id} onClick={() => void open(item)}>{t('store.previewItem')}</button>
      </article>)}</div>
      {pages > 1 && <nav className="sc-row" aria-label={t('pager.label')}>
        <button className="teacher-quiet" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t('pager.prev')}</button>
        <span>{t('pager.page', { current, pages })}</span>
        <button className="teacher-quiet" disabled={current >= pages} onClick={() => setOffset(offset + PAGE_SIZE)}>{t('pager.next')}</button>
      </nav>}
    </>}
  </section>
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../contract/classroomClient'
import { phaseLabel } from '../../shared/phaseLabels'
import { ScriptBuilder } from '../script-builder/ScriptBuilder'
import { ClassroomAISettings } from '../ai-settings/ClassroomAISettings'
import { PublishQuestions } from '../question-bank/PublishQuestions'
import { useT } from '../../i18n/useT'

export function ClassroomLibrary({ initialSelected = '', bankOnly = false }: { initialSelected?: string; bankOnly?: boolean } = {}) {
  const { t, locale } = useT('bank')
  const [selected, setSelected] = useState(initialSelected)
  const [rows, setRows] = useState([])
  const [workspace, setWorkspace] = useState(null)
  const [bank, setBank] = useState([])
  const [editing, setEditing] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [tab, setTab] = useState('questions')
  const [choice, setChoice] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const pending = useRef(null)
  const request = useRef(0)
  const lock = useRef(false)
  const refresh = useCallback(async () => {
    const revision = ++request.current
    setLoading(true)
    try {
      const [courses, scripts, current] = await Promise.all([
        bankOnly ? Promise.resolve([]) : api('/library/classrooms'),
        api('/scripts'), selected ? api(`/library/classrooms/${selected}`) : Promise.resolve(null),
      ])
      if (revision !== request.current) return
      setRows(courses); setBank(scripts); setWorkspace(current); setNote('')
      setChoice(value => current?.scripts?.some(script => script.id === value) ? value : (current?.scripts?.[0]?.id || ''))
    } catch (error) {
      if (revision === request.current) setNote(error instanceof Error ? error.message : String(error))
    } finally { if (revision === request.current) setLoading(false) }
  }, [selected, bankOnly])
  useEffect(() => { void refresh(); return () => { request.current++ } }, [refresh])
  async function change(path, body) {
    if (lock.current) return null
    const key = JSON.stringify([path, body])
    if (pending.current && pending.current.key !== key) { setNote(t('library.retryFirst')); return null }
    pending.current ??= { key, action_id: crypto.randomUUID() }
    lock.current = true; setBusy(true); setNote('')
    try {
      const result = await api(path, 'POST', { ...body, action_id: pending.current.action_id })
      pending.current = null
      await refresh()
      return result
    } catch (error) {
      if (error instanceof ApiError && error.status && error.status < 500) pending.current = null
      setNote(error instanceof Error ? error.message : String(error)); return null
    } finally { lock.current = false; setBusy(false) }
  }
  function closeEditor() {
    if (dirty && !window.confirm(t('library.confirmLeave'))) return
    setEditing(null); setDirty(false)
  }
  async function saved(script) {
    if (selected && script?.id && !workspace?.scripts?.some(row => row.id === script.id)) {
      const result = await change(`/library/classrooms/${selected}/scripts`, { script_id: script.id })
      if (!result) { setNote(t('library.savedToBank')); return }
    } else await refresh()
    setNote(t('library.saved'))
  }
  const date = value => value ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value * 1000)) : t('library.syncing')
  const scripts = bankOnly ? bank : (workspace?.scripts || [])
  return <section className="class-library">
    {!bankOnly && selected && <nav className="sc-row" aria-label={t('library.breadcrumb')}><a href="/teacher/home">{t('library.myCourses')}</a><span aria-hidden="true">／</span><span aria-current="page">{workspace?.title || t('library.courseContent')}</span></nav>}
    <header className="sc-section-title">
      <div><small>{bankOnly ? t('library.eyebrowBank') : t('library.eyebrowCourse')}</small><h1>{bankOnly ? t('library.titleBank') : (workspace?.title || t('library.myCourses'))}</h1><p>{bankOnly ? t('library.leadBank') : t('library.leadCourse')}</p></div>
      {!editing && <button className="teacher-primary" onClick={() => { setEditing({}); setNote('') }} disabled={!bankOnly && !selected}>{t('library.newQuestion')}</button>}
    </header>
    {note && <p role="status" className="teacher-note">{note}</p>}
    {loading && !workspace && !bank.length && <p role="status">{t('library.loadingCourse')}</p>}
    {!loading && !bankOnly && selected && !workspace && <div className="sc-card"><h2>{t('library.reloadTitle')}</h2><p>{t('library.reloadBody')}</p><button onClick={() => void refresh()}>{t('library.retry')}</button><a href="/teacher/home">{t('library.backToCourses')}</a></div>}
    {!selected && !bankOnly && <div className="sc-script-grid">{rows.map(row => <button key={row.id} className="sc-card" onClick={() => setSelected(row.id)}>{row.title}</button>)}</div>}
    {editing ? <><div className="sc-row"><button className="teacher-quiet" onClick={closeEditor}>{t('library.backToList')}</button><span>{dirty ? t('library.editing') : t('library.savedState')}</span></div><ScriptBuilder key={editing.id || 'new'} initial={editing.id ? editing : null} onSaved={saved} onDirtyChange={setDirty}/></> : (bankOnly || workspace) && <>
      {!bankOnly && <nav className="sc-tabs" aria-label={t('library.tabs')}>{[['questions',t('library.tabQuestions')],['history',t('library.tabHistory')],['settings',t('library.tabSettings')]].map(([key,label]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}</nav>}
      {(bankOnly || tab === 'questions') && <>
        {!bankOnly && <section className="sc-glass student-start"><div><small>{t('library.startEyebrow')}</small><h2>{scripts.length ? t('library.startReady') : t('library.startFirst')}</h2><p>{t('library.startLead')}</p></div><div><label>{t('library.choice')}<select aria-label={t('library.choice')} value={choice} disabled={busy || !scripts.length} onChange={event => setChoice(event.target.value)}><option value="" disabled>{t('library.choicePlaceholder')}</option>{scripts.map(script => <option key={script.id} value={script.id}>{t('store.scriptOption', { title: script.document.title, count: script.document.questions.length })}</option>)}</select></label><button className="teacher-primary" disabled={busy || !choice} onClick={() => void change(`/library/classrooms/${selected}/batches`, { script_id: choice }).then(result => { if (result) location.href = `/classrooms/${result.id}?mode=teacher` })}>{busy ? t('library.starting') : t('library.start')}</button>{!scripts.length && <small>{t('library.startHint')}</small>}</div></section>}
        <div className="sc-section-title"><h2>{bankOnly ? t('library.myQuestions') : t('library.classQuestions')} <small>{t('library.scriptCount', { count: scripts.length })}</small></h2>{!bankOnly && <label>{t('library.addFromBank')}<select aria-label={t('library.addFromBank')} value="" disabled={busy} onChange={event => void change(`/library/classrooms/${selected}/scripts`, { script_id: event.target.value }).then(result => result && setNote(t('library.addedToCourse')))}><option value="" disabled>{t('library.addFromBankPlaceholder')}</option>{bank.filter(script => !scripts.some(row => row.id === script.id)).map(script => <option key={script.id} value={script.id}>{script.document.title}</option>)}</select></label>}</div>
        {!scripts.length && !loading && <section className="sc-card"><h3>{t('library.emptyTitle')}</h3><p>{t('library.emptyBody')}</p><button className="teacher-primary" onClick={() => setEditing({})}>{t('library.emptyButton')}</button></section>}
        <div className="sc-script-grid">{scripts.map(script => <article key={script.id} className="sc-card"><small>{script.document.mode === 'dynamic' ? t('library.modeDynamic') : t('library.modePrepared')}</small><h3>{script.document.title}</h3><p>{t('library.scriptMeta', { count: script.document.questions.length, revision: script.revision })}</p><div className="sc-row"><button className="teacher-quiet" onClick={() => { setEditing(script); setNote('') }}>{t('library.edit')}</button>{!bankOnly && <button className="teacher-quiet" aria-pressed={choice === script.id} onClick={() => setChoice(script.id)}>{choice === script.id ? t('library.chosen') : t('library.choose')}</button>}</div><PublishQuestions script={script} onNote={setNote}/></article>)}</div>
        <p><a href="/teacher/home?view=store">{t('library.toStore')}</a></p>
      </>}
      {!bankOnly && tab === 'history' && <><h2>{t('library.pastLessons')}</h2><p>{t('library.pastLead')}</p>{!(workspace.lessons || []).length && <section className="sc-card"><h3>{t('library.firstLessonTitle')}</h3><p>{t('library.firstLessonBody')}</p><button onClick={() => setTab('questions')}>{t('library.backToQuestions')}</button></section>}<div className="sc-script-grid">{(workspace.lessons || []).map(lesson => <a key={lesson.lesson_id} className="sc-card" href={`/classrooms/${lesson.room_id}?mode=teacher`}><small>{date(lesson.created_at)}</small><h3>{lesson.title}</h3><p>{t('library.lessonQuestions', { count: lesson.question_count })} · {t('library.lessonGroups', { count: lesson.group_count })} · {phaseLabel(lesson.phase)}</p><span>{t('library.viewLesson')}</span></a>)}</div>{(workspace.sessions || []).length > 0 && <details><summary>{t('library.groupProgress')}</summary><div className="sc-script-grid">{workspace.sessions.map(session => <a key={session.id} className="sc-card" href={`/classrooms/${session.id}?mode=teacher`}><h3>{session.title}</h3><p>{session.kind === 'SESSION' ? t('library.groupSession') : t('library.wholeClass')} · {phaseLabel(session.phase)}</p></a>)}</div></details>}</>}
      {!bankOnly && tab === 'settings' && <section className="sc-card"><h2>{t('library.aiTitle')}</h2><p>{t('library.aiLead')}</p><a href="/teacher/home?view=settings">{t('library.aiLink')}</a><details><summary>{t('library.aiAdvanced')}</summary><ClassroomAISettings classroomId={selected}/></details></section>}
    </>}
  </section>
}

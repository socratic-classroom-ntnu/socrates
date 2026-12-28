import { useEffect, useRef, useState, type FormEvent } from 'react'
import { addActivityMaterialLink, ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { Button, FormError, IconButton } from '../../../../ui'
import { InfoIcon, LinkIcon, LockIcon, materialIcon, UploadIcon } from '../../../solo-activity/materials/icons'
import { CloseIcon } from '../../bank/icons'
import styles from './MaterialsCard.module.css'

/** Same limits as the backend (course_management/materials.py PDF_LIMIT, contracts MATERIALS_PER_ACTIVITY). */
export const MATERIAL_LIMITS = { pdfBytes: 20 * 1024 * 1024, perActivity: 12 }
/** How long 復原 stays after × (the list is only the page's until the editor saves). */
export const UNDO_MS = 8000

type Props = {
  courseId: string
  items: ActivityMaterial[]
  onChange(items: ActivityMaterial[]): void
  readOnly?: boolean
  /** × took it out / 復原 put it back: the editor remembers it so AI 出題 never brings it back */
  onRemoved?(item: ActivityMaterial): void
  onRestored?(item: ActivityMaterial): void
  /** The activity ended: its materials were deleted then */
  removed?: boolean
  /** A copy of an ended activity: the original's materials were deleted when it ended */
  copiedFromEnded?: boolean
  /** AI 出題 is bringing its PDFs and links in, or could not bring some */
  importing?: boolean
  importFailed?: number
  /** Names of materials the server no longer has: not in the list, the teacher is told */
  lost?: string[]
  /** The editor is still reading the activity's list: nothing can be added or taken out yet */
  loading?: boolean
  /** The editor is saving: the list it sends must not change under it */
  blocked?: boolean
  /** Each upload or link on its way, so the editor can wait for it before saving */
  onWork?(work: Promise<void>): void
}

/**
 * 給學生看的資料 (V1-15): upload a PDF or paste a link; the server says how students will see it.
 * Each one has a 給學生看 tick, ticked when it is added (AI 出題's PDFs and links too): untick
 * one students should not open (a handout with the answers) and AI 出題 can still have read it.
 * × takes one out (復原 for UNDO_MS). Nothing here is saved to the activity until the editor's save
 * button sends the whole list, and the materials are deleted when the activity ends.
 */
export function MaterialsCard({
  courseId, items, onChange, readOnly = false, onRemoved, onRestored, removed = false, copiedFromEnded = false,
  importing = false, importFailed = 0, lost = [], loading = false, blocked = false, onWork,
}: Props) {
  const { t } = useT('materials')
  const [undo, setUndo] = useState<{ item: ActivityMaterial; index: number } | null>(null)
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo])
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const file = useRef<HTMLInputElement>(null)
  // The latest list while an upload is on its way (several files one after another)
  const latest = useRef(items)
  latest.current = items
  const full = items.length >= MATERIAL_LIMITS.perActivity
  const locked = loading || blocked
  const held = useRef(locked)
  held.current = locked

  async function addLink(event: FormEvent) {
    event.preventDefault()
    const value = url.trim()
    if (!value || busy || full || held.current) return
    setError(null)
    setBusy(t('teacher.reading'))
    try {
      const added = await addActivityMaterialLink(courseId, value)
      onChange([...latest.current, added])
      setUrl('')
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(null)
    }
  }

  async function upload(files: FileList | null) {
    if (!files?.length || busy || held.current) {
      if (file.current) file.current.value = ''
      return
    }
    setError(null)
    for (const picked of Array.from(files)) {
      if (latest.current.length >= MATERIAL_LIMITS.perActivity) {
        break
      }
      if (picked.size > MATERIAL_LIMITS.pdfBytes) {
        setError(new ApiError(413, 'MATERIAL_FILE_TOO_LARGE'))
        continue
      }
      setBusy(t('teacher.uploading', { name: picked.name }))
      try {
        const added = await uploadActivityMaterial(courseId, picked)
        latest.current = [...latest.current, added]
        onChange(latest.current)
      } catch (failure) {
        setError(failure)
      }
    }
    setBusy(null)
    if (file.current) file.current.value = ''
  }

  function status(item: ActivityMaterial) {
    if (item.display !== 'reader') return null
    return item.readable ? t('teacher.showReader') : t('teacher.showUnreadable')
  }

  function meta(item: ActivityMaterial) {
    if (item.display !== 'pdf') return item.source
    return item.url
      ? t('teacher.pdfLinkMeta', { count: item.page_count ?? 0, source: item.source })
      : t('teacher.pdfMeta', { count: item.page_count ?? 0 })
  }

  function show(item: ActivityMaterial, visible: boolean) {
    onChange(latest.current.map(other => other.id === item.id ? { ...other, visible } : other))
  }

  function remove(item: ActivityMaterial) {
    const index = items.findIndex(other => other.id === item.id)
    onChange(items.filter(other => other.id !== item.id))
    onRemoved?.(item)
    setUndo({ item, index })
  }

  function restore() {
    if (!undo) return
    const next = [...latest.current]
    next.splice(Math.min(undo.index, next.length), 0, undo.item)
    onChange(next)
    onRestored?.(undo.item)
    setUndo(null)
  }

  if (removed) {
    return <section className="editor-card" aria-labelledby="editor-materials">
      <header className="editor-card__head"><div><h2 id="editor-materials">{t('teacher.title')}</h2></div></header>
      <div className="editor-card__body">
        <p className={styles.removed} role="note"><InfoIcon />{t('teacher.removed')}</p>
      </div>
    </section>
  }

  return <section className="editor-card" aria-labelledby="editor-materials">
    <header className="editor-card__head">
      <div>
        <h2 id="editor-materials">{t('teacher.title')}</h2>
        <p className={styles.intro}>{t('teacher.intro')}</p>
      </div>
    </header>
    <div className="editor-card__body">
      {copiedFromEnded && <p className={styles.removed} role="note"><InfoIcon />{t('teacher.copiedFromEnded')}</p>}
      {lost.length > 0 && <p className={styles.removed} role="status"><InfoIcon />{t('teacher.lost', { titles: lost.join(' · ') })}</p>}
      {!readOnly && <>
        <form noValidate className={styles.add} onSubmit={event => { const work = addLink(event); onWork?.(work); void work }}>
          <label htmlFor="material-url" className={styles.srOnly}>{t('teacher.urlLabel')}</label>
          <input id="material-url" className={styles.url} type="url" inputMode="url" value={url} placeholder={t('teacher.urlPlaceholder')}
            maxLength={2000} disabled={Boolean(busy) || full || locked} aria-describedby={full ? 'material-hint' : undefined} onChange={event => setUrl(event.target.value)} />
          <Button type="submit" variant="outline" className={styles.addButton} disabled={Boolean(busy) || full || locked || !url.trim()}><LinkIcon />{t('teacher.addLink')}</Button>
          <Button type="button" variant="outline" className={styles.addButton} disabled={Boolean(busy) || full || locked} onClick={() => file.current?.click()}><UploadIcon />{t('teacher.upload')}</Button>
          <input ref={file} type="file" accept="application/pdf,.pdf" multiple hidden data-testid="material-file" onChange={event => { const work = upload(event.target.files); onWork?.(work); void work }} />
        </form>
        {full && <p id="material-hint" className={styles.hint}>{t('teacher.tooMany', { count: MATERIAL_LIMITS.perActivity })}</p>}
        {loading && <p role="status" className={styles.hint}>{t('teacher.loading')}</p>}
        {busy && <p role="status" className={styles.hint}>{busy}</p>}
        {importing && <p role="status" className={styles.hint}>{t('teacher.importing')}</p>}
        {!importing && importFailed > 0 && <p role="status" className={styles.hint}>{t('teacher.importFailed', { count: importFailed })}</p>}
        {error !== null && <FormError role="alert">{errorMessage(t, error, 'materials')}</FormError>}
      </>}
      {items.length > 0 && <ul className={styles.list}>
          {items.map(item => <li key={item.id} className={styles.item}>
            <span className={styles.icon}>{materialIcon(item.display)}</span>
            <span className={styles.text}>
              <strong>{item.title}</strong>
              {meta(item) && <span className={styles.meta}>{meta(item)}</span>}
              {status(item) && <span className={styles.statusReader}><LockIcon />{status(item)}</span>}
            </span>
            <label className={styles.visible}>
              <input type="checkbox" checked={item.visible} disabled={readOnly || Boolean(busy) || locked}
                onChange={event => show(item, event.target.checked)} />
              {t('teacher.visible')}
            </label>
            {!readOnly && <IconButton tone="quiet" className={styles.remove} label={t('teacher.remove', { title: item.title })}
              disabled={Boolean(busy) || locked} onClick={() => remove(item)}><CloseIcon size={16} /></IconButton>}
          </li>)}
        </ul>}
      {undo && <div className={styles.undo} role="status">
        <span className={styles.undoText}>{t('teacher.removedOne', { title: undo.item.title })}</span>
        <Button variant="quiet" className={styles.undoButton} disabled={locked} onClick={restore}>{t('teacher.undo')}</Button>
      </div>}
    </div>
  </section>
}

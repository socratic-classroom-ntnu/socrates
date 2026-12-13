import { useRef, useState, type FormEvent } from 'react'
import { addActivityMaterialLink, ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { Button, FormError } from '../../../../ui'
import { LinkIcon, LockIcon, materialIcon, TrashIcon, UploadIcon } from '../../../solo-activity/materials/icons'
import styles from './MaterialsCard.module.css'

/** Same limits as the backend (course_management/materials.py PDF_LIMIT, contracts MATERIALS_PER_ACTIVITY). */
export const MATERIAL_LIMITS = { pdfBytes: 20 * 1024 * 1024, perActivity: 12 }

type Props = {
  courseId: string
  items: ActivityMaterial[]
  onChange(items: ActivityMaterial[]): void
  readOnly?: boolean
}

/**
 * 給學生看的資料 (V1-15): upload a PDF or paste a link; the server says how students will see it.
 * Nothing here is saved to the activity until the editor's save button sends the whole list.
 */
export function MaterialsCard({ courseId, items, onChange, readOnly = false }: Props) {
  const { t } = useT('materials')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const file = useRef<HTMLInputElement>(null)
  // The latest list while an upload is on its way (several files one after another)
  const latest = useRef(items)
  latest.current = items
  const full = items.length >= MATERIAL_LIMITS.perActivity

  async function addLink(event: FormEvent) {
    event.preventDefault()
    const value = url.trim()
    if (!value || busy || full) return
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
    if (!files?.length || busy) return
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
    if (item.display === 'pdf') return t('teacher.showPdf')
    if (item.display === 'youtube') return t('teacher.showYoutube')
    if (item.display === 'embed') return t('teacher.showEmbed')
    return item.readable ? t('teacher.showReader') : t('teacher.showUnreadable')
  }

  function meta(item: ActivityMaterial) {
    if (item.display !== 'pdf') return item.source
    return item.url
      ? t('teacher.pdfLinkMeta', { count: item.page_count ?? 0, source: item.source })
      : t('teacher.pdfMeta', { count: item.page_count ?? 0 })
  }

  return <section className="editor-card" aria-labelledby="editor-materials">
    <header className="editor-card__head">
      <div>
        <h2 id="editor-materials">{t('teacher.title')}</h2>
        <p className={styles.intro}>{t('teacher.intro')}</p>
      </div>
    </header>
    <div className="editor-card__body">
      {!readOnly && <>
        <form className={styles.add} onSubmit={event => { void addLink(event) }}>
          <label htmlFor="material-url" className={styles.srOnly}>{t('teacher.urlLabel')}</label>
          <input id="material-url" className={styles.url} type="url" inputMode="url" value={url} placeholder={t('teacher.urlPlaceholder')}
            maxLength={2000} disabled={Boolean(busy) || full} aria-describedby="material-hint" onChange={event => setUrl(event.target.value)} />
          <Button type="submit" variant="outline" className={styles.addButton} disabled={Boolean(busy) || full || !url.trim()}><LinkIcon />{t('teacher.addLink')}</Button>
          <Button type="button" variant="outline" className={styles.addButton} disabled={Boolean(busy) || full} onClick={() => file.current?.click()}><UploadIcon />{t('teacher.upload')}</Button>
          <input ref={file} type="file" accept="application/pdf,.pdf" multiple hidden data-testid="material-file" onChange={event => { void upload(event.target.files) }} />
        </form>
        <p id="material-hint" className={styles.hint}>{full ? t('teacher.tooMany', { count: MATERIAL_LIMITS.perActivity }) : t('teacher.hint')}</p>
        {busy && <p role="status" className={styles.hint}>{busy}</p>}
        {error !== null && <FormError role="alert">{errorMessage(t, error, 'materials')}</FormError>}
      </>}
      {items.length === 0
        ? <p className={styles.empty}>{t('teacher.empty')}</p>
        : <ul className={styles.list}>
          {items.map(item => <li key={item.id} className={styles.item}>
            <span className={styles.icon}>{materialIcon(item.display)}</span>
            <span className={styles.text}>
              <strong>{item.title}</strong>
              {meta(item) && <span className={styles.meta}>{meta(item)}</span>}
              <span className={item.display === 'reader' ? styles.statusReader : styles.status}>{item.display === 'reader' && <LockIcon />}{status(item)}</span>
            </span>
            <label className={styles.visible}>
              <input type="checkbox" checked={item.visible} disabled={readOnly}
                onChange={event => onChange(items.map(other => other.id === item.id ? { ...other, visible: event.target.checked } : other))} />
              {t('teacher.visible')}
            </label>
            {!readOnly && <button type="button" className={styles.remove} aria-label={t('teacher.remove', { title: item.title })}
              disabled={Boolean(busy)} onClick={() => onChange(items.filter(other => other.id !== item.id))}><TrashIcon /></button>}
          </li>)}
        </ul>}
    </div>
  </section>
}

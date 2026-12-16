import { type DragEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, generateActivityDraft, type ActivityDraftGenerated } from '../../../contract/classroomClient'
import { Dialog } from '../../../components/Dialog'
import { errorCode } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, FormError, IconButton } from '../../../ui'
import {
  CheckIcon, CloseIcon, DocumentIcon, GlobeIcon, ImageIcon, PdfIcon, RegenerateIcon, SlidesIcon, SparkleIcon, TextIcon,
  UploadIcon,
} from './icons'
import { pyStrip, type QuestionText, sameQuestion } from './sameQuestion'
import styles from './AiDraftPanel.module.css'

type Source = ActivityDraftGenerated['sources'][number]
type Kind = 'file' | 'text' | 'url'
type Item = { id: string; kind: Kind; name: string; file?: File; text?: string; url?: string }
type Phase = 'idle' | 'generating' | 'filled' | 'kept'

// 跟後端 course_management/draft_materials.py 同一組上限（FILE_LIMIT、TOTAL_FILE_LIMIT、MAX_FILES、
// MAX_TEXTS、MAX_URLS、TEXT_INPUT_LIMIT；後端 test_activity_draft_limits.py 對照）
export const DRAFT_LIMITS = {
  fileBytes: 20 * 1024 * 1024, totalBytes: 60 * 1024 * 1024, files: 10, texts: 10, urls: 5, textChars: 50_000,
}
const EXTENSIONS = ['pdf', 'docx', 'pptx', 'txt', 'md', 'jpg', 'jpeg', 'png', 'webp']
const ACCEPT = EXTENSIONS.map(extension => `.${extension}`).join(',')

const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop() ?? '' : '').toLowerCase()

function fileIcon(name: string): { icon: ReactNode; tone: string } {
  const extension = extensionOf(name)
  if (extension === 'pdf') return { icon: <PdfIcon />, tone: styles.pdf }
  if (extension === 'pptx') return { icon: <SlidesIcon />, tone: styles.slides }
  if (['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return { icon: <ImageIcon />, tone: styles.picture }
  if (extension === 'docx') return { icon: <DocumentIcon />, tone: styles.word }
  return { icon: <DocumentIcon />, tone: styles.soft }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 沒寫 http(s):// 的網址補上 https://；不像網址就回 null。 */
export function normalizeUrl(value: string): string | null {
  const text = value.trim()
  if (!text || /\s/.test(text)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  try {
    const url = new URL(withScheme)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) return null
    return url.toString()
  } catch {
    return null
  }
}

const isEmpty = (form: QuestionText) => pyStrip(form.title) === '' && pyStrip(form.scenario) === ''

/**
 * What AI 出題 hands to 新增活動's 給學生看的資料 as soon as the teacher adds it: the PDFs and links
 * (students can open those; Word, PowerPoint, pictures and pasted text are for the AI only).
 * ``key`` says when two are the same one (materialKey).
 */
export type AiMaterial = { key: string; kind: 'pdf'; file: File } | { key: string; kind: 'url'; url: string }

/** The same link (scheme, www., a trailing slash and #fragment aside) or the same PDF file
 * (name and size): AI 出題 never brings one in twice. */
export function materialKey(source: { kind: 'pdf'; name: string; size: number } | { kind: 'url'; url: string }): string {
  if (source.kind === 'pdf') return `pdf:${source.name}:${source.size}`
  try {
    const url = new URL(source.url)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const path = url.pathname.replace(/\/+$/, '')
    return `url:${host}${url.port ? `:${url.port}` : ''}${path}${url.search}`
  } catch {
    return `url:${source.url.trim()}`
  }
}

/** A row students could open too (PDF or link), brought into 給學生看的資料 when it is added. */
function toMaterial(item: Item): AiMaterial | null {
  if (item.kind === 'url' && item.url) return { key: materialKey({ kind: 'url', url: item.url }), kind: 'url', url: item.url }
  if (item.kind === 'file' && item.file && extensionOf(item.name) === 'pdf') {
    return { key: materialKey({ kind: 'pdf', name: item.name, size: item.file.size }), kind: 'pdf', file: item.file }
  }
  return null
}

type Props = {
  /** 新增活動頁送去哪門課（只有這門課的老師能用）；null 是個人題庫的建立題目，不綁課程 */
  courseId: string | null
  /** 活動名稱、情境描述兩欄目前的內容 */
  current: QuestionText
  /** 正在存檔、恢復提示開著（或還在讀本機暫存）時不能填入 */
  blocked: boolean
  /** 把兩欄換成生成的題目（只有這兩欄，不動時間），左邊短暫高亮 */
  onApply(question: QuestionText): void
  /** 開始／結束生成時通知外面（新增活動頁生成中不能「先試一次」：離開頁面會丟掉這裡的資料和結果） */
  onGeneratingChange?(generating: boolean): void
  /** 新增活動頁：PDF 和連結一加入就交給「給學生看的資料」，不等生成（每列標「會帶入」或「只給 AI」）。
   * 個人題庫沒有：資料只給 AI 讀，不保存。 */
  onMaterials?(materials: AiMaterial[]): void
  /** 新增活動頁：在這裡按 × 拿掉一份會帶入的，「給學生看的資料」裡它帶進去的那份也一起拿掉 */
  onMaterialRemoved?(key: string): void
}

/**
 * 「AI 出題」：新增活動頁右側欄，以及個人題庫建立題目視窗的右半邊。
 * 拖放或選檔、貼上文字、加入連結，全部列在同一張清單；「生成題目」交給後端讀資料、出題，
 * 結果只填進左邊兩欄，不存檔（按「建立活動」／「存到個人題庫」才存）。左邊有字時先問要不要覆蓋。
 */
export function AiDraftPanel({ courseId, current, blocked, onApply, onGeneratingChange, onMaterials, onMaterialRemoved }: Props) {
  const { t } = useT('teacherBank')
  const idBase = useId()
  const nextId = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const aborter = useRef<AbortController | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [composer, setComposer] = useState<'text' | 'url' | null>(null)
  const [draft, setDraft] = useState('')
  const [composerError, setComposerError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dropError, setDropError] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<ReactNode>(null)
  const [result, setResult] = useState<ActivityDraftGenerated | null>(null)
  // 每一列的讀取結果：列 id → 後端的 source
  const [read, setRead] = useState<Record<string, Source>>({})
  const [confirm, setConfirm] = useState<QuestionText | null>(null)
  const [showSources, setShowSources] = useState(false)
  // 生成要等一陣子：回來時看的是「現在」左邊的內容和能不能填，不是按下生成那一刻的
  const latest = useRef({ current, blocked, onApply, onMaterials, onMaterialRemoved })
  useEffect(() => { latest.current = { current, blocked, onApply, onMaterials, onMaterialRemoved } })

  useEffect(() => () => aborter.current?.abort(), [])
  useEffect(() => {
    if (composer) composerRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [composer])
  useEffect(() => {
    if (error || dropError) errorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error, dropError])

  const generating = phase === 'generating'
  const reportGenerating = useRef(onGeneratingChange)
  useEffect(() => { reportGenerating.current = onGeneratingChange })
  useEffect(() => { reportGenerating.current?.(generating) }, [generating])
  const count = (kind: Kind) => items.filter(item => item.kind === kind).length

  function changed(next: Item[]) {
    setItems(next)
    setRead({})
    setError(null)
    if (phase !== 'generating') setPhase('idle')
  }

  /** 新加入的列裡學生也能開的（PDF、連結），馬上交給「給學生看的資料」；生成成不成功都不影響 */
  function bringIn(added: Item[]) {
    const materials = added.map(toMaterial).filter((found): found is AiMaterial => found !== null)
    if (materials.length) latest.current.onMaterials?.(materials)
  }

  function add(item: Omit<Item, 'id'>) {
    nextId.current += 1
    const added = { ...item, id: `${idBase}-${nextId.current}` }
    changed([...items, added])
    bringIn([added])
  }

  /** 拖進來或選的檔案：格式、大小、數量不對的不加，提示一句。 */
  function addFiles(list: FileList | File[]) {
    const files = Array.from(list)
    if (!files.length) return
    let problem: string | null = null
    const accepted: Item[] = []
    let room = DRAFT_LIMITS.files - count('file')
    let bytes = items.reduce((sum, item) => sum + (item.file?.size ?? 0), 0)
    for (const file of files) {
      if (!EXTENSIONS.includes(extensionOf(file.name))) problem ??= t('ai.errors.fileType', { name: file.name })
      else if (file.size > DRAFT_LIMITS.fileBytes) problem ??= t('ai.errors.fileTooLarge', { name: file.name })
      else if (room <= 0) problem ??= t('ai.errors.tooManyFiles', { count: DRAFT_LIMITS.files })
      else if (bytes + file.size > DRAFT_LIMITS.totalBytes) problem ??= t('ai.errors.totalTooLarge', { name: file.name })
      else {
        room -= 1
        bytes += file.size
        nextId.current += 1
        accepted.push({ id: `${idBase}-${nextId.current}`, kind: 'file', name: file.name, file })
      }
    }
    setDropError(problem)
    if (accepted.length) {
      changed([...items, ...accepted])
      bringIn(accepted)
    }
  }

  function remove(id: string) {
    const rest = items.filter(item => item.id !== id)
    changed(rest)
    setDropError(null)
    // 同一份在清單裡加過兩次：還留著一列就不從學生那邊拿掉
    const gone = items.find(item => item.id === id)
    const key = gone ? toMaterial(gone)?.key : undefined
    if (key && !rest.some(item => toMaterial(item)?.key === key)) latest.current.onMaterialRemoved?.(key)
  }

  function openComposer(kind: 'text' | 'url') {
    setComposer(current => (current === kind ? null : kind))
    setDraft('')
    setComposerError(null)
  }

  function submitComposer() {
    if (!composer) return
    if (composer === 'text') {
      if (!draft.trim()) return
      if (count('text') >= DRAFT_LIMITS.texts) return setComposerError(t('ai.errors.tooManyTexts', { count: DRAFT_LIMITS.texts }))
      add({ kind: 'text', name: draft.trim().split('\n')[0], text: draft })
    } else {
      const url = normalizeUrl(draft)
      if (!url) return setComposerError(t('ai.errors.badUrl'))
      if (count('url') >= DRAFT_LIMITS.urls) return setComposerError(t('ai.errors.tooManyUrls', { count: DRAFT_LIMITS.urls }))
      add({ kind: 'url', name: url.replace(/^https?:\/\//, '').replace(/\/$/, ''), url })
    }
    setComposer(null)
    setDraft('')
    setComposerError(null)
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    setDragging(false)
    if (generating) return
    addFiles(event.dataTransfer.files)
  }

  function onDragLeave(event: DragEvent) {
    // 移到框裡的子元素也會觸發 dragleave：還在框裡就不算離開
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragging(false)
  }

  function fill(question: QuestionText) {
    latest.current.onApply(question)
    setPhase('filled')
  }

  /** 左邊空白就直接填；有字先問；正在存檔等不能填的時候先留著，給「填入左邊」。 */
  function deliver(question: QuestionText) {
    const { current, blocked } = latest.current
    if (blocked) return setPhase('kept')
    if (isEmpty(current) || sameQuestion(current, question)) return fill(question)
    setPhase('kept')
    setConfirm(question)
  }

  async function generate() {
    if (!items.length || blocked || generating) return
    aborter.current?.abort()
    const controller = new AbortController()
    aborter.current = controller
    setPhase('generating')
    setError(null)
    setDropError(null)
    setComposer(null)
    setShowSources(false)
    setResult(null)
    const files = items.filter(item => item.kind === 'file')
    const texts = items.filter(item => item.kind === 'text')
    const urls = items.filter(item => item.kind === 'url')
    try {
      const generated = await generateActivityDraft(courseId, {
        files: files.map(item => item.file as File),
        // 後端只讀前 textChars 字；多送一個字讓它知道有截斷、標給老師看，又不會送出好幾 MB
        texts: texts.map(item => (item.text ?? '').slice(0, DRAFT_LIMITS.textChars + 1)),
        urls: urls.map(item => item.url ?? ''),
      }, controller.signal)
      if (controller.signal.aborted) return
      const byKind: Record<Kind, Item[]> = { file: files, text: texts, url: urls }
      const rows: Record<string, Source> = {}
      for (const source of generated.sources) {
        if (source.kind === 'search') continue
        const item = byKind[source.kind][source.index]
        if (item) rows[item.id] = source
      }
      setRead(rows)
      setResult(generated)
      deliver({ title: generated.title, scenario: generated.scenario })
    } catch (failure) {
      if (controller.signal.aborted) return
      setPhase('idle')
      setError(problemText(failure))
    }
  }

  function problemText(failure: unknown): ReactNode {
    const code = errorCode(failure)
    // 沒有連線時只寫一行（元件庫的提示訊息規則；跟「先試一次」同一種寫法）：一句說明，後半是連結
    if (code === 'AI_DRAFT_UNAVAILABLE') return <>{t('ai.errors.unavailable')}<Link className={styles.errorLink} to="/teach/ai-settings">{t('ai.errors.settingsLink')}</Link></>
    if (code === 'AI_DRAFT_UNREADABLE') return t('ai.errors.unreadable')
    if (code === 'AI_DRAFT_FILE_TOO_LARGE') return t('ai.errors.tooLarge')
    if (code === 'AI_DRAFT_FILE_TYPE') return t('ai.errors.fileTypeAny')
    if (code === 'AI_DRAFT_TOO_MANY') return t('ai.errors.tooMany')
    // 後端自己的期限、代理的期限（504；Cloudflare 是 524）、頁面自己的期限：同一句
    if (code === 'AI_DRAFT_TIMEOUT' || (failure instanceof ApiError && [504, 524].includes(failure.status))) return t('ai.errors.timeout')
    if (failure instanceof ApiError && failure.status === 413) return t('ai.errors.tooLarge')
    if (code === 'RATE_LIMITED' || (failure instanceof ApiError && failure.status === 429)) return t('ai.errors.rateLimited')
    return t('ai.errors.failed')
  }

  const reports = (result?.sources ?? []).filter(source => source.kind === 'search')
  const canGenerate = items.length > 0 && !blocked

  return <div className={styles.panel}>
    <div className={`${styles.scroll}${generating ? ` ${styles.busy}` : ''}`} aria-busy={generating || undefined}>
      <div
        className={`${styles.drop}${dragging ? ` ${styles.dragging}` : ''}`}
        onDragEnter={event => { event.preventDefault(); if (!generating) setDragging(true) }}
        onDragOver={event => { event.preventDefault(); if (!generating) setDragging(true) }}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        data-testid="ai-drop"
      >
        <div className={styles.fan} aria-hidden="true">
          <span className={`${styles.fanCard} ${styles.fanLeft}`}><DocumentIcon size={19} /></span>
          <span className={`${styles.fanCard} ${styles.fanMiddle}`}><PdfIcon size={21} /></span>
          <span className={`${styles.fanCard} ${styles.fanRight}`}><ImageIcon size={19} /></span>
        </div>
        <p className={styles.dropTitle}>{t('ai.dropTitle')}</p>
        <p className={styles.dropSub}>{t('ai.dropSub')}</p>
        <Button variant="outline" className={styles.upload} disabled={generating} onClick={() => fileInput.current?.click()}>
          <UploadIcon />{t('ai.upload')}
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPT}
          className={styles.fileInput}
          aria-label={t('ai.upload')}
          tabIndex={-1}
          onChange={event => { if (event.target.files) addFiles(event.target.files); event.target.value = '' }}
        />
      </div>

      <div className={styles.adders}>
        {(['text', 'url'] as const).map(kind => <button
          key={kind}
          type="button"
          className={`${styles.adder}${composer === kind ? ` ${styles.adderOn}` : ''}`}
          aria-expanded={composer === kind}
          aria-controls={composer === kind ? `${idBase}-composer` : undefined}
          disabled={generating}
          onClick={() => openComposer(kind)}
        >
          {kind === 'text' ? <TextIcon size={24} /> : <GlobeIcon size={24} />}
          <span className={styles.adderTitle}>{t(`ai.${kind}.title`)}</span>
          <span className={styles.adderSub}>{t(`ai.${kind}.sub`)}</span>
        </button>)}
      </div>

      {composer && <div ref={composerRef} id={`${idBase}-composer`} className={styles.composer}>
        {composer === 'text'
          ? <textarea className={styles.composerText} rows={4} value={draft} autoFocus aria-label={t('ai.text.label')}
              onChange={event => { setDraft(event.target.value); setComposerError(null) }} />
          : <input className={styles.composerUrl} type="url" inputMode="url" value={draft} autoFocus aria-label={t('ai.url.label')}
              placeholder="https://" aria-invalid={composerError ? true : undefined}
              onChange={event => { setDraft(event.target.value); setComposerError(null) }}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submitComposer() } }} />}
        {composerError && <FormError role="alert" className={styles.inlineError}>{composerError}</FormError>}
        <div className={styles.composerActions}>
          <Button variant="outline" className={styles.small} onClick={() => setComposer(null)}>{t('cancel')}</Button>
          <Button variant="primary" className={styles.small} disabled={!draft.trim()} onClick={submitComposer}>{t('ai.add')}</Button>
        </div>
      </div>}

      {items.length > 0 && <ul className={styles.items} aria-label={t('ai.listLabel')}>
        {items.map(item => {
          const { icon, tone } = item.kind === 'file' ? fileIcon(item.name)
            : { icon: item.kind === 'text' ? <TextIcon /> : <GlobeIcon />, tone: styles.soft }
          const source = read[item.id]
          return <li key={item.id} className={styles.item}>
            <span className={`${styles.icon} ${tone}`}>{icon}</span>
            <span className={`${styles.name}${item.kind === 'url' ? ` ${styles.url}` : ''}`} title={item.kind === 'text' ? item.text : item.url ?? item.name}>{item.name}</span>
            {source && !source.ok && <span className={styles.unread} title={t(`ai.note.${source.note ?? 'unreadable'}`)}>{t('ai.unread')}</span>}
            {source?.ok && source.note === 'truncated' && source.chars != null
              && <span className={styles.partial} title={t('ai.note.truncated')}>{t('ai.partial', { count: source.chars })}</span>}
            {item.file && !(source && (!source.ok || source.note === 'truncated')) && <span className={styles.size}>{formatSize(item.file.size)}</span>}
            {onMaterials && <span className={toMaterial(item) ? styles.toStudents : styles.aiOnly}
              title={t(toMaterial(item) ? 'ai.toStudentsHint' : 'ai.aiOnlyHint')}>{t(toMaterial(item) ? 'ai.toStudents' : 'ai.aiOnly')}</span>}
            {generating
              ? <span className={styles.rowSpin} aria-hidden="true"><span className={styles.spinnerSmall} /></span>
              : <IconButton tone="quiet" className={styles.remove} label={t('ai.remove', { name: item.name })} onClick={() => remove(item.id)}><CloseIcon /></IconButton>}
          </li>
        })}
      </ul>}

      {showSources && reports.length > 0 && <ul className={styles.sources} id={`${idBase}-sources`} aria-label={t('ai.sourcesLabel')}>
        {reports.map(report => <li key={report.url ?? report.name}>
          <a href={report.url ?? undefined} target="_blank" rel="noopener noreferrer">
            {report.outlet && <span className={styles.outlet}>{report.outlet}</span>}{report.name}
          </a>
        </li>)}
      </ul>}
      {result?.suggestion && phase !== 'generating' && <p className={styles.suggestion}>{t('ai.suggestion', { text: result.suggestion })}</p>}
      {(error ?? dropError) && <div ref={errorRef}><FormError role="alert" className={styles.inlineError}>{error ?? dropError}</FormError></div>}
    </div>

    <div className={styles.foot} data-feedback-avoid="">
      {phase === 'filled' && <span className={styles.done}><CheckIcon size={15} />{t('ai.filled')}</span>}
      {phase === 'filled' && reports.length > 0 && <button type="button" className={styles.sourcesToggle}
        aria-expanded={showSources} aria-controls={showSources ? `${idBase}-sources` : undefined}
        onClick={() => setShowSources(current => !current)}>{t('ai.sources')}</button>}
      {phase === 'kept' && result && <Button variant="outline" className={styles.grow} disabled={blocked}
        onClick={() => deliver({ title: result.title, scenario: result.scenario })}>{t('ai.fillLeft')}</Button>}
      {(phase === 'idle') && <Button variant="primary" className={styles.grow} disabled={!canGenerate} onClick={() => void generate()}>
        <SparkleIcon />{t('ai.generate')}
      </Button>}
      {generating && <Button variant="primary" className={`${styles.grow} ${styles.working}`} disabled>
        <span className={styles.spinner} aria-hidden="true" />{t('ai.reading', { count: items.length })}
      </Button>}
      {(phase === 'filled' || phase === 'kept') && <Button variant="outline" className={styles.grow} disabled={!canGenerate} onClick={() => void generate()}>
        <RegenerateIcon />{t('ai.regenerate')}
      </Button>}
    </div>

    {confirm && <Dialog
      title={t(courseId === null ? 'ai.replace.titleBank' : 'ai.replace.title')}
      onClose={() => setConfirm(null)}
      footer={<>
        <Button variant="quiet" data-autofocus onClick={() => setConfirm(null)}>{t('ai.replace.keep')}</Button>
        <Button variant="primary" onClick={() => { const question = confirm; setConfirm(null); fill(question) }}>{t('ai.replace.confirm')}</Button>
      </>}
    >
      <div className={styles.preview}>
        <p className={styles.previewTitle}>{confirm.title}</p>
        <p className={styles.previewBody}>{confirm.scenario}</p>
      </div>
    </Dialog>}
  </div>
}

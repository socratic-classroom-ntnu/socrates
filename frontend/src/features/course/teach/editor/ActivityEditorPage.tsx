import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  addActivityMaterialLink, ApiError, api, uploadActivityMaterial, type ActivityMaterial, type ActivityMaterialChoice,
} from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { useResource } from '../../../../contract/useResource'
import { useAuth } from '../../../auth/AuthContext'
import { DateTimeField } from '../../../../components/DateTimeField'
import { Dialog } from '../../../../components/Dialog'
import { errorCode, errorMessage } from '../../../../i18n/errors'
import { formatDateTime } from '../../../../i18n/format'
import { useT } from '../../../../i18n/useT'
import { Button, ButtonLink, describedBy, Field, FieldError, FieldHint, FormError, RequiredMark, StatusPill } from '../../../../ui'
import type { AiMaterial } from '../../bank/AiDraftPanel'
import { QuestionSidebar } from '../../bank/QuestionSidebar'
import { BeforeTrialProvider, TrialButton, TrialError, useTrialStart, type TrialSource } from '../../bank/Trial'
import { pyStrip } from '../../bank/sameQuestion'
import { useLocalizedResource } from '../../../../shared/useLocalizedResource'
import { shownName, shownTitle } from '../../reading'
import { ActivityGone, isNotFound } from '../ActivityGone'
import { DeleteActivityDialog } from '../DeleteActivityDialog'
import { NoReasonsNote } from '../NoReasonsNote'
import { dismissPublishing, isRunning, publishActivity, retryReasons, usePublishing } from '../publishActivity'
import { TranslationsCard } from '../../translations/TranslationsCard'
import { translateMissing } from '../../translations/translationApi'
import { activityDraftKey, type DraftMaterials, type LostMaterial, saveActivityDraft } from './draftStorage'
import {
  type ActivityForm, emptyForm, fromDraft, fromEpochSeconds, type Problem, problemsFrom422, toDraft, tooLong,
  toEpochSeconds, validate,
} from './editorState'
import { ErrorSummary } from './ErrorSummary'
import { MATERIAL_LIMITS, MaterialsCard } from './MaterialsCard'
import { type AiMaterialState, dismissKeys, emptyAiState, presentKeys, readMaterialSnapshot, saveMaterialSnapshot } from './aiMaterials'
import { locate } from './problemText'
import { scenarioLimit, textLength, titleLimit } from './scenarioLimit'
import { useActivityDraftRecovery } from './useActivityDraftRecovery'
import { questionSource, useQuestionPrefill } from './useQuestionPrefill'
import '../../../../styles/editor.css'

type View = components['schemas']['ActivityTeacherView']
type Course = components['schemas']['CourseTeacherView']
type Mode = 'new' | 'draft' | 'published' | 'locked' | 'readonly'
/** 剛建立的活動還有沒存好的：kept 會從本機暫存放回來，lost 連暫存都沒寫成 */
type Unsaved = 'kept' | 'lost'
/** 提示和確認視窗上的活動名稱照介面語言；表單欄位是原文 */
const titleOf = (view: View) => shownTitle({ title: view.draft.title, translated_title: view.translated_title })

type NavState = { copiedFrom?: string; copiedFromEnded?: boolean; notice?: 'savedToList' | 'draftChanged'; publishError?: string; publishStatus?: number; fromTrial?: boolean; adoptDraft?: boolean; unsaved?: Unsaved; lostMaterials?: LostMaterial[]; publishing?: boolean } | null

function modeOf(view: View | null): Mode {
  if (!view) return 'new'
  const can = (action: string) => view.available_actions.includes(action as View['available_actions'][number])
  if (!can('update') && !can('update_details')) return 'readonly'
  if (view.locked) return 'locked'
  return view.status === 'draft' ? 'draft' : 'published'
}

/** The two fields a locked activity still takes, not yet as the server has them. */
function detailsChanged(form: ActivityForm, view: View): boolean {
  const saved = fromDraft(view.draft)
  return form.title.trim() !== saved.title || form.end.date !== saved.end.date || form.end.time !== saved.end.time
}

const nowSeconds = () => Date.now() / 1000
const AI_HIGHLIGHT_MS = 2400
// The end time offered when the teacher picks the day the activity starts.
const END_DEFAULT_AHEAD_MINUTES = 60
/** How long the server keeps a material no activity has yet (backend materials.py UNATTACHED_SECONDS). */
const UNATTACHED_MS = 2 * 24 * 60 * 60 * 1000

/** T3／T3E／T3L: create or edit an activity; the mode comes from the route and the activity's actions. */
export function ActivityEditorPage() {
  const { t } = useT('editor')
  const { courseId, activityId } = useParams()
  const location = useLocation()
  const activity = useResource<View>(activityId ? `/activities/${activityId}` : null)
  const cid = courseId ?? activity.data?.course_id ?? null
  // 等待發布時草稿在別處改過：用最新的草稿重開這一頁，老師確認的才是下次會發布的內容
  const [reopened, setReopened] = useState<{ id: string; round: number } | null>(null)
  const course = useLocalizedResource<Course>(cid ? `/courses/${cid}?role=teacher` : null, { keep: true })

  // 只拿這個網址自己的活動初始化表單（複製後換網址時，不能用上一個活動的內容）
  const own = activityId ? (activity.data?.id === activityId ? activity.data : null) : null
  if ((activityId && !own) || !course.data) {
    const error = activity.error ?? course.error
    if (!error) return <main className="editor-page" aria-busy="true" />
    if (activityId && isNotFound(error)) return <ActivityGone />
    return <main className="editor-page editor-page--message">
      <h1>{isNotFound(error) ? t('teach:course.notFound.title') : errorMessage(t, error)}</h1>
      <ButtonLink variant="outline" to="/?tab=teach">{t('crumb')}</ButtonLink>
    </main>
  }
  const again = own && reopened?.id === own.id ? reopened : null
  return <Editor
    key={(activityId ?? 'new:' + courseId) + ':' + (again?.round ?? 0)}
    course={course.data}
    view={own}
    reload={activity.reload}
    reopen={async () => {
      await activity.reload()
      if (own) setReopened({ id: own.id, round: (again?.round ?? 0) + 1 })
    }}
    navState={again ? { notice: 'draftChanged' } : location.state as NavState}
  />
}

function Editor({ course, view, reload, reopen, navState }: { course: Course; view: View | null; reload(): Promise<void>; reopen(): Promise<void>; navState: NavState }) {
  const { t, locale } = useT('editor')
  const { account } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const mode = modeOf(view)
  // 從「先試一次」回來（題庫 3/3）：去之前表單已寫進本機暫存，直接用它、不問要不要恢復
  const fromTrial = mode === 'new' && navState?.fromTrial === true
  const [form, setForm] = useState<ActivityForm>(() => view ? fromDraft(view.draft) : emptyForm())
  const [dirty, setDirty] = useState(false)
  // 每次改表單加一：存檔回來時，送出後又改過的內容不算已存，草稿與未存狀態要留著
  const edits = useRef(0)
  const [baseline] = useState(form)
  // 前端 validate 找到的問題，打字時補好就拿掉；後端回的問題留到下一次送出
  const [clientProblems, setClientProblems] = useState<Problem[]>([])
  const [serverProblems, setServerProblems] = useState<Problem[]>(navState?.publishError === 'ACTIVITY_TIME_INVALID' ? [{ field: 'end', kind: 'endPast' }] : [])
  const problems = [...clientProblems, ...serverProblems.filter(p => !clientProblems.some(c => c.field === p.field))]
  const [gone, setGone] = useState(false)
  const [notice, setNotice] = useState<ReactNode>(navState?.notice ? t(`notices.${navState.notice}`) : null)
  // 存檔時活動的狀態已經不是這一頁以為的；原因看重讀後的模式，不看錯誤碼（鎖住又結束的活動回的是「鎖住」）
  const [stale, setStale] = useState(false)
  const [publishFailed, setPublishFailed] = useState(false)
  const [unsaved, setUnsaved] = useState(navState?.unsaved ?? null)
  // 建立後發布失敗、而且不是時間問題：到了編輯頁要說明原因
  const [failure, setFailure] = useState<unknown>(navState?.publishError && navState.publishError !== 'ACTIVITY_TIME_INVALID'
    ? new ApiError(navState.publishStatus ?? 0, navState.publishError) : null)
  const [working, setWorking] = useState(false)
  // 同一批點擊在畫面停用按鈕前就到了，也只做一次
  const running = useRef(false)
  // 這個活動正在發布（從這一頁、離開後又回來，或剛從新增頁換過來）：表單與按鈕不能動，等 AI 時建立鍵轉圈
  const publishing = usePublishing().get(view?.id ?? '')
  const busy = working || isRunning(publishing)
  const preparing = publishing?.step === 'writing'
  // 在這裡按的發布，成功後回課程頁；離開過又回來的留在這一頁說結果
  const follow = useRef(navState?.publishing === true)
  const columns = useRef<HTMLDivElement>(null)
  // 多語版本區塊的「手改過的譯文會被換掉」提醒，顯示在老師正在改的欄位下面
  const [translationNotice, setTranslationNotice] = useState<HTMLDivElement | null>(null)
  useEffect(() => { columns.current?.toggleAttribute('inert', preparing) }, [preparing])
  const [closed, setClosed] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [focusField, setFocusField] = useState<string | null>(null)
  // AI 出題填入兩欄：短暫淺綠高亮（每次填入加一，計時從頭算）
  const [aiFilled, setAiFilled] = useState(0)
  const [highlight, setHighlight] = useState(false)
  // AI 出題生成中不能「先試一次」：試答會離開這頁，右側欄加入的資料和生成結果都會不見
  const [aiGenerating, setAiGenerating] = useState(false)
  const coursePath = `/teach/courses/${course.id}`
  // 老師改題目時剛好有學生開始（或活動結束）：題目存不進去了。欄位顯示學生看到的那一版，
  // 老師寫的留在 form.scenario：本機暫存照樣記著，「複製成新活動」時帶過去。
  const unsavedScenario = view !== null && (mode === 'locked' || mode === 'readonly') && pyStrip(form.scenario) !== pyStrip(view.draft.scenario)
  const shownScenario = unsavedScenario ? view.draft.scenario : form.scenario
  // 給學生看的資料：上傳與加連結時就存進伺服器（還沒掛到活動上），按儲存時才把整份清單送出
  // 從「先試一次」回來：去之前的清單（含 AI 帶入的標記）還在這個分頁的 sessionStorage 裡
  const [snapshot] = useState(() => fromTrial && account ? readMaterialSnapshot(account.id, course.id) : null)
  const [materials, setMaterials] = useState<ActivityMaterial[]>(snapshot?.materials ?? [])
  const [materialsFailed, setMaterialsFailed] = useState(false)
  // AI 出題帶入的是哪幾筆、老師按 × 移除過哪些（不再帶回）；跟著清單一起暫存在這台裝置，不打後端
  const [ai, setAi] = useState<AiMaterialState>(snapshot?.ai ?? emptyAiState())
  const [importing, setImporting] = useState(false)
  const [importFailed, setImportFailed] = useState(0)
  // 上傳與存檔會在兩次 render 之間交錯：存檔時要拿的是最新的清單，不是按下按鈕那一刻的
  const materialsNow = useRef(materials)
  // 清單有沒有動過（沒動就不送 PUT）；只有存檔流程讀它，不需要重畫
  const changedNow = useRef(Boolean(snapshot?.materials.length))
  const aiNow = useRef(ai)
  aiNow.current = ai
  const importQueue = useRef<Promise<void>>(Promise.resolve())
  // 卡片上還在路上的上傳與加連結：存檔前要等它們回來，否則活動會在沒有附件的情況下發布
  const pendingWork = useRef(new Set<Promise<void>>())
  const viewId = view?.id ?? null
  // 這一頁見過的每份資料：什麼時候加進來的（毫秒），0 是本來就掛在活動上；跟著清單一起暫存
  const addedAt = useRef<Record<string, number>>(Object.fromEntries((snapshot?.materials ?? []).map(item => [item.id, Date.now()])))
  // 恢復草稿時活動的清單還沒讀到：先留著，讀到再合併
  const waitingDraft = useRef<DraftMaterials | null>(null)
  const listRead = useRef(viewId === null)
  // 已經不在伺服器上、沒辦法放回清單或存進活動的資料名稱
  const [lostMaterials, setLostMaterials] = useState<LostMaterial[]>(navState?.lostMaterials ?? [])
  const lostNow = useRef(lostMaterials)
  // 編輯既有活動：清單讀回來之前不能增刪，否則晚到的舊清單會蓋掉剛上傳的檔
  const [materialsLoading, setMaterialsLoading] = useState(viewId !== null)
  useEffect(() => {
    if (!viewId) return
    let live = true
    ;(api(`/activities/${viewId}/materials`) as Promise<{ items: ActivityMaterial[] }>).then(
      list => { if (live && !listRead.current) materialsRead(list.items) },
      () => { if (live) { setMaterialsFailed(true); setMaterialsLoading(false) } },
    )
    return () => { live = false }
  }, [viewId])

  function setMaterialsNow(items: ActivityMaterial[]) {
    materialsNow.current = items
    setMaterials(items)
  }

  function setLostNow(lost: LostMaterial[]) {
    lostNow.current = lost
    setLostMaterials(lost)
  }

  /** Newly found gone, next to the ones already known. */
  function addLost(found: LostMaterial[]) {
    if (found.length) setLostNow([...lostNow.current.filter(item => !found.some(other => other.id === item.id)), ...found])
  }

  /** Whether publishing (or leaving, on a locked activity) has to stop once more: some file is gone
   * and no press has stopped to say so yet. This one does; the next goes on. */
  function stopForLost(): boolean {
    if (lostNow.current.every(item => item.told)) return false
    setLostNow(lostNow.current.map(item => ({ ...item, told: true })))
    return true
  }

  function changeMaterials(items: ActivityMaterial[]) {
    for (const item of items) addedAt.current[item.id] ??= Date.now()
    setMaterialsNow(items)
    changedNow.current = true
    setDirty(true)
  }

  /** The activity's own list arrived; a draft restored before it is put on top of it now. */
  function materialsRead(items: ActivityMaterial[]) {
    listRead.current = true
    for (const item of items) addedAt.current[item.id] = 0
    setMaterialsNow(items)
    setMaterialsLoading(false)
    setMaterialsFailed(false)
    if (waitingDraft.current) restoreMaterials(waitingDraft.current)
  }

  /** What this device keeps of the list; undefined when the teacher has not touched it and no file is
   * gone. A new activity's empty list is kept when something was taken out: perhaps the answers, which
   * AI 出題 must not bring back after a reload. */
  function keptMaterials(): DraftMaterials | undefined {
    if (waitingDraft.current) return waitingDraft.current
    const lost = lostNow.current
    const { dismissed, fromAi } = aiNow.current
    if (!lost.length && (viewId ? !changedNow.current : !materialsNow.current.length && !dismissed.length)) return undefined
    const list = changedNow.current ? { items: materialsNow.current, added: addedAt.current } : { items: [], added: {} }
    return { ...list, ...(lost.length && { lost }), ...(dismissed.length && { dismissed }), ...(Object.keys(fromAi).length && { fromAi }) }
  }

  /** The list as the teacher left it: order and what they took out. One the server has deleted
   * since is named instead of listed; one put on the activity elsewhere meanwhile stays. One hidden
   * from students, here or on the server, stays hidden. */
  function restoreMaterials(kept: DraftMaterials) {
    addLost(kept.lost ?? [])
    aiNow.current = {
      fromAi: { ...kept.fromAi, ...aiNow.current.fromAi },
      dismissed: [...new Set([...(kept.dismissed ?? []), ...aiNow.current.dismissed])],
    }
    setAi(aiNow.current)
    // 清單沒有沒存的改動，只記著缺了哪些：清單用伺服器上的
    if (!Object.keys(kept.added).length) return
    waitingDraft.current = listRead.current ? null : kept
    if (!listRead.current) return
    const attached = viewId ? materialsNow.current : []
    const lost: LostMaterial[] = []
    const items: ActivityMaterial[] = []
    for (const item of kept.items) {
      const current = attached.find(other => other.id === item.id)
      if (current) items.push({ ...current, visible: current.visible && item.visible })
      else if (Date.now() - (kept.added[item.id] || 0) < UNATTACHED_MS) items.push(item)
      else lost.push({ id: item.id, title: item.title })
    }
    addedAt.current = { ...kept.added, ...Object.fromEntries(attached.map(item => [item.id, 0])) }
    changeMaterials([...items, ...attached.filter(item => !(item.id in kept.added))])
    addLost(lost)
  }

  function trackMaterialWork(work: Promise<void>) {
    pendingWork.current.add(work)
    const done = () => { pendingWork.current.delete(work) }
    work.then(done, done)
  }

  /** Every upload, link and AI import still on its way has come back (each settles on its own). */
  async function materialsSettled() {
    while (pendingWork.current.size) await Promise.allSettled([...pendingWork.current])
    await importQueue.current
  }

  function removedMaterial(item: ActivityMaterial) {
    setAi(current => ({ ...current, dismissed: [...current.dismissed, ...dismissKeys(item, current)] }))
  }

  function restoredMaterial(item: ActivityMaterial) {
    setAi(current => { const keys = dismissKeys(item, current); return { ...current, dismissed: current.dismissed.filter(key => !keys.includes(key)) } })
  }

  /** AI 出題 got a PDF or link: it joins 給學生看的資料 at once, through the same upload and link
   * calls as the card, for students like any added there. Not one already in the list, nor one the
   * teacher took out with × on the card. */
  function importAiMaterials(sources: AiMaterial[]) {
    importQueue.current = importQueue.current.then(async () => {
      const seen = presentKeys(materialsNow.current, aiNow.current)
      const wanted = sources.filter(source => {
        const keys = source.kind === 'pdf' ? [source.key, `pdfname:${source.file.name}`] : [source.key]
        if (keys.some(key => seen.has(key) || aiNow.current.dismissed.includes(key))) return false
        keys.forEach(key => seen.add(key))
        return true
      })
      if (!wanted.length) return
      setImporting(true)
      setImportFailed(0)
      let failed = 0
      for (const source of wanted) {
        if (materialsNow.current.length >= MATERIAL_LIMITS.perActivity) break
        try {
          const added = source.kind === 'pdf'
            ? await uploadActivityMaterial(course.id, source.file)
            : await addActivityMaterialLink(course.id, source.url)
          aiNow.current = { ...aiNow.current, fromAi: { ...aiNow.current.fromAi, [added.id]: source.key } }
          changeMaterials([...materialsNow.current, added])
          setAi(aiNow.current)
        } catch {
          failed += 1
        }
      }
      setImporting(false)
      setImportFailed(failed)
    })
  }

  /** × in AI 出題: the copy it brought into 給學生看的資料 goes too (never the teacher's own upload of
   * the same file). Queued behind the imports, so one still uploading is taken out when it lands. */
  function removeAiMaterial(key: string) {
    importQueue.current = importQueue.current.then(() => {
      const ids = Object.keys(aiNow.current.fromAi).filter(id => aiNow.current.fromAi[id] === key)
      if (!ids.length) return
      const fromAi = { ...aiNow.current.fromAi }
      ids.forEach(id => { delete fromAi[id] })
      aiNow.current = { ...aiNow.current, fromAi }
      setAi(aiNow.current)
      if (materialsNow.current.some(item => ids.includes(item.id))) changeMaterials(materialsNow.current.filter(item => !ids.includes(item.id)))
    })
  }

  /** The whole list onto the activity, each as visible or hidden as it was; nothing to send when it
   * was not touched. Callers wait for materialsSettled() first, and the card is blocked while
   * saving, so the list sent is the one the teacher sees. The server refuses a list with one it no
   * longer has: the others are saved, and the lost ones are kept in lostNow (and show on the card). */
  async function saveMaterials(activityId: string) {
    const path = `/activities/${activityId}/materials`
    const read = async () => (await api(path) as { items: ActivityMaterial[] }).items
    if (waitingDraft.current) materialsRead(await read())
    if (!changedNow.current) return
    const wanted = materialsNow.current
    const put = async (chosen: ActivityMaterial[]) => {
      const items: ActivityMaterialChoice[] = chosen.map(item => ({ id: item.id, visible: item.visible }))
      return (await api(path, 'PUT', { items }) as { items: ActivityMaterial[] }).items
    }
    let saved: ActivityMaterial[]
    const lost = new Set<string>()
    try {
      saved = await put(wanted)
    } catch (error) {
      if (errorCode(error) !== 'MATERIAL_NOT_FOUND') throw error
      // It does not say which: those already on the activity are there, the others are tried one by one
      const there = new Set((await read()).map(item => item.id))
      for (const item of wanted.filter(other => !there.has(other.id))) {
        try {
          await put(wanted.filter(other => there.has(other.id) || other.id === item.id))
          there.add(item.id)
        } catch (failure) {
          if (errorCode(failure) !== 'MATERIAL_NOT_FOUND') throw failure
          lost.add(item.id)
        }
      }
      saved = await put(wanted.filter(item => !lost.has(item.id)))
    }
    for (const item of saved) addedAt.current[item.id] = 0
    setMaterialsNow(saved)
    changedNow.current = false
    addLost(wanted.filter(item => lost.has(item.id)).map(({ id, title }) => ({ id, title })))
  }

  // 新增活動頁網址帶的題目（題庫 1/3〈新增活動頁帶入題目〉）：只在打開時讀一次。
  // 從試答回來時，表單就是這一頁剛才的內容（本機暫存），不再帶入題目
  const [searchParams, setSearchParams] = useSearchParams()
  const [source] = useState(() => view || fromTrial ? null : questionSource(searchParams))
  const prefill = useQuestionPrefill(source, question => {
    edits.current += 1
    setForm(current => ({ ...current, ...question }))
    setDirty(true)
  })
  // 讀到就從網址拿掉（不等結果）：重新整理或試答回來都不會再讀一次原題、蓋掉老師後來寫的，
  // 讀取失敗的重試只在這一頁。navigation state（試答回來的 fromTrial）要留著，暫存才會被採用
  const carriesQuestion = !view && questionSource(searchParams) !== null
  useEffect(() => {
    if (!carriesQuestion) return
    setSearchParams(current => {
      const next = new URLSearchParams(current)
      next.delete('topic')
      next.delete('bankItem')
      return next
    }, { replace: true, state: location.state })
  }, [carriesQuestion, setSearchParams, location.state])
  const prefilling = prefill.status === 'loading'

  // 讀題目時先不碰本機暫存；帶入成功時帶入的題目優先，不問要不要恢復
  const draftKey = mode === 'readonly' || !account || prefilling ? null
    : activityDraftKey(account.id, view ? { kind: 'activity', activityId: view.id } : { kind: 'new', courseId: course.id })
  const recovery = useActivityDraftRecovery({
    key: draftKey, form, setForm: (restored, kept) => { edits.current += 1; setForm(restored); setDirty(true); prefill.abandon(); if (kept) restoreMaterials(kept) }, dirty, baseline,
    materials, keptMaterials,
    skipOffer: prefill.status === 'filled',
    adopt: fromTrial || navState?.adoptDraft === true,
  })
  const trial = useTrialStart(beforeTrial, readyForTrial)
  // 跟後端一樣去掉頭尾空白再看（pyStrip，不用 trim）：兩欄都有字、在活動上限內才能試
  const trialTitle = pyStrip(form.title)
  const trialScenario = pyStrip(form.scenario)
  // 試答的「老師的資料」就是目前清單上學生看得到的資料（試答時複製一份，不動這裡的）
  const forStudents = (items: ActivityMaterial[]) => items.filter(item => item.visible).map(item => item.id)
  const trialSource: TrialSource | null = trialTitle && trialScenario && tooLong(form).length === 0
    && !importing
    ? { kind: 'typed', title: trialTitle, scenario: trialScenario, materialIds: forStudents(materials) } : null
  /** 先試一次：等上傳、加連結、AI 帶入都回來，試答的「老師的資料」用那時的清單。 */
  async function readyForTrial(source: TrialSource): Promise<TrialSource> {
    await materialsSettled()
    return source.kind === 'typed' ? { ...source, materialIds: forStudents(materialsNow.current) } : source
  }
  async function beforeTrial() {
    if (account && mode === 'new') saveMaterialSnapshot(account.id, course.id, { materials: materialsNow.current, ai: aiNow.current })
    await recovery.saveNow()
  }

  // 讀完暫存就把 navigation state 拿掉：之後重新整理照平常的規則（會問要不要恢復）
  const adopted = (fromTrial || navState?.adoptDraft === true) && draftKey !== null && !recovery.checking
  useEffect(() => {
    if (adopted) navigate(location.pathname + location.search, { replace: true, state: fromTrial ? null : { ...navState, adoptDraft: undefined, unsaved: undefined } })
  }, [adopted, fromTrial, navState, location.pathname, location.search, navigate])

  useEffect(() => {
    if (!aiFilled) return
    setHighlight(true)
    const timer = setTimeout(() => setHighlight(false), AI_HIGHLIGHT_MS)
    return () => clearTimeout(timer)
  }, [aiFilled])

  useEffect(() => {
    if (!focusField) return
    document.getElementById(focusField)?.focus()
    setFocusField(null)
  }, [focusField])

  function change(next: ActivityForm) {
    // 老師自己動了活動名稱或情境：網址帶的題目讀取失敗留下的「重試」拿掉，之後讀到的不會蓋過他寫的
    if (next.title !== form.title || next.scenario !== form.scenario) prefill.abandon()
    edits.current += 1
    setForm(next)
    setDirty(true)
    // 已經顯示的錯誤，補好的就拿掉；沒顯示過的不在打字時冒出來
    if (clientProblems.length) setClientProblems(current => validate(next, nowSeconds(), { startFixed: !startEditable }).filter(p => current.some(c => c.field === p.field)))
  }

  // 從右側欄或挑選視窗帶入題目（題庫 2/3）：只換兩欄，跟打字一樣會進本機暫存；
  // 收合的卡片展開、游標到活動名稱，上次存檔留下的錯誤和「找不到這個題目」一併清掉
  function applyQuestion(question: { title: string; scenario: string }, from: 'bank' | 'ai' = 'bank') {
    if (from === 'ai') setAiFilled(current => current + 1)
    edits.current += 1
    setForm(current => ({ ...current, title: question.title, scenario: question.scenario }))
    setDirty(true)
    setClientProblems([])
    setServerProblems([])
    setFailure(null)
    prefill.abandon()
    setClosed(false)
    setFocusField('title')
  }

  function jump(problem: Problem) {
    setClosed(false)
    setFocusField(problem.field)
  }

  // 有錯就展開，再跳到第一個錯的欄位（頂端摘要只有一句，不再逐條列出）
  function reveal(found: Problem[]) {
    if (!found.length) return
    jump(found[0])
  }

  function check(fields?: string[]): boolean {
    const found = validate(form, nowSeconds(), { startFixed: !startEditable }).filter(p => !fields || fields.includes(p.field))
    setClientProblems(found)
    setServerProblems([])
    setFailure(null)
    setNotice(null)
    setStale(false)
    reveal(found)
    return found.length === 0
  }

  function draftBody() {
    const body = toDraft(form)
    // 已開放的活動重新發布時沿用原本的開放時間，不能送 null（否則變成「現在」）
    if (mode === 'published' && view?.status === 'open') body.starts_at = view.starts_at
    return body
  }

  async function rejected(error: unknown) {
    const code = errorCode(error)
    const fields = code === 'ACTIVITY_TIME_INVALID' ? [{ field: 'end', kind: 'endPast' } as Problem]
      : error instanceof ApiError && error.status === 422 ? problemsFrom422(error.detail) : []
    if (fields.length) {
      setServerProblems(fields)
      reveal(fields)
    } else if (error instanceof ApiError && error.status === 404) {
      setGone(true)
    } else if (code === 'ACTIVITY_LOCKED' || code === 'ACTIVITY_ACTION_UNAVAILABLE' || code === 'EXPANSION_LOCKED') {
      // 別人（或第一位學生）先改了狀態：重新載入，模式依新的狀態重算，表單內容保留
      await reload()
      setStale(true)
    } else {
      setFailure(error)
    }
  }

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setWorking(true)
    try { await work() } catch (error) { await rejected(error) } finally { running.current = false; setWorking(false) }
  }

  useEffect(() => {
    if (!view || !publishing || isRunning(publishing)) return
    const done = publishing.step === 'published' || publishing.step === 'noReasons'
    if (done && follow.current) { // 課程頁會說結果
      navigate(coursePath)
      return
    }
    dismissPublishing(view.id)
    if (publishing.step === 'draftChanged') void reopen()
    else if (done || mode === 'published') {
      const told = [
        publishing.step === 'noReasons' ? t('notices.noReasons') : null,
        publishing.untranslated ? t('notices.untranslated', { count: publishing.untranslated }) : null,
        publishing.translation ? t(`notices.translation.${publishing.translation}`) : null,
      ].filter(Boolean)
      if (told.length) setNotice(<>{told.join(' ')}{publishing.step === 'noReasons' &&
        <NoReasonsNote why={publishing.why} onRetry={() => { setNotice(null); void retryReasons(view.id, publishing) }} />}</>)
      setPublishFailed(!done)
      void reload()
    } else void rejected(publishing.error)
  }, [publishing])

  /** The server has what was sent; only clear the local draft when nothing changed since. */
  async function saved(sent: number): Promise<boolean> {
    if (edits.current !== sent) return false
    await recovery.clear()
    setDirty(false)
    return true
  }

  async function saveNew(publish: boolean) {
    if (!check()) return
    await run(async () => {
      await materialsSettled()
      const sent = edits.current
      const created: View = await api(`/courses/${course.id}/activities`, 'POST', draftBody())
      const editPath = `/teach/activities/${created.id}/edit`
      // 活動已經建立：還沒存完的從這裡起記在它底下，清單存好才清掉
      const keep = async () => account ? recovery.moveTo(activityDraftKey(account.id, { kind: 'activity', activityId: created.id })) : false
      await keep()
      try {
        await saveMaterials(created.id)
      } catch (error) {
        // The activity exists now: never stay on 新增活動 (a second click would make another one).
        // The edit page puts the list back from this device, to be saved again there.
        const unsaved: Unsaved = await keep() ? 'kept' : 'lost'
        return navigate(editPath, { replace: true, state: { adoptDraft: true, unsaved, publishError: errorCode(error) ?? 'UNKNOWN', publishStatus: error instanceof ApiError ? error.status : 0 } })
      }
      // 有資料已經不在了：先不發布，讓老師在編輯頁看到少了哪幾份
      const stop = publish && stopForLost()
      const current = edits.current === sent
      if ((!publish && lostNow.current.length) || stop || !current) {
        const kept = await keep()
        // 都存進伺服器了，只是提醒沒寫進本機暫存：提醒跟著網頁帶過去，新增頁的舊暫存不用留
        if (!kept && current) await recovery.clear()
        return navigate(editPath, { replace: true, state: { notice: 'savedToList', adoptDraft: true, lostMaterials: lostNow.current, ...(!kept && !current && { unsaved: 'lost' }) } })
      }
      await saved(sent)
      if (!publish) return navigate(editPath, { replace: true, state: { notice: 'savedToList' } })
      // 網址先換成編輯頁再等：重新整理會看到這份草稿，不會是空白表單
      void publishActivity(created)
      navigate(editPath, { replace: true, state: { publishing: true } })
    })
  }

  async function saveExisting(publish: boolean) {
    if (!view || !check()) return
    await run(async () => {
      await materialsSettled()
      const sent = edits.current
      const updated: View = await api(`/activities/${view.id}`, 'PUT', draftBody())
      // 草稿換了：重讀活動，多語版本區塊跟著重讀（不讓老師等）
      if (updated.draft_version !== view.draft_version) void reload()
      // 資料清單存好才清掉本機暫存：清單沒存成時，重新整理還找得回來
      await saveMaterials(view.id)
      setUnsaved(null)
      // 有資料已經不在了：先不發布；本機暫存留著，重新整理後提醒才不會不見
      const stop = publish && stopForLost()
      if (stop || (!publish && lostNow.current.length)) {
        await recovery.saveNow()
        setNotice(t('notices.saved'))
        if (stop) void reload()
        return
      }
      const current = await saved(sent)
      if (!publish || !current) {
        setNotice(t('notices.saved'))
        return
      }
      follow.current = true
      await publishActivity(updated)
    })
  }

  async function saveDetails() {
    if (!view || !check(['title', 'end'])) return
    const body: Record<string, unknown> = {}
    if (form.title.trim() !== view.draft.title) body.title = form.title.trim()
    // 表單只到分鐘：和原本的結束時間比「日期＋時刻」，不比秒數，否則沒改也會送出
    const original = view.ends_at === null ? null : fromEpochSeconds(view.ends_at)
    const end = toEpochSeconds(form.end.date, form.end.time)
    if (end !== null && (original?.date !== form.end.date || original?.time !== form.end.time)) body.ends_at = end
    await run(async () => {
      await materialsSettled()
      // 沒有改任何東西：和成功一樣回課程頁，不送 PATCH
      if (Object.keys(body).length === 0 && !changedNow.current && !waitingDraft.current && !lostNow.current.length) {
        // 還有沒存進去的題目：留在這一頁，提醒還在畫面上
        if (unsavedScenario) return recovery.saveNow()
        return navigate(coursePath)
      }
      const sent = edits.current
      if (Object.keys(body).length > 0) {
        await api(`/activities/${view.id}`, 'PATCH', body)
        void reload()
      }
      // 改了名稱就補翻標題；不讓老師等，翻不成學生看原文
      if (body.title !== undefined) void translateMissing('activities', view.id).catch(() => 0)
      await saveMaterials(view.id)
      if (stopForLost()) {
        await recovery.saveNow()
        setNotice(t('notices.saved'))
        return void reload()
      }
      if (unsavedScenario) {
        // 題目沒有存進去：暫存不能清，也不離開，讓老師決定要不要複製
        await recovery.saveNow()
        setNotice(t('notices.saved'))
        return void reload()
      }
      if (!(await saved(sent))) return setNotice(t('notices.saved'))
      navigate(coursePath)
    })
  }

  async function copy() {
    if (!view) return
    await run(async () => {
      const created: View = await api(`/activities/${view.id}/copy`, 'POST')
      const adoptDraft = unsavedScenario && await carryScenario(created)
      navigate(`/teach/activities/${created.id}/edit`, { state: { copiedFrom: titleOf(view), copiedFromEnded: view.status === 'ended', ...(adoptDraft && { adoptDraft }) } })
    })
  }

  /** The question that could not be saved here goes onto the copy. True when only this device could
   * take it (too long for the server, say): the copy's page then puts it back from there. */
  async function carryScenario(created: View): Promise<boolean> {
    let onDevice = false
    try {
      await api(`/activities/${created.id}`, 'PUT', { ...created.draft, scenario: pyStrip(form.scenario) })
    } catch (error) {
      const target = account && activityDraftKey(account.id, { kind: 'activity', activityId: created.id })
      onDevice = target !== null && await saveActivityDraft(target, { ...fromDraft(created.draft), scenario: form.scenario }, new Date().toISOString())
      // Nowhere to keep it: stay here, where it still is.
      if (!onDevice) throw error
    }
    // It lives on the copy now; what else is unsaved here stays kept for this activity.
    await recovery.flush()
    await recovery.clear()
    if (account && view && mode === 'locked' && (detailsChanged(form, view) || keptMaterials())) {
      await saveActivityDraft(activityDraftKey(account.id, { kind: 'activity', activityId: view.id }), { ...form, scenario: view.draft.scenario }, new Date().toISOString(), keptMaterials())
    }
    return onDevice
  }

  async function cancel() {
    // 先試一次還在等附件：先讓它作廢，存暫存的這段時間它也不能把頁面帶去試答
    trial.cancel()
    await recovery.flush()
    navigate(coursePath)
  }

  const fieldError = (field: string) => { const p = [...tooLong({ title: form.title, scenario: shownScenario }), ...problems].find(x => x.field === field); return p ? locate(p, t).message : null }
  const count = (value: string, max: number) => value ? t('fields.count', { count: textLength(value), max }) : undefined
  const startEditable = mode === 'new' || mode === 'draft' || (mode === 'published' && view?.status === 'scheduled')
  const readonlyAll = mode === 'readonly'
  // 讀網址帶的題目時表單先不能編輯
  const frozen = readonlyAll || prefilling
  /** 發布鍵上的字：等 AI 時換成轉圈和「準備中…」。 */
  const publishLabel = (label: string) => preparing
    ? <><svg className="editor-head__spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>{t('actions.preparing')}</>
    : label

  const buttons: ReactNode = {
    new: <>
      <Button variant="quiet" className="editor-head__button" disabled={busy} onClick={() => void cancel()}>{t('actions.cancel')}</Button>
      <Button variant="outline" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveNew(false)}>{t('actions.saveToList')}</Button>
      <Button variant="primary" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveNew(true)}>{publishLabel(t('actions.create'))}</Button>
    </>,
    draft: <>
      <Button variant="quiet" className="editor-head__button" disabled={busy} onClick={() => void cancel()}>{t('actions.cancel')}</Button>
      <Button variant="outline" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveExisting(false)}>{t('actions.saveChanges')}</Button>
      <Button variant="primary" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveExisting(true)}>{publishLabel(t('actions.create'))}</Button>
    </>,
    published: <>
      <Button variant="quiet" className="editor-head__button" disabled={busy} onClick={() => void cancel()}>{t('actions.cancel')}</Button>
      <Button variant="primary" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveExisting(true)}>{publishLabel(t('actions.saveChanges'))}</Button>
    </>,
    locked: <>
      <Button variant="quiet" className="editor-head__button" disabled={busy} onClick={() => void cancel()}>{t('actions.cancel')}</Button>
      <Button variant="primary" className="editor-head__button" disabled={busy || prefilling} onClick={() => void saveDetails()}>{t('actions.saveChanges')}</Button>
    </>,
    readonly: <ButtonLink variant="quiet" className="editor-head__button" to={coursePath}>{t('actions.back')}</ButtonLink>,
  }[mode]

  // 表單裡改了、還沒存的原文：多語版本區塊用它提醒
  const changingOriginals = view ? (['title', 'scenario'] as const).filter(field =>
    pyStrip(field === 'title' ? form.title : shownScenario) !== pyStrip(view.draft[field])) : []

  const canDelete = view?.available_actions.includes('delete')
  const banner = mode === 'locked' || mode === 'readonly'
    ? <div className="editor-banner editor-banner--locked">
        <div>
          {mode === 'locked' && <strong>{t('locked.title')}</strong>}
          <p>{mode === 'readonly' ? t('locked.readonlyBody') : view?.has_unpublished_changes ? t('locked.pendingBody') : t('locked.body')}</p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void copy()}>{t('actions.copy')}</Button>
      </div>
    : null

  // 挑選視窗裡的「先試一次」「看試答紀錄」也要先把表單寫進本機暫存再走
  return <BeforeTrialProvider value={beforeTrial}><main className="editor-page" aria-busy={prefilling || undefined}>
    <header className="editor-head">
      <div className="editor-head__title">
        <nav className="editor-crumbs" aria-label={t('crumb')}><Link to="/?tab=teach">{t('crumb')}</Link><span aria-hidden="true">/</span><Link to={coursePath}>{shownName(course)}</Link></nav>
        <div className="editor-head__row">
          <h1>{view ? t('titleEdit') : t('titleNew')}</h1>
          {view && <StatusPill tone={view.status}>{t(`teach:status.${view.status}`)}</StatusPill>}
        </div>
        {!readonlyAll && <span className="editor-autosave" role="status">{recovery.savedAt ? t('autosave.saved') : t('autosave.idle')}</span>}
      </div>
      <div className="editor-head__actions">
        {canDelete && <button type="button" className="editor-link editor-link--danger" disabled={busy} onClick={() => setDeleting(true)}>{t('actions.delete')}</button>}
        {buttons}
        <span className="editor-head__status" role="status">{preparing ? t('actions.preparing') : ''}</span>
      </div>
    </header>

    {navState?.copiedFrom && <p className="editor-banner">{t('notices.copied', { title: navState.copiedFrom })}</p>}
    {notice && <p className="editor-banner editor-banner--ok" role="status">{notice}</p>}
    {unsavedScenario && <p className="editor-banner editor-banner--warn" role="status">{t(mode === 'locked' ? 'notices.lockedUnsaved' : 'notices.endedUnsaved')}</p>}
    {stale && (view && mode === 'locked' && detailsChanged(form, view)
      ? <p className="editor-banner editor-banner--warn" role="status">{t('notices.detailsUnsaved')}</p>
      : !unsavedScenario && <p className="editor-banner editor-banner--ok" role="status">{t('notices.stale')}</p>)}
    {unsaved && <p className="editor-banner editor-banner--warn" role="status">{t(unsaved === 'kept' ? 'notices.materialsUnsaved' : 'notices.unsavedNotKept')}</p>}
    {lostMaterials.some(item => item.told) && <p className="editor-banner editor-banner--warn" role="status">
      {t(mode === 'locked' ? 'notices.lostThenLeave' : 'notices.lostThenPublish', { titles: lostMaterials.map(item => item.title).join(' · ') })}
    </p>}
    {publishFailed && <p className="editor-banner editor-banner--warn" role="status">{t('notices.publishFailed')}</p>}
    {!publishFailed && mode === 'published' && view?.has_unpublished_changes && <p className="editor-banner editor-banner--warn">{t('notices.pending')}</p>}
    {banner}
    {problems.some(p => p.kind !== 'tooLong') && <ErrorSummary />}
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
    {prefilling && <p className="editor-banner" role="status">{t('prefill.loading')}</p>}
    {prefill.status === 'notFound' && <FormError role="alert">{t('prefill.notFound')}</FormError>}
    {prefill.status === 'failed' && <FormError role="alert">
      {errorMessage(t, prefill.error)} <Button variant="outline" onClick={prefill.retry}>{t('prefill.retry')}</Button>
    </FormError>}
    {gone && <FormError role="alert">{t('notices.notFound')} <Link to={coursePath}>{t('actions.toCourse')}</Link></FormError>}

    <div className="editor-columns" ref={columns}>
      <div className="editor-main">
        <section className="editor-card" aria-labelledby="editor-basics">
          <header className="editor-card__head">
            <h2 id="editor-basics">{t('sections.basics')}</h2>
            <button type="button" className="editor-card__toggle" aria-expanded={!closed} onClick={() => setClosed(current => !current)}
              aria-label={closed ? t('sections.expand', { name: t('sections.basics') }) : t('sections.collapse', { name: t('sections.basics') })}>⌄</button>
          </header>
          {!closed && <div className="editor-card__body">
            <div className="editor-window">
              <fieldset className="editor-window__start">
                <legend>{t('fields.start')}</legend>
                {startEditable ? <>
                  <div role="radiogroup" aria-label={t('fields.start')} className="segmented">
                    <button type="button" role="radio" aria-checked={form.start.mode === 'now'} disabled={prefilling} onClick={() => change({ ...form, start: { mode: 'now' } })}>{t('fields.startNow')}</button>
                    <button type="button" role="radio" aria-checked={form.start.mode === 'at'} disabled={prefilling} onClick={() => change({ ...form, start: form.start.mode === 'at' ? form.start : { mode: 'at', date: '', time: '' } })}>{t('fields.startAt')}</button>
                  </div>
                  {form.start.mode === 'at' && <DateTimeField id="start" label={t('fields.start')} value={form.start} invalid={Boolean(fieldError('start'))}
                    describedBy={describedBy(fieldError('start') && 'start-error', !readonlyAll && 'editor-window-hint')}
                    onChange={value => change({ ...form, start: { mode: 'at', ...value } })} />}
                  {fieldError('start') && <FieldError id="start-error">{fieldError('start')}</FieldError>}
                </> : <p className="editor-window__fixed">{view?.starts_at ? t('fields.opened', { time: formatDateTime(view.starts_at, locale, 'weekdayDateTime') }) : '—'}</p>}
              </fieldset>
              <fieldset className="editor-window__end">
                <legend>{t('fields.end')}<RequiredMark /></legend>
                <DateTimeField id="end" label={t('fields.end')} value={form.end} defaultAhead={END_DEFAULT_AHEAD_MINUTES} readOnly={frozen} invalid={Boolean(fieldError('end'))}
                  describedBy={describedBy(fieldError('end') && 'end-error', !readonlyAll && 'editor-window-hint')}
                  min={form.start.mode === 'at' && form.start.date && form.start.time ? form.start : undefined}
                  onChange={value => change({ ...form, end: value })} />
                {fieldError('end') && <FieldError id="end-error">{fieldError('end')}</FieldError>}
              </fieldset>
            </div>
            {!readonlyAll && <FieldHint id="editor-window-hint">{mode === 'locked' ? t('fields.lockedWindowHint') : t('fields.windowHint')}</FieldHint>}
            <EditorField id="title" label={t('fields.title')} required error={fieldError('title')} hint={count(form.title, titleLimit(form.title))} t={t}>
              <input id="title" className={highlight ? 'editor-ai-filled' : undefined} value={form.title} readOnly={frozen}
                aria-invalid={fieldError('title') ? true : undefined} aria-describedby={describedBy(fieldError('title') && 'title-error')} onChange={event => change({ ...form, title: event.target.value })} />
            </EditorField>
            <div className="editor-scenario">
              <EditorField id="scenario" label={t('fields.scenario')} required error={fieldError('scenario')} hint={count(shownScenario, scenarioLimit(shownScenario))} t={t}>
                <textarea id="scenario" className={highlight ? 'editor-scenario__input editor-ai-filled' : 'editor-scenario__input'} rows={4} value={shownScenario} readOnly={frozen || mode === 'locked'}
                  aria-invalid={fieldError('scenario') ? true : undefined} aria-describedby={describedBy(fieldError('scenario') && 'scenario-error')} onChange={event => change({ ...form, scenario: event.target.value })} />
              </EditorField>
              {/* 先試一次（Figma 1721-10955）：用目前兩欄的內容，還沒存也可以；不記試答紀錄 */}
              {mode === 'new' && <TrialButton trial={trial} source={frozen || busy || aiGenerating ? null : trialSource} className="editor-scenario__trial" />}
            </div>
            {mode === 'new' && <TrialError trial={trial} align="start" />}
            {view && <div ref={setTranslationNotice} />}
          </div>}
        </section>
        {materialsFailed
          ? <p className="editor-banner editor-banner--warn">{t('materials:teacher.loadFailed')}</p>
          : <MaterialsCard courseId={course.id} items={materials} onChange={changeMaterials} readOnly={readonlyAll}
            onRemoved={removedMaterial} onRestored={restoredMaterial}
            removed={view?.status === 'ended'} copiedFromEnded={navState?.copiedFromEnded === true && materials.length === 0}
            importing={importing} importFailed={importFailed} lost={lostMaterials.map(item => item.title)}
            loading={materialsLoading} blocked={busy || trial.busy} onWork={trackMaterialWork} />}
        {view && !readonlyAll && <TranslationsCard kind="activities" id={view.id} dirty={dirty} busy={busy}
          changing={changingOriginals} noticeSlot={translationNotice}
          version={`${view.draft_version}:${view.draft.title}:${publishing?.step ?? ''}`} />}
      </div>
      {mode === 'new' && <QuestionSidebar
        courseId={course.id}
        current={form}
        blocked={busy || frozen || recovery.restoreOpen || recovery.checking}
        onApply={applyQuestion}
        onGeneratingChange={setAiGenerating}
        onMaterials={importAiMaterials}
        onMaterialRemoved={removeAiMaterial}
      />}
    </div>

    {recovery.restoreOpen && <Dialog
      title={t('restore.title', { time: recovery.updatedAt ? formatDateTime(Date.parse(recovery.updatedAt) / 1000, locale, 'dateTime') : '' })}
      onClose={() => recovery.dismiss()}
      footer={<>
        <Button variant="quiet" onClick={() => void recovery.discard()}>{t('restore.discard')}</Button>
        <Button variant="primary" data-autofocus onClick={() => recovery.restore()}>{t('restore.restore')}</Button>
      </>}
    ><p className="dialog__text">{t('restore.body')}</p></Dialog>}
    {deleting && view && <DeleteActivityDialog
      title={titleOf(view)}
      original={view.translated_title ? view.draft.title : null}
      activityId={view.id}
      onCancel={() => setDeleting(false)}
      onDeleted={() => { void recovery.clear(); navigate(coursePath) }}
    />}
  </main></BeforeTrialProvider>
}

type Translate = (key: string, options?: Record<string, unknown>) => string

function EditorField({ id, label, required, hint, error, children, t }: { id: string; label: string; required?: boolean; hint?: string; error?: string | null; children: ReactNode; t: Translate }) {
  return <Field id={id} label={label} required={required} requiredText={t('fields.required')} invalid={Boolean(error)}>
    {children}
    {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    {hint && <FieldHint id={`${id}-hint`}>{hint}</FieldHint>}
  </Field>
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActivityForm } from './editorState'
import { type ActivityDraftSnapshot, type DraftMaterials, clearActivityDraft, loadActivityDraft, purgeExpiredActivityDrafts, saveActivityDraft } from './draftStorage'

type Options = {
  key: string | null
  form: ActivityForm
  /** Put a kept form back, and 給學生看的資料 when the snapshot has them. */
  setForm(form: ActivityForm, materials?: DraftMaterials): void
  dirty: boolean
  /** 給學生看的資料 on the page: a change to them is kept like a change to the form … */
  materials?: unknown
  /** … as this says when writing; undefined when the teacher has not touched them. */
  keptMaterials?(): DraftMaterials | undefined
  /** What the page loaded; a snapshot equal to it is cleared without asking. */
  baseline?: ActivityForm
  /** The form was just filled from a question in the URL: it wins over what this device kept, so nothing is offered. */
  skipOffer?: boolean
  /** Back from 先試一次, or just created with something left to save: what this device kept is this
   * page's own form, so it is put back without asking. */
  adopt?: boolean
}

const comparable = (form: ActivityForm): string => JSON.stringify(form)

const DEBOUNCE_MS = 300

/** Nothing of the list to put back: the snapshot is only there to remember which files are gone, or
 * which the teacher took out before saving (0 in added: one taken off the activity itself, a change). */
const onlyNotes = ({ materials }: ActivityDraftSnapshot): boolean =>
  Boolean(materials) && !materials!.items.length && Object.values(materials!.added).every(at => at !== 0)

/**
 * Keeps an unfinished form on this device: saves 300ms after the last change, flushes when the
 * page hides, unloads or the editor unmounts, and on load offers what it found without overwriting the server copy.
 */
export function useActivityDraftRecovery({ key, form, setForm, dirty, materials, keptMaterials, baseline, skipOffer = false, adopt = false }: Options) {
  const [found, setFound] = useState<ActivityDraftSnapshot | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  // 哪個 key 已經讀完本機暫存（讀完之前不能從題庫帶入，免得帶入的內容又被當成沒寫完的內容問一次）
  const [checkedKey, setCheckedKey] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef({ key, form, dirty, choosing: false })
  const compareWith = useRef<string | null>(null)
  compareWith.current = baseline ? comparable(baseline) : null
  const skip = useRef(skipOffer)
  skip.current = skipOffer
  const adopting = useRef(adopt)
  adopting.current = adopt
  const apply = useRef(setForm)
  apply.current = setForm
  const kept = useRef(keptMaterials)
  kept.current = keptMaterials
  // 新增的活動建立之後，這一頁的暫存就改記在那個活動底下
  const moved = useRef<string | null>(null)
  latest.current = { key: moved.current ?? key, form, dirty, choosing: found !== null }

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }

  const flush = useCallback(async () => {
    const pending = timer.current !== null
    cancel()
    const { key: k, form: f, dirty: d, choosing } = latest.current
    if (!pending || !k || !d || choosing) return
    const at = new Date().toISOString()
    if (await saveActivityDraft(k, f, at, kept.current?.())) setSavedAt(at)
  }, [])

  // 載入時看看有沒有上次沒寫完的內容
  useEffect(() => {
    setFound(null)
    if (!key) return
    // 只看打開這一刻：回來之後頁面會把 navigation state 拿掉，之後重新整理照平常的規則
    const adoptNow = adopting.current
    // 從試答回來時，暫存的就是這一頁剛才的表單，比網址帶的題目優先（網址的題目讀失敗留在網址上、回來才讀到時）
    if (skip.current && !adoptNow) { setCheckedKey(key); return }
    let live = true
    void purgeExpiredActivityDrafts(new Date()).then(() => loadActivityDraft(key)).then(async snapshot => {
      if (!live) return
      const same = snapshot !== null && compareWith.current !== null && comparable(snapshot.form) === compareWith.current
      if (snapshot && (adoptNow || (same && onlyNotes(snapshot)))) {
        apply.current(snapshot.form, snapshot.materials)
        setCheckedKey(key)
        return
      }
      // 和剛載入的內容一樣：沒什麼好恢復的，靜靜清掉
      if (same && !snapshot.materials) {
        await clearActivityDraft(key)
        if (live) setCheckedKey(key)
        return
      }
      setFound(snapshot)
      setCheckedKey(key)
    })
    return () => { live = false }
  }, [key])

  useEffect(() => {
    if (!key || !dirty || found) return
    cancel()
    timer.current = setTimeout(() => { void flush() }, DEBOUNCE_MS)
  }, [form, materials, key, dirty, found, flush])

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void flush() }
    const onUnload = () => { void flush() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('beforeunload', onUnload)
      // 站內導航（麵包屑、側欄、上一頁）不會觸發上面兩個事件：離開編輯器時把還在等的內容寫掉
      void flush()
    }
  }, [flush])

  return {
    restoreOpen: found !== null,
    /** Still reading what this device kept for this key. */
    checking: key !== null && checkedKey !== key,
    updatedAt: found?.updatedAt ?? null,
    savedAt,
    restore() {
      if (!found) return
      setForm(found.form, found.materials)
      setFound(null)
    },
    /** Close the question but keep the snapshot; it is offered again next time. */
    dismiss() {
      setFound(null)
    },
    async discard() {
      setFound(null)
      if (key) await clearActivityDraft(key)
    },
    /** After the server has the content (save, publish, delete). */
    async clear() {
      cancel()
      setSavedAt(null)
      const { key: k } = latest.current
      if (k) await clearActivityDraft(k)
    },
    /** 新增活動 was just created: what is here is kept for that activity from now on, and nothing
     * is left for the next 新增活動. Written first, so closing the page in between loses nothing.
     * False when it could not be kept there: the old copy then stays (calling again tries again). */
    async moveTo(target: string): Promise<boolean> {
      cancel()
      const { key: old, form: f } = latest.current
      moved.current = target
      latest.current.key = target
      if (!await saveActivityDraft(target, f, new Date().toISOString(), kept.current?.())) {
        if (old !== target) moved.current = null
        latest.current.key = old
        return false
      }
      if (old && old !== target) await clearActivityDraft(old)
      return true
    },
    flush,
    /** Write the form now, pending or not (before leaving for 先試一次; resolves once it is stored). */
    async saveNow() {
      cancel()
      const { key: k, form: f, dirty: d, choosing } = latest.current
      if (!k || !d || choosing) return
      const at = new Date().toISOString()
      if (await saveActivityDraft(k, f, at, kept.current?.())) setSavedAt(at)
    },
  }
}

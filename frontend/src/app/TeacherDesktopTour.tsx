import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../features/auth/AuthContext'
import { useIsPhone } from '../shared/useIsPhone'
import './teacher-desktop-tour.css'

const PREFIX = 'socrates.teacher-desktop-tour'
const TEXT = [
  '歡迎使用蘇格拉底教室！接下來將為你導覽網站內容',
  '先試試建立新的課程',
  '',
  '你建立的課程會出現在這裡，進入剛剛建立的課程看看',
  '這裡可以為課程建立專屬的題目，查看學生的答題進度，或為課程做更詳細的設定',
  '進入個人題庫',
  '這裡可以建立題目，方便重複加入不同課程',
  '進入題庫商店',
  '這裡可以看到其他老師分享的題目，將喜歡的題目加到自己的題庫中',
  '進入AI連線設定',
  '這裡可以檢視目前用來和學生討論的AI模型，也可以換成自己偏好的模型',
  '點進通知中心',
  '這裡可以看到所有通知，教師只會看到全站公告，學生會看到你建立新活動，或是他們的訪客帳號即將到期',
  '這裡可以進行個人設定和更改語言',
  '現在可以自由使用本網站了！',
] as const
const TARGETS = [
  'teacher-create', 'teacher-create', 'teacher-course-card', 'teacher-course-main',
  'teacher-bank-nav', 'teacher-bank-main', 'teacher-store-nav', 'teacher-store-main',
  'teacher-settings-nav', 'teacher-ai-settings-main', 'notifications-nav', 'notification-list', 'profile-menu',
] as const
const BUTTON_STEPS = new Set([0, 4, 6, 8, 10, 12, 13, 14])

type Box = { top: number; left: number; width: number; height: number }
type BubbleLayout = { top: number; left: number; arrowX: number; arrowSide: 'top' | 'bottom' }
type BubbleStyle = CSSProperties & { '--arrow-left'?: string }

function loadStep(accountId: string): number | null {
  try {
    if (localStorage.getItem(`${PREFIX}.pending:${accountId}`) !== '1') return null
    const value = Number(localStorage.getItem(`${PREFIX}.step:${accountId}`) ?? '0')
    return Number.isInteger(value) && value >= 0 && value < TEXT.length ? value : 0
  } catch { return null }
}

function routeFor(step: number, pathname: string): boolean {
  if (step <= 3) return pathname === '/'
  if (step <= 5) return /^\/teach\/courses\/[^/]+(?:\/(?:students|settings))?$/.test(pathname)
  if (step <= 7) return pathname === '/teach/bank/mine'
  if (step <= 9) return pathname === '/teach/bank/store'
  if (step <= 11) return pathname === '/teach/ai-settings'
  return pathname === '/notifications'
}

function saveStep(accountId: string, step: number) {
  try { localStorage.setItem(`${PREFIX}.step:${accountId}`, String(step)) }
  catch { /* onboarding is a convenience */ }
}

export function TeacherDesktopTour() {
  const { account } = useAuth()
  const phone = useIsPhone()
  const location = useLocation()
  const accountId = account?.id
  const [step, setStep] = useState<number | null>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [bubbleLayout, setBubbleLayout] = useState<BubbleLayout | null>(null)
  const bubbleRef = useRef<HTMLElement>(null)
  const buttonStep = step !== null && BUTTON_STEPS.has(step)
  const targetName = step !== null && step > 0 && step < TEXT.length - 1 ? TARGETS[step - 1] : null
  const selector = useMemo(() => {
    if (step === 2) return location.search.includes('create=1') ? '.teacher-tour-create-drawer' : '[data-tour="teacher-create"]'
    if (step === 3) {
      const routeId = (location.state as { teacherTourCreatedCourseId?: string } | null)?.teacherTourCreatedCourseId
      let savedId: string | null = null
      if (!routeId && accountId) {
        try { savedId = localStorage.getItem(`socrates.teacher-desktop-tour.course:${accountId}`) }
        catch { /* select a course card from the list below if storage is unavailable */ }
      }
      return routeId || savedId ? '[data-tour="teacher-course-card"]' : '.home__cards .course-card'
    }
    return targetName ? `[data-tour="${targetName}"]` : null
  }, [accountId, location.search, location.state, step, targetName])

  useEffect(() => {
    if (!accountId || account?.account_role !== 'teacher' || phone) {
      setStep(null)
      return
    }
    setStep(loadStep(accountId))
  }, [account?.account_role, accountId, location.pathname, phone])

  // Course creation returns to the teacher home with the created course loaded, then the card step begins.
  useEffect(() => {
    let createdId = (location.state as { teacherTourCreatedCourseId?: string } | null)?.teacherTourCreatedCourseId
    if (!createdId && accountId) {
      try { createdId = localStorage.getItem(`socrates.teacher-desktop-tour.course:${accountId}`) ?? undefined }
      catch { /* route state is the primary handoff */ }
    }
    if (step !== 2 || !accountId || location.pathname !== '/' || !createdId) return
    saveStep(accountId, 3)
    setStep(3)
  }, [accountId, location.pathname, location.state, step])

  useEffect(() => {
    if (step === null || !accountId) return
    if (!routeFor(step, location.pathname)) return
    if (!selector) { setBox(null); return }
    let frame = 0
    const update = () => {
      const target = document.querySelector<HTMLElement>(selector)
      if (!target) { setBox(null); return }
      const rect = target.getBoundingClientRect()
      setBox(previous => previous && previous.top === rect.top && previous.left === rect.left && previous.width === rect.width && previous.height === rect.height
        ? previous
        : { top: rect.top, left: rect.left, width: rect.width, height: rect.height })
    }
    update()
    frame = requestAnimationFrame(update)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const observer = new ResizeObserver(update)
    observer.observe(document.body)
    const mutations = new MutationObserver(update)
    mutations.observe(document.body, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [accountId, location.pathname, selector, step])

  useEffect(() => {
    if (!box || step === 0 || step === 14 || !bubbleRef.current) {
      setBubbleLayout(null)
      return
    }
    const rect = bubbleRef.current.getBoundingClientRect()
    const margin = 16
    const gap = 16
    const left = Math.min(window.innerWidth - rect.width - margin, Math.max(margin, box.left + box.width / 2 - rect.width / 2))
    const below = box.top + box.height + gap
    const above = box.top - rect.height - gap
    const arrowSide: BubbleLayout['arrowSide'] = below + rect.height <= window.innerHeight - margin || above < margin ? 'top' : 'bottom'
    const top = arrowSide === 'top'
      ? Math.min(window.innerHeight - rect.height - margin, Math.max(margin, below))
      : Math.max(margin, above)
    const arrowX = Math.max(24, Math.min(rect.width - 24, box.left + box.width / 2 - left))
    setBubbleLayout({ top, left, arrowX, arrowSide })
  }, [box, step])

  useEffect(() => {
    if (step === null || !accountId || buttonStep || !selector || step === 2) return
    const onClick = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element) || !target.closest(selector)) return
      // On the course-list step, only entering a course advances the tour.
      if (step === 3 && !target.closest('a[href^="/teach/courses/"]')) return
      if (step === 3) {
        try { localStorage.removeItem(`socrates.teacher-desktop-tour.course:${accountId}`) } catch { /* onboarding is a convenience */ }
      }
      const next = step + 1
      saveStep(accountId, next)
      setStep(next)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [accountId, buttonStep, selector, step])

  useEffect(() => {
    if (step === null || !BUTTON_STEPS.has(step)) return
    const button = document.querySelector<HTMLButtonElement>('.teacher-tour__footer button')
    button?.focus()
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && document.activeElement === button) event.preventDefault()
    }
    document.addEventListener('keydown', keepFocus)
    return () => document.removeEventListener('keydown', keepFocus)
  }, [step])

  if (step === null || !accountId || !routeFor(step, location.pathname)) return null
  if (selector && !box) return null

  function advance() {
    if (step === null || !accountId) return
    const next = step + 1
    if (next >= TEXT.length) {
      try {
        localStorage.removeItem(`${PREFIX}.pending:${accountId}`)
        localStorage.removeItem(`${PREFIX}.step:${accountId}`)
      } catch { /* onboarding is a convenience */ }
      setStep(null)
      return
    }
    saveStep(accountId, next)
    setStep(next)
  }

  const blockers = box ? [
    { top: 0, left: 0, width: '100vw', height: Math.max(0, box.top), key: 'top' },
    { top: box.top + box.height, left: 0, width: '100vw', height: Math.max(0, window.innerHeight - box.top - box.height), key: 'bottom' },
    { top: box.top, left: 0, width: Math.max(0, box.left), height: box.height, key: 'left' },
    { top: box.top, left: box.left + box.width, width: Math.max(0, window.innerWidth - box.left - box.width), height: box.height, key: 'right' },
  ] : [{ top: 0, left: 0, width: '100vw', height: '100vh', key: 'all' }]
  const showBubble = step !== 2
  const bubbleStyle: BubbleStyle | undefined = bubbleLayout ? {
    top: bubbleLayout.top,
    left: bubbleLayout.left,
    '--arrow-left': `${bubbleLayout.arrowX}px`,
  } : undefined

  return <div className="teacher-tour" aria-live="polite">
    {blockers.map(part => <div key={part.key} className="teacher-tour__shade" style={part} />)}
    {box && buttonStep && <div className="teacher-tour__target-blocker" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />}
    {showBubble && <section ref={bubbleRef} className={'teacher-tour__bubble'
      + (step === 0 || step === 14 ? ' teacher-tour__bubble--center' : '')
      + (bubbleLayout?.arrowSide === 'bottom' ? ' teacher-tour__bubble--arrow-bottom' : '')}
      style={step !== 0 && step !== 14 ? bubbleStyle : undefined}
      role="dialog" aria-modal="true" aria-label={`新手教學 ${step === 2 ? '' : step < 2 ? step + 1 : step}/14`}>
      <p className="teacher-tour__text">{TEXT[step]}</p>
      <footer className="teacher-tour__footer">
        {step !== 2 && <span>{step < 2 ? step + 1 : step}/14</span>}
        {buttonStep && <button type="button" onClick={advance}>{step === 0 ? '開始' : step === 14 ? '完成' : '知道了'}</button>}
      </footer>
    </section>}
  </div>
}

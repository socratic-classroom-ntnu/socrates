import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../features/auth/AuthContext'
import { useIsPhone } from '../shared/useIsPhone'
import './student-desktop-tour.css'

const PREFIX = 'socrates.student-desktop-tour'
const TEXT = [
  '歡迎使用蘇格拉底教室！接下來將為你導覽網站內容',
  '這裡可以輸入課程代碼，加入課程',
  '這裡可以看到加入的課程，點進去可以看到老師已建立的討論題目',
  '進入我的練習，可以看到預設好的練習題',
  '點進題目可以開始討論',
  '這裡可以和蘇格拉底機器人進行討論，現在先回到題庫',
  '進入通知中心',
  '這裡可以看到所有通知，全站公告、課程公告、訪客帳號到期通知都在這裡',
  '這裡可以進行個人設定和更改語言',
  '現在可以和蘇格拉底展開一場精采的討論了！',
] as const
const TARGETS = ['join-course', 'home-courses', 'practice-nav', 'trolley-topic', 'dialogue-back', 'notifications-nav', 'notification-list', 'profile-menu'] as const
const BUTTON_STEPS = new Set([0, 1, 2, 7, 8, 9])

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

function routeFor(step: number, path: string): boolean {
  if (step <= 3) return path === '/'
  if (step === 4 || step === 6) return path === '/my-dialogues'
  if (step === 5) return path.includes('/dialogue')
  if (step >= 7) return path === '/notifications'
  return false
}

export function StudentDesktopTour() {
  const { account } = useAuth()
  const phone = useIsPhone()
  const location = useLocation()
  const accountId = account?.id
  const [step, setStep] = useState<number | null>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [bubbleLayout, setBubbleLayout] = useState<BubbleLayout | null>(null)
  const bubbleRef = useRef<HTMLElement>(null)
  const buttonStep = step !== null && BUTTON_STEPS.has(step)
  const targetName = step !== null && step > 0 && step < 9 ? TARGETS[step - 1] : null

  useEffect(() => {
    if (step === null || !BUTTON_STEPS.has(step)) return
    const button = document.querySelector<HTMLButtonElement>('.student-tour__footer button')
    button?.focus()
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && document.activeElement === button) event.preventDefault()
    }
    document.addEventListener('keydown', keepFocus)
    return () => document.removeEventListener('keydown', keepFocus)
  }, [step])

  useEffect(() => {
    if (!accountId || account.account_role !== 'student' || phone) {
      setStep(null)
      return
    }
    setStep(loadStep(accountId))
  }, [account?.account_role, accountId, location.pathname, phone])

  const selector = useMemo(() => targetName ? `[data-tour="${targetName}"]` : null, [targetName])
  useEffect(() => {
    if (step === null || !accountId) return
    if (step === 0 && location.pathname !== '/') return
    if (step > 0 && !routeFor(step, location.pathname)) return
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
    if (!box || step === 0 || step === 9 || !bubbleRef.current) {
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
    if (step === null || !accountId || buttonStep || !selector) return
    const onClick = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element) || !target.closest(selector)) return
      setStep(current => {
        if (current === null) return current
        const next = current + 1
        try { localStorage.setItem(`${PREFIX}.step:${accountId}`, String(next)) } catch { /* onboarding is a convenience */ }
        return next
      })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [accountId, buttonStep, selector, step])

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
    try { localStorage.setItem(`${PREFIX}.step:${accountId}`, String(next)) } catch { /* onboarding is a convenience */ }
    setStep(next)
  }

  const bubbleStyle: BubbleStyle | undefined = bubbleLayout ? {
    top: bubbleLayout.top,
    left: bubbleLayout.left,
    '--arrow-left': `${bubbleLayout.arrowX}px`,
  } : undefined
  const blockers = step === 5 ? [] : box ? [
    { top: 0, left: 0, width: '100vw', height: Math.max(0, box.top), key: 'top' },
    { top: box.top + box.height, left: 0, width: '100vw', height: Math.max(0, window.innerHeight - box.top - box.height), key: 'bottom' },
    { top: box.top, left: 0, width: Math.max(0, box.left), height: box.height, key: 'left' },
    { top: box.top, left: box.left + box.width, width: Math.max(0, window.innerWidth - box.left - box.width), height: box.height, key: 'right' },
  ] : [{ top: 0, left: 0, width: '100vw', height: '100vh', key: 'all' }]

  return <div className="student-tour" aria-live="polite">
    {blockers.map(part => <div key={part.key} className="student-tour__shade" style={part} />)}
    {box && buttonStep && <div className="student-tour__target-blocker" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />}
    <section ref={bubbleRef} className={'student-tour__bubble'
      + (step === 0 || step === 9 ? ' student-tour__bubble--center' : '')
      + (bubbleLayout?.arrowSide === 'bottom' ? ' student-tour__bubble--arrow-bottom' : '')}
      style={step !== 0 && step !== 9 ? bubbleStyle : undefined}
      role="dialog" aria-modal="true" aria-label={`新手教學 ${step + 1}/10`}>
      <p className="student-tour__text">{TEXT[step]}</p>
      <footer className="student-tour__footer">
        <span>{step + 1}/10</span>
        {buttonStep && <button type="button" onClick={advance}>{step === 0 ? '開始' : step === 9 ? '完成' : '知道了'}</button>}
      </footer>
    </section>
  </div>
}

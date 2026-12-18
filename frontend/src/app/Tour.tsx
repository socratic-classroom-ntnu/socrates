import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../contract/classroomClient'
import { useAuth } from '../features/auth/AuthContext'
import { useT } from '../i18n/useT'
import { useIsPhone } from '../shared/useIsPhone'
import { Button } from '../ui'
import styles from './Tour.module.css'

export type TourStep = {
  key: string
  selector?: string
  path: RegExp
  nextPath?: string
  nextTargetSelector?: string
  fallbackIndex?: number
}
type Props = { audience: 'student' | 'teacher'; variant: 'desktop' | 'phone'; steps: TourStep[] }
type Rect = { top: number; left: number; width: number; height: number }
type Position = CSSProperties & { '--arrow-left'?: string }

export function Tour({ audience, variant, steps }: Props) {
  const { account, replaceAccount } = useAuth()
  const { t } = useT('tour')
  const phone = useIsPhone()
  const location = useLocation()
  const navigate = useNavigate()
  const seen = audience === 'teacher' ? account?.teacher_tour_completed : account?.student_tour_completed
  const [index, setIndex] = useState<number | null>(null)
  const [targetRect, setTargetRect] = useState<Rect | null>(null)
  const [position, setPosition] = useState<Position>()
  const [arrowBottom, setArrowBottom] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const step = index === null ? null : steps[index]
  const selector = step?.selector

  useEffect(() => {
    if (!account || account.account_role !== audience || seen || variant !== (phone ? 'phone' : 'desktop')) { setIndex(null); return }
    setIndex(current => current ?? 0)
  }, [account, audience, phone, seen, variant])

  useEffect(() => {
    if (!step || !step.path.test(location.pathname) || !selector) { setTargetRect(null); return }
    let frame = 0
    const update = () => {
      const el = selector.split(',').map(value => document.querySelector<HTMLElement>(value.trim())).find(Boolean)
      if (!el) { setTargetRect(null); return }
      const r = el.getBoundingClientRect()
      const left = Math.max(0, r.left)
      const top = Math.max(0, r.top)
      const right = Math.min(innerWidth, r.right)
      const bottom = Math.min(innerHeight, r.bottom)
      setTargetRect(right > left && bottom > top ? { top, left, width: right - left, height: bottom - top } : null)
    }
    update()
    frame = requestAnimationFrame(update)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(document.body)
    const mutations = new MutationObserver(update)
    mutations.observe(document.body, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      observer?.disconnect()
      mutations.disconnect()
    }
  }, [location.pathname, selector, step])

  useEffect(() => {
    if (!step || !targetRect || !dialog.current) { setPosition(undefined); return }
    const r = dialog.current.getBoundingClientRect()
    const margin = 16
    const left = Math.max(margin, Math.min(innerWidth - r.width - margin, targetRect.left + targetRect.width / 2 - r.width / 2))
    const below = targetRect.top + targetRect.height + 16
    const putBelow = below + r.height < innerHeight - margin
    const top = putBelow ? below : Math.max(margin, targetRect.top - r.height - 16)
    setArrowBottom(!putBelow)
    setPosition({ top, left, '--arrow-left': `${Math.max(24, Math.min(r.width - 24, targetRect.left + targetRect.width / 2 - left))}px` })
  }, [step, targetRect])

  useEffect(() => {
    if (index === null) return
    dialog.current?.querySelector<HTMLElement>('button')?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); void finish() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index])

  const blockers = useMemo(() => targetRect ? [
    { top: 0, left: 0, width: '100vw', height: Math.max(0, targetRect.top), key: 'top' },
    { top: targetRect.top + targetRect.height, left: 0, width: '100vw', height: Math.max(0, innerHeight - targetRect.top - targetRect.height), key: 'bottom' },
    { top: targetRect.top, left: 0, width: Math.max(0, targetRect.left), height: targetRect.height, key: 'left' },
    { top: targetRect.top, left: targetRect.left + targetRect.width, width: Math.max(0, innerWidth - targetRect.left - targetRect.width), height: targetRect.height, key: 'right' },
  ] : [{ top: 0, left: 0, width: '100vw', height: '100vh', key: 'all' }], [targetRect])

  async function finish() {
    if (!account) return
    try {
      const saved = await api('/account/onboarding', 'PATCH', { audience })
      replaceAccount(saved)
      setIndex(null)
    } catch { /* Keep the tour open until the server has recorded the choice. */ }
  }

  function advance() {
    if (index === null) return
    if (index + 1 >= steps.length) { void finish(); return }
    const current = steps[index]
    if (current.nextTargetSelector) {
      const target = document.querySelector<HTMLAnchorElement>(current.nextTargetSelector)
      const href = target?.getAttribute('href')
      if (href) {
        setIndex(index + 1)
        setTargetRect(null)
        navigate(href)
        return
      }
      setIndex(current.fallbackIndex ?? index + 2)
      setTargetRect(null)
      return
    }
    setIndex(index + 1)
    setTargetRect(null)
    if (current.nextPath) navigate(current.nextPath)
  }

  if (!step || !account || variant !== (phone ? 'phone' : 'desktop')) return null
  if (!step.path.test(location.pathname) || (selector && !targetRect)) return null
  const stepText = t(step.key)
  const stepNumber = index! + 1
  return createPortal(<div className={styles.layer} aria-live="polite">
    {blockers.map(part => <div key={part.key} className={styles.shade} style={part} />)}
    {targetRect && <div className={styles.targetBlocker} style={targetRect} />}
    <section ref={dialog} className={`${styles.dialog} ${index === 0 || index === steps.length - 1 ? styles.center : ''} ${arrowBottom ? styles.arrowBottom : ''}`}
      style={index === 0 || index === steps.length - 1 ? undefined : position}
      role="dialog" aria-modal="true" aria-label={t('ariaLabel', { current: stepNumber, total: steps.length })}>
      <p className={styles.text}>{stepText}</p>
        <footer className={styles.footer}>
        <span>{stepNumber}/{steps.length}</span>
        <div className={styles.actions}>
          <Button className={styles.skipButton} onClick={() => void finish()}>{t('skip')}</Button>
          <Button variant="outline" onClick={advance}>{index === 0 ? t('start') : index === steps.length - 1 ? t('finish') : t('next')}</Button>
        </div>
      </footer>
    </section>
  </div>, document.body)
}

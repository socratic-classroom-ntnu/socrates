import { type KeyboardEvent, type MouseEvent as ReactMouseEvent, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import { BookIcon, ChevronDownIcon } from './icons'
import { PickQuestionDialog } from './PickQuestionDialog'
import styles from './NewActivityMenu.module.css'

/**
 * 課程頁的「＋新增活動 ▾」（題庫 2/3〈課程頁「＋新增活動 ▾」〉；Figma 1718-910）：
 * 「空白活動」到新增活動頁，「從題庫挑選」在課程頁上打開挑選視窗，選好帶 ?topic=／?bankItem= 過去。
 * 不用 components/Menu：它的選項沒有第二行說明、按鈕拿不到主要按鈕的樣式，而且會用 aria-label 蓋掉按鈕上的字。
 */
export function NewActivityMenu({ courseId, align = 'end' }: { courseId: string; align?: 'end' | 'center' }) {
  const { t } = useT('teacherBank')
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const items = useRef<(HTMLElement | null)[]>([])
  const focusFirst = useRef(false)
  const id = useId()
  const newPath = `/teach/courses/${encodeURIComponent(courseId)}/activities/new`

  useEffect(() => {
    if (!open) return
    if (focusFirst.current) items.current[0]?.focus()
    focusFirst.current = false
    const onDown = (event: MouseEvent | TouchEvent) => {
      if (event.target instanceof Node && wrapper.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
    }
  }, [open])

  function close(returnFocus = true) {
    setOpen(false)
    // ui 的 Button 沒有轉發 ref，從外層找回觸發按鈕
    if (returnFocus) wrapper.current?.querySelector<HTMLButtonElement>(':scope > button')?.focus()
  }

  function show() {
    focusFirst.current = true
    setOpen(true)
  }

  // 滑鼠移到哪個選項焦點就跟到哪個，選單裡同時只會亮一個（點開時焦點在第一個）
  function focusOnHover(event: ReactMouseEvent<HTMLElement>) {
    event.currentTarget.focus()
  }

  function onButtonKeyDown(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    show()
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    const list = items.current.filter((node): node is HTMLElement => node !== null)
    const current = list.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      list[(current + step + list.length) % list.length]?.focus()
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      list[event.key === 'Home' ? 0 : list.length - 1]?.focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (event.key === 'Tab') {
      close(false)
    }
  }

  return <div ref={wrapper} className={`${styles.wrap} ${align === 'center' ? styles.center : styles.end}`}>
    <Button
      variant="primary"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      onClick={() => (open ? close() : show())}
      onKeyDown={onButtonKeyDown}
    >
      <span><span aria-hidden="true">+ </span>{t('teach:empty.newActivity')}</span>
      <ChevronDownIcon />
    </Button>
    {open && <div id={id} role="menu" aria-label={t('teach:empty.newActivity')} className={styles.menu} onKeyDown={onMenuKeyDown}>
      <Link ref={node => { items.current[0] = node }} role="menuitem" tabIndex={-1} className={styles.item} to={newPath} onMouseEnter={focusOnHover}>
        <span className={styles.itemTitle}>{t('newMenu.blank')}</span>
        <span className={styles.itemHint}>{t('newMenu.blankHint')}</span>
      </Link>
      <button ref={node => { items.current[1] = node }} type="button" role="menuitem" tabIndex={-1} className={styles.item}
        onMouseEnter={focusOnHover} onClick={() => { close(); setPicking(true) }}>
        <span className={styles.itemTitle}><BookIcon />{t('newMenu.fromBank')}</span>
        <span className={styles.itemHint}>{t('newMenu.fromBankHint')}</span>
      </button>
    </div>}
    {/* 畫到 body：空白狀態的 .teach-empty 會把 h2、p 和置中對齊套到裡面的東西 */}
    {picking && createPortal(<PickQuestionDialog
      onClose={() => setPicking(false)}
      onUse={question => navigate(`${newPath}?${question.kind}=${encodeURIComponent(question.id)}`)}
    />, document.body)}
  </div>
}

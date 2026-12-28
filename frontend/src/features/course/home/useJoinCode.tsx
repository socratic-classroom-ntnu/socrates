import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useAccountLocale } from '../../../shared/useLocalizedResource'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'

type Preview = components['schemas']['JoinPreview']

/**
 * 課程代碼的整理方式：全形轉半形（NFKC）、去掉所有空白、轉大寫。首頁代碼欄、掃描頁的輸入與掃到的 QR 都用這一個。
 * 中文輸入法很容易打出 `ＡＢＣＤ２３４５`，不先轉半形就會被當成格式錯誤，學生明明打了 8 碼卻被說不是 8 碼。
 */
export function normalizeCode(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toUpperCase()
}

/** 後端的課程代碼一律是 8 碼英文或數字；不符合的不必送去查，在畫面上直接說明。 */
const CODE_PATTERN = /^[A-Z0-9]{8}$/

/** 在前端就擋下的代碼：沒填（`empty`），或整理後不是 8 碼英文或數字（`format`）。和後端的錯誤一樣放進 `failure` 顯示。 */
export class CodeInputProblem {
  constructor(readonly kind: 'empty' | 'format') {}
}

/**
 * 用課程代碼查課程：查得到就去 J1（帶著預覽，J1 不用再查一次），已加入的直接進課程頁；查不到就把錯誤留給畫面顯示。
 * 沒填或格式不對的代碼不送出，同樣把說明留給畫面顯示：按了加入卻什麼都沒發生，學生會以為按鈕壞了。
 * 首頁代碼欄與掃描頁的「改用輸入代碼」共用；掃描頁離開時要 `replace`，上一頁才不會回到掃描頁。
 * 查詢還沒回來就離開了（例如在掃描頁按關閉），回來的結果就丟掉：navigate 在卸載後照樣會換頁，學生會被拉回加入頁。
 */
export function useJoinCode({ replace = false }: { replace?: boolean } = {}) {
  const navigate = useNavigate()
  const locale = useAccountLocale()
  const [failure, setFailure] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function lookUp(value: string) {
    if (busy) return
    const code = normalizeCode(value)
    if (!CODE_PATTERN.test(code)) {
      // 先清掉再設定，讓 role="alert" 重新掛載：同一個錯連按兩次，報讀器才會再念一次。
      // 同一個事件裡連續 set 會被合併，所以等一個微任務，讓清掉的那次先畫上去。
      setFailure(null)
      await Promise.resolve()
      if (mounted.current) setFailure(new CodeInputProblem(code ? 'format' : 'empty'))
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const preview: Preview = await api('/course-join/preview?code=' + encodeURIComponent(code))
      if (!mounted.current) return
      if (preview.already_enrolled) navigate(`/learn/courses/${preview.course_id}`, { replace })
      else navigate('/join?code=' + encodeURIComponent(code), { replace, state: { preview: { ...preview, code, locale } } })
    } catch (error) {
      if (mounted.current) setFailure(error)
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return {
    lookUp,
    busy,
    failure,
    /** 輸入欄要標成錯誤：代碼查不到，或在前端就被擋下。其他錯誤（例如太頻繁）不是代碼本身的問題。 */
    invalid: failure instanceof CodeInputProblem || errorCode(failure) === 'ENROLL_CODE_NOT_FOUND',
    clearFailure: () => setFailure(null),
  }
}

/** 查詢失敗的說明（X3m）：前端擋下的代碼說明怎麼填，找不到代碼有專用的標題與說明，其他錯誤用共用的錯誤文字。 */
export function JoinCodeErrorText({ failure }: { failure: unknown }) {
  const { t } = useT('home')
  if (failure instanceof CodeInputProblem) return <span>{t(failure.kind === 'empty' ? 'join.empty' : 'join.format')}</span>
  return errorCode(failure) === 'ENROLL_CODE_NOT_FOUND'
    ? <><strong>{t('join.notFoundTitle')}</strong><span>{t('join.notFoundBody')}</span></>
    : <span>{errorMessage(t, failure)}</span>
}

import { forwardRef, type InputHTMLAttributes, useState } from 'react'
import { useT } from '../../i18n/useT'
import { classNames } from '../classNames'
import { IconButton } from '../IconButton/IconButton'
import { canMaskText } from './apiKeyField'
import styles from './PasswordInput.module.css'

// 線條圖示 18px、線寬 1.5（跟 Figma「提示訊息」的圖示同一套）
const EYE = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
</svg>
const EYE_OFF = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.7 3.6" /><path d="M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
  <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="m3 3 18 18" />
</svg>

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  /** apiKey：不是登入密碼。瀏覽器能遮罩文字時改用遮罩的文字欄，免得被當成密碼欄（見 apiKeyField.ts）。 */
  kind?: 'password' | 'apiKey'
}

/**
 * 密碼欄＋右側的眼睛按鈕。預設遮住，按眼睛切換明碼；其餘 props 與 ref 都給 <input>。
 * 欄位是空的就沒有東西可以顯示，眼睛停用（提示文字可能是已存金鑰的末四碼，別讓人以為按了看得到；Fizzy 12/06）。
 * 外框、標題、說明、錯誤照舊由呼叫端放（Field 或頁面自己的 label）。
 */
export const PasswordInput = forwardRef<HTMLInputElement, Props>(function PasswordInput({ kind = 'password', className, disabled, onChange, ...rest }, ref) {
  const { t } = useT('common')
  const [shown, setShown] = useState(false)
  // 不受控的欄位自己記有沒有字；受控的看 value。
  const [typed, setTyped] = useState(String(rest.defaultValue ?? ''))
  const empty = (rest.value !== undefined ? String(rest.value) : typed) === ''
  const visible = shown && !empty
  const maskText = kind === 'apiKey' && canMaskText()
  const keyProps = kind === 'apiKey' ? { autoComplete: maskText ? 'off' : 'new-password', 'data-masked': maskText && !visible ? 'true' : undefined } : {}
  return <span className={styles.wrapper}>
    <input
      ref={ref}
      {...rest}
      {...keyProps}
      type={visible || maskText ? 'text' : 'password'}
      disabled={disabled}
      className={classNames(styles.input, className)}
      onChange={event => { setTyped(event.target.value); if (event.target.value === '') setShown(false); onChange?.(event) }}
    />
    <IconButton
      tone="quiet"
      className={styles.toggle}
      label={t(visible ? 'password.hide' : 'password.show')}
      aria-pressed={visible}
      disabled={disabled || empty}
      onClick={() => setShown(value => !value)}
    >
      {visible ? EYE_OFF : EYE}
    </IconButton>
  </span>
})

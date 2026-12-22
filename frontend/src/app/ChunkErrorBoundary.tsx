import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useT } from '../i18n/useT'
import { Button } from '../ui'
import '../styles/placeholder-page.css'
import { fullPage, isChunkLoadError } from './chunkLoad'

type Props = {
  children: ReactNode
  /** 換頁時（通常是 pathname）清掉錯誤，側欄點別頁就能離開提示。 */
  resetKey: string
}

type State = { error: unknown; resetKey: string }

/**
 * 按需載入的頁面下載失敗時，換成「頁面已更新，請重新整理」，不讓 React 卸掉整棵樹變成空白頁。
 * 其他錯誤照舊往上丟，行為跟沒有這層一樣。
 */
export class ChunkErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.resetKey) return null
    return { resetKey: props.resetKey, error: null }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (isChunkLoadError(error)) console.warn('Page code failed to load', error, info.componentStack)
  }

  render(): ReactNode {
    const { error } = this.state
    if (error === null) return this.props.children
    if (!isChunkLoadError(error)) throw error
    return <ChunkErrorNotice />
  }
}

function ChunkErrorNotice() {
  const { t } = useT('common')
  return <main className="placeholder-page" role="alert">
    <h1>{t('pageUpdated.title')}</h1>
    <p>{t('pageUpdated.body')}</p>
    <Button variant="primary" onClick={() => fullPage.reload()}>{t('pageUpdated.reload')}</Button>
  </main>
}

import { Component, lazy, type ErrorInfo, type ReactNode, Suspense } from 'react'
import { usePetEnabled, usePetSupported } from './petPreference'

// 桌寵（含三款小遊戲、舞台影片）是按需載入的獨立 chunk
const DesktopPet = lazy(() => import('./DesktopPet').then(module => ({ default: module.DesktopPet })))

/** 桌寵只是裝飾：載入或執行出錯就當作沒有桌寵，絕不能把整個頁面（側欄、內容）一起換成錯誤畫面。 */
class PetErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.warn('Desktop pet failed; hiding it', error, info.componentStack)
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

/**
 * 後台開著桌寵時掛在 AppShell：這個人自己也打開、而且是電腦版，才去下載桌寵的程式碼；
 * 沒打開的人（包括手機）一個位元組都不用下載，下載失敗也只是不顯示桌寵。
 */
export function PetLayer({ accountId }: { accountId: string }) {
  const enabled = usePetEnabled(accountId)
  const supported = usePetSupported()
  if (!enabled || !supported) return null
  return (
    <PetErrorBoundary>
      <Suspense fallback={null}>
        <DesktopPet accountId={accountId} />
      </Suspense>
    </PetErrorBoundary>
  )
}

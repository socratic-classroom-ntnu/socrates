import { lazy, useState, type ComponentType } from 'react'

/**
 * React.lazy，但可以事先 import：preload() 完成後掛上的頁面直接畫出來，不經過 Suspense
 *（React 會讓載入中的畫面至少停一下，即使檔案早就在快取裡）。
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null
  const fetchPage = () => load().then(page => {
    ready = page
    return { default: page }
  })
  const Lazy = lazy(fetchPage) as unknown as ComponentType<P>
  function Page(props: P) {
    // 掛上時決定用哪一個，之後不換：換元件型別會讓整頁重新掛載
    const [Component] = useState(() => ready ?? Lazy)
    return <Component {...props} />
  }
  // 失敗就算了，真的要畫的時候 React.lazy 會再 import 一次
  Page.preload = (): Promise<void> => fetchPage().then(() => undefined, () => undefined)
  return Page
}

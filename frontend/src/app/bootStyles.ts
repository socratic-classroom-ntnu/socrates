// build 把主樣式表放到 <body> 尾端，靜態外框才能在它下載完之前先畫出來（vite.config.js 的 bootShell）。
// 按需載入頁面的 CSS 會加在 <head>，主樣式表得排在它們前面，疊的順序才不變：畫第一個畫面前搬回 <head>。
export function orderStylesheets(): Promise<void> {
  const late = [...document.querySelectorAll<HTMLLinkElement>('body link[rel="stylesheet"]')]
  return Promise.all(late.map(link => new Promise<void>(resolve => {
    const copy = link.cloneNode() as HTMLLinkElement
    copy.onload = () => { link.remove(); resolve() }
    // 載不到就留著原本的，照常畫畫面
    copy.onerror = () => { copy.remove(); resolve() }
    document.head.append(copy)
  }))).then(() => undefined)
}

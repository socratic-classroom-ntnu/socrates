import { useEffect, useRef } from 'react'

// A step back that is still on its way (it is not immediate): the next page waits for it, so that
// its own entry is not the one taken away.
let leaving: Promise<void> = Promise.resolve()
let opened = 0

type Entry = { key: string }
type Navigation = { currentEntry: Entry | null; traverseTo(key: string): { finished: Promise<unknown> } }

const navigationOf = () => (window as unknown as { navigation?: Navigation }).navigation

function marked(id: string): boolean {
  return (history.state as { foundPage?: string } | null)?.foundPage === id
}

/** Back to the entry under ours. Links followed inside the frame add entries of their own on top;
 * where the browser can go to an entry by its key they are skipped too, elsewhere it is one step. */
function stepBack(under: string | undefined): Promise<void> {
  const navigation = navigationOf()
  if (navigation && under) return navigation.traverseTo(under).finished.then(() => undefined, () => undefined)
  return new Promise(resolve => {
    const done = () => {
      window.removeEventListener('popstate', done)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, 300)
    window.addEventListener('popstate', done)
    history.back()
  })
}

/** While this is shown, the browser's (or the phone's) back closes it instead of leaving the page
 * under it. Same address and same router state, so nothing else on the page notices the entry; it
 * is taken away again when this is closed any other way. */
export function useBackCloses(onBack: () => void): void {
  const close = useRef(onBack)
  close.current = onBack
  useEffect(() => {
    const id = `${Date.now()} ${++opened}`
    let shown = true
    let under: string | undefined
    let own: string | undefined
    // By its key where the browser gives one: the router may replace the entry's state meanwhile.
    const onOwnEntry = () => own ? navigationOf()?.currentEntry?.key === own : marked(id)
    const onPop = () => {
      if (onOwnEntry()) return
      window.removeEventListener('popstate', onPop)
      close.current()
    }
    void leaving.then(() => {
      if (!shown) return
      under = navigationOf()?.currentEntry?.key
      history.pushState({ ...(history.state as object | null), foundPage: id }, '')
      own = navigationOf()?.currentEntry?.key
      window.addEventListener('popstate', onPop)
    })
    return () => {
      shown = false
      window.removeEventListener('popstate', onPop)
      // Not ours any more when 上一頁 closed it, or when the student went on to another page.
      if (onOwnEntry()) leaving = stepBack(under)
    }
  }, [])
}

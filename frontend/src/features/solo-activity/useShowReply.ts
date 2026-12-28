import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { onPhone } from './SoloTimeline'

// Room left between the text and the edge of the conversation.
const GAP = 12
// How much of the latest has to be in view for the student to count as still following it.
const IN_VIEW = 24

/** On a phone, 再聊聊 follows its latest: Socrates thinking, the reply, or 重試 (named by
 * `latest`: 'waiting', 'failed', or the reply's id).
 * The conversation scrolls until the section's end, with the box to answer in, is above the row at
 * the bottom; `latestRef` (that message) never leaves at the top, so what does not fit is read from
 * its start. It stays put on a first load, for a student who scrolled up, and while they type.
 * Nothing is focused, so no keyboard comes up. Desktop keeps its own scrolling. */
export function useShowReply(latest: string, box: RefObject<HTMLTextAreaElement>) {
  const sectionRef = useRef<HTMLElement>(null)
  const latestRef = useRef<HTMLElement>(null)
  const following = useRef(true)
  const before = useRef(latest)
  // After a send that never arrived, the old reply is the latest again: nothing new to show.
  const lastReply = useRef(latest)

  function follow() {
    const scroller = sectionRef.current?.closest('.solo-conversation')
    if (!scroller) return
    following.current = !latestRef.current
      || latestRef.current.getBoundingClientRect().top <= scroller.getBoundingClientRect().bottom - IN_VIEW
  }

  useEffect(() => {
    const scroller = sectionRef.current?.closest('.solo-conversation')
    if (!scroller) return
    follow()
    scroller.addEventListener('scroll', follow)
    return () => scroller.removeEventListener('scroll', follow)
  }, [])

  useLayoutEffect(() => {
    if (latest === before.current) return
    before.current = latest
    if (latest !== 'waiting' && latest !== 'failed') {
      if (latest === lastReply.current) return
      lastReply.current = latest
    }
    const section = sectionRef.current
    const scroller = section?.closest('.solo-conversation')
    const typing = box.current !== null && box.current === document.activeElement && box.current.value !== ''
    if (!onPhone() || !following.current || typing || !section || !latestRef.current || typeof scroller?.scrollTo !== 'function') return
    const view = scroller.getBoundingClientRect()
    const hidden = section.getBoundingClientRect().bottom + GAP - view.bottom
    const room = latestRef.current.getBoundingClientRect().top - GAP - view.top
    const by = Math.min(Math.max(hidden, 0), room)
    if (by !== 0) scroller.scrollTo({ top: scroller.scrollTop + by, behavior: 'auto' })
    follow()
  }, [latest, box])

  return { sectionRef, latestRef }
}

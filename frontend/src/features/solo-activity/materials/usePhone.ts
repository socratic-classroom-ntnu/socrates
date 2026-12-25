import { useEffect, useState } from 'react'

/** The dialogue page's phone layout (solo.css switches to one column under 768px). */
const PHONE = '(max-width: 767px)'

function phoneQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null
}

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => phoneQuery()?.matches ?? false)
  useEffect(() => {
    const query = phoneQuery()
    if (!query) return
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return phone
}

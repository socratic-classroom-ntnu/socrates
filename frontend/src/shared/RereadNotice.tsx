import { useState } from 'react'
import { errorMessage } from '../i18n/errors'
import { useT } from '../i18n/useT'
import { Button, FormError } from '../ui'
import styles from './RereadNotice.module.css'

/**
 * What is on screen is from an earlier visit (see resourceCache): says it is being read again or,
 * once that failed, why, with a way to try again. The first floats over the page: it comes and goes
 * on every page switch and must not move what is below it.
 */
export function RereadNotice({ error, retry }: { error: unknown; retry(): unknown }) {
  const { t } = useT('common')
  const [trying, setTrying] = useState(false)
  if (!error) return <p role="status" className={styles.loading}>{t('reread.loading')}</p>
  async function again() {
    setTrying(true)
    try { await retry() } finally { setTrying(false) }
  }
  return <div>
    <FormError role="alert">{t('reread.failed', { reason: errorMessage(t, error) })}</FormError>
    <Button variant="outline" disabled={trying} onClick={() => void again()}>{trying ? t('reread.loading') : t('reread.retry')}</Button>
  </div>
}

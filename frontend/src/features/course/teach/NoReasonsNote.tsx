import { Link } from 'react-router-dom'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import type { WhyNoReasons } from './publishActivity'

/** 發布後沒有立場與理由：接在訊息後面，說原因和老師能做的事。不知道原因就什麼都不說。 */
export function NoReasonsNote({ why, onRetry }: { why?: WhyNoReasons; onRetry: () => void }) {
  const { t } = useT('teach')
  if (!why) return null
  return <> {t(`noReasonsWhy.${why}`)}
    {why === 'noConnection' && <> <Link to="/teach/ai-settings">{t('noReasonsWhy.settings')}</Link></>}
    {why === 'aiFailed' && <> <Button variant="outline" onClick={onRetry}>{t('noReasonsWhy.retry')}</Button></>}
  </>
}

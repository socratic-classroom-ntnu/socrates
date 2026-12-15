import { Dialog } from '../../components/Dialog'
import { useT } from '../../i18n/useT'
import { Button } from '../../ui'
import styles from './AIConnection.module.css'

/** Going back to the system before Apply: what was filled in is not saved, the system stays in use. */
export function DiscardSetupDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const { t } = useT('teach')
  return <Dialog
    title={t('aiSettings.discardTitle')}
    onClose={onKeep}
    footer={<>
      <Button variant="outline" data-autofocus onClick={onKeep}>{t('aiSettings.cancel')}</Button>
      <Button variant="primary" onClick={onDiscard}>{t('aiSettings.discard')}</Button>
    </>}
  >
    <div className={styles.dialogBody}><p>{t('aiSettings.discardBody')}</p></div>
  </Dialog>
}

import { useId, useState } from 'react'
import type { Notification } from '../../contract/notificationClient'
import { useT } from '../../i18n/useT'
import { Button, FormError } from '../../ui'
import { NoticeLabel, NotificationDialog } from './NotificationDialog'
import { useNotificationText } from './notificationText'
import { useNotifications } from './NotificationsProvider'
import styles from './Notifications.module.css'

function NotificationCard({ item, open }: { item: Notification; open(): void }) {
  const { t } = useT('notifications')
  const { title, content } = useNotificationText(item)
  const summaryId = useId()
  const unreadId = `${summaryId}-unread`
  const endedId = item.type === 'activity' && item.ended ? `${summaryId}-ended` : ''
  return <li>
    <Button
      className={styles.card}
      aria-label={t('viewNamed', { title })}
      aria-describedby={[item.read ? '' : unreadId, endedId, summaryId].filter(Boolean).join(' ')}
      onClick={open}
      data-read={item.read}
    >
      <span className={styles.cardBody}>
        <span className={styles.cardHeading}>
          <span className={styles.dot} data-read={item.read}>
            {!item.read && <span className="sr-only" id={unreadId}>{t('unread')}</span>}
          </span>
          <NoticeLabel item={item} endedId={endedId || undefined} />
          <span className={styles.cardTitle}>{title}</span>
        </span>
        <span className={styles.summary} id={summaryId}>{content}</span>
      </span>
      <span className={styles.view} aria-hidden="true">{t('view')}</span>
      <span className={styles.chevron} aria-hidden="true" />
    </Button>
  </li>
}

export function NotificationsPage() {
  const { t } = useT('notifications')
  const notifications = useNotifications()
  const [selected, setSelected] = useState<string | null>(null)
  if (!notifications) return null
  const { list, rereadFailed, reload, markRead } = notifications
  // Looked up in the list, so an open notice changes language with it.
  const opened = list.status === 'ready' ? list.items.find(item => item.id === selected) : undefined
  return <main className={styles.page}>
    <header className={styles.pageHeading}>
      <h1>{t('title')}</h1>
    </header>
    <section className={styles.panel} aria-label={t('all')}>
      <div className={styles.panelHeading}>
        <h2>{t('all')}</h2>
      </div>
      {(list.status === 'idle' || list.status === 'loading') && <p role="status" className={styles.empty}>{t('loading')}</p>}
      {(list.status === 'failed' || rereadFailed) && <div className={styles.loadError}>
        <FormError role="alert">{t('loadFailed')}</FormError>
        <Button variant="outline" onClick={reload}>{t('retry')}</Button>
      </div>}
      {list.status === 'ready' && (list.items.length ? <ul className={styles.list}>
        {list.items.map(item => <NotificationCard key={item.id} item={item} open={() => {
          setSelected(item.id)
          void markRead(item)
        }} />)}
      </ul> : <p className={styles.empty}>{t('empty')}</p>)}
    </section>
    {opened && <NotificationDialog item={opened} onClose={() => setSelected(null)} />}
  </main>
}

import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { accountName } from '../../shared/accountName'
import { useIsPhone } from '../../shared/useIsPhone'
import { useAuth } from '../auth/AuthContext'
import { AvatarFlow } from './AvatarEditor'
import { ChangePasswordDialog } from './ChangePasswordDialog'
import { leaveAccountNotice } from './accountNotice'
import { DeleteAccountDialog } from './DeleteAccountDialog'

/** 設定頁打開內頁時帶著：內頁關掉就是「上一頁」。 */
export const FROM_SETTINGS = { fromSettings: true }

/**
 * 手機的個人設定內頁（/account/avatar、/account/password、/account/delete）。
 * 訪客回首頁；電腦寬度沒有內頁，回 /account（那邊用對話框）。
 */
export function AccountSubpage({ kind }: { kind: 'avatar' | 'password' | 'delete' }) {
  const { account, replaceAccount } = useAuth()
  const phone = useIsPhone()
  const navigate = useNavigate()
  const fromSettings = (useLocation().state as Partial<typeof FROM_SETTINGS> | null)?.fromSettings === true
  if (!account) return null
  if (account.kind === 'guest' || account.kind === 'expired_guest') return <Navigate to="/" replace />
  if (!phone) return <Navigate to="/account" replace />

  // 不把設定頁再疊一層：疊了的話，回到設定頁按上一頁又會回到這個內頁
  const back = () => fromSettings ? navigate(-1) : navigate('/account', { replace: true })
  if (kind === 'avatar') {
    return <AvatarFlow variant="page" name={accountName(account)} onUpdated={replaceAccount} onClose={back} />
  }
  if (kind === 'password') {
    return <ChangePasswordDialog variant="page" onClose={back} onSuccess={() => { leaveAccountNotice('passwordUpdated'); back() }} />
  }
  return <DeleteAccountDialog variant="page" username={account.username} onClose={back} />
}

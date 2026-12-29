// 內頁做完的結果，留給設定頁說一次（手機改完密碼回到 M00）。內頁用「上一頁」回去，
// 不多留一筆瀏覽紀錄，那條路帶不了 navigation state，所以記在這裡。
export type AccountNotice = 'passwordUpdated'
let left: AccountNotice | null = null

export function leaveAccountNotice(notice: AccountNotice) { left = notice }

export function takeAccountNotice(): AccountNotice | null {
  const notice = left
  left = null
  return notice
}

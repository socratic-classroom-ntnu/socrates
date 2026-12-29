/** 只靠第一包就能畫的網址。帶 verify_token 的舊連結要由 routes.tsx 轉走。 */
export function isLoginOnly(pathname: string, search: string): boolean {
  return /^\/login\/?$/i.test(pathname) && !new URLSearchParams(search).has('verify_token')
}

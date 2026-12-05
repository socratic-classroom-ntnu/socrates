/** Password managers' own "leave this field alone" marks (1Password, LastPass, Bitwarden). */
export const NOT_A_LOGIN = { 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true } as const

/**
 * The API key is not a login password. A real password field makes the browser treat the whole
 * form as a sign-in form and fill the saved account into it (Fizzy 11/19), so where the browser
 * can mask plain text the field is a masked text field; elsewhere a password field that asks
 * not to be filled with a saved password.
 */
export function keyFieldType() {
  const canMask = typeof window !== 'undefined' && window.CSS?.supports?.('-webkit-text-security', 'disc')
  return canMask
    ? { type: 'text', autoComplete: 'off', 'data-masked': 'true' } as const
    : { type: 'password', autoComplete: 'new-password' } as const
}

/**
 * An API key is not a login password. A real password field lets the browser offer to generate a
 * strong password or fill a saved login into it (Chrome's own manager ignores the data-*-ignore
 * marks; Fizzy 11/19, 12/16), so where the browser can mask plain text a key field is a masked
 * text field instead.
 */
export function canMaskText() {
  return typeof window !== 'undefined' && Boolean(window.CSS?.supports?.('-webkit-text-security', 'disc'))
}

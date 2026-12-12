import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8').replace(/\r\n/g, '\n')
const mobile = css.split('@media (max-width: 767px) {').slice(1).map(block => block.split('\n}')[0]).join('\n')

test('the composer sphere is hidden by default and has a 44px target on phones', () => {
  expect(css.split('@media (max-width: 767px) {')[0]).toContain('.solo-composer__voice-mode { display: none; }')
  expect(mobile).toMatch(/\.solo-composer__voice-mode \{[^}]*display: grid;[^}]*width: 44px; height: 44px;/)
  expect(mobile).toContain('.solo-composer__voice-mode .solo-voice__sphere { width: 38px; height: 38px; }')
})

test('only ongoing dictation keeps its microphone and replaces the phone sphere', () => {
  expect(mobile).toContain(".solo-composer__voice[aria-pressed='false']")
  expect(mobile).toContain(".solo-composer__voice[aria-pressed='true'] + .solo-composer__voice-mode { display: none; }")
})

test('only an active voice card floats on phones, even over an open board', () => {
  expect(mobile).toContain('.solo-voice-slot .solo-voice--idle { display: none; }')
  expect(mobile).toMatch(/\.solo-voice-slot \.solo-voice:not\(\.solo-voice--full\) \{[^}]*position: fixed;[^}]*touch-action: none;/)
  expect(css).not.toMatch(/\.solo-voice-slot [^{]+\{[^}]*position: static;/)
})

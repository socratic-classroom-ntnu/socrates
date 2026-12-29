import type { InputHTMLAttributes, ReactNode } from 'react'
import { describedBy, Field, FieldError, FieldHint } from '../Field/Field'
import { canMaskText } from '../PasswordInput/apiKeyField'
import { Select, type SelectOption } from '../Select/Select'
import styles from './VoiceConnectionFields.module.css'

type Common = { id: string; label: string; disabled?: boolean; error?: ReactNode; hint?: ReactNode }

export function VoiceServiceField({ id, label, value, options, onChange, disabled, error }: Common & {
  value: string; options: SelectOption[]; onChange: (value: string) => void
}) {
  const errorId = `${id}-error`
  return <Field id={id} label={label} invalid={Boolean(error)}>
    <Select id={id} listLabel={label} value={value} options={options} onChange={onChange} disabled={disabled} invalid={Boolean(error)} describedBy={describedBy(error ? errorId : false)} />
    {error && <FieldError id={errorId}>{error}</FieldError>}
  </Field>
}

function keyFieldType() {
  return canMaskText()
    ? { type: 'text', autoComplete: 'off', 'data-masked': 'true' } as const
    : { type: 'password', autoComplete: 'new-password' } as const
}

export function VoiceKeyField({ id, label, value, onChange, disabled, error, hint, placeholder, inputProps, className }: Common & {
  value: string; onChange: (value: string) => void; placeholder?: string; inputProps?: Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'value' | 'onChange' | 'disabled' | 'placeholder'>; className?: string
}) {
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  return <Field id={id} label={label} invalid={Boolean(error)}>
    <input id={id} {...keyFieldType()} {...inputProps} className={[styles.key, className].filter(Boolean).join(' ')} value={value} disabled={disabled} placeholder={placeholder} onChange={event => onChange(event.target.value)} aria-invalid={error ? true : undefined} aria-describedby={describedBy(error ? errorId : false, hint ? hintId : false)} />
    {error && <FieldError id={errorId}>{error}</FieldError>}
    {hint && <FieldHint id={hintId}>{hint}</FieldHint>}
  </Field>
}

export function VoiceChoiceField({ id, label, value, options, onChange, disabled, error }: Common & {
  value: string; options: SelectOption[]; onChange: (value: string) => void
}) {
  const errorId = `${id}-error`
  return <Field id={id} label={label} invalid={Boolean(error)}>
    <Select id={id} listLabel={label} value={value} options={options} onChange={onChange} disabled={disabled} invalid={Boolean(error)} describedBy={describedBy(error ? errorId : false)} />
    {error && <FieldError id={errorId}>{error}</FieldError>}
  </Field>
}

'use client';
// A form's submit button that shows it's working while the form is being sent.
import { Loader2 } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { buttonClass, type ButtonSize, type ButtonVariant } from './Button';

export function SubmitButton({ variant = 'primary', size = 'md', pendingText, confirm, className, children, icon, ...rest }:
  ComponentProps<'button'> & { variant?: ButtonVariant; size?: ButtonSize; pendingText?: ReactNode; confirm?: string; icon?: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || rest.disabled}
      aria-busy={pending || undefined}
      className={buttonClass(variant, size, className)}
      onClick={e => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
      {...rest}
    >
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {pending && pendingText ? pendingText : children}
    </button>
  );
}

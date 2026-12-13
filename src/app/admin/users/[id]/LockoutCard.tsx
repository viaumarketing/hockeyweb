// A person's page in the console: help when they're locked out. Turn off their two-step sign-in
// (a lost phone), set a new password for them (they're signed out everywhere), or mark their email
// address verified (a confirmation email that never came).
import { KeyRound, MailCheck, ShieldOff } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { lockoutAction } from '../lockout-actions';

export function LockoutCard({ userId, email, twoStepOn, verified, why }: {
  userId: number; email: string; twoStepOn: boolean; verified: boolean;
  /** why this admin can't help this person (themselves, or a platform admin and they aren't an owner) */
  why?: string | null;
}) {
  const hidden = (op: string) => (<><input type="hidden" name="userId" value={userId} /><input type="hidden" name="op" value={op} /></>);
  return (
    <Card>
      <CardHeader title="Locked out?" subtitle="Check who’s asking before you change anything: these let someone into the account." />
      <div className="space-y-4 p-5 text-sm">
        {why ? <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600">{why}</p> : (
          <>
            {twoStepOn ? (
              <form action={lockoutAction} className="space-y-2">
                {hidden('two-step-off')}
                <p className="text-slate-600">Lost their phone and their backup codes? Turn off two-step sign-in: they sign in with their password, then can set it up again.</p>
                <SubmitButton variant="secondary" size="sm" className="w-full" icon={<ShieldOff className="size-4" aria-hidden />}
                  confirm={`Turn off two-step sign-in for ${email}?`}>Turn off two-step sign-in</SubmitButton>
              </form>
            ) : <p className="text-slate-600">Two-step sign-in is off for this account.</p>}
            <form action={lockoutAction} className="space-y-2 border-t border-slate-100 pt-4">
              {hidden('new-password')}
              <label htmlFor="lockout-password" className="block text-slate-600">A new password for them (at least 8 characters). Every browser signed in as them is signed out.</label>
              <Input id="lockout-password" name="password" type="text" autoComplete="off" spellCheck={false} minLength={8} maxLength={200} required />
              <SubmitButton variant="secondary" size="sm" className="w-full" icon={<KeyRound className="size-4" aria-hidden />}
                confirm={`Set this password for ${email}? They’re signed out everywhere.`}>Set the password</SubmitButton>
            </form>
            {!verified && (
              <form action={lockoutAction} className="space-y-2 border-t border-slate-100 pt-4">
                {hidden('verify-email')}
                <p className="text-slate-600">The confirmation email never came? Mark the address verified.</p>
                <SubmitButton variant="secondary" size="sm" className="w-full" icon={<MailCheck className="size-4" aria-hidden />}>Mark the email verified</SubmitButton>
              </form>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

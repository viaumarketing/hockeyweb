'use client';
// Backup codes, shown once: copy, download or print them.
import { Check, Copy, Download, Printer } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';

export function BackupCodes({ codes, issuer, account }: { codes: string[]; issuer: string; account: string }) {
  const [copied, setCopied] = useState(false);
  const text = [`${issuer} backup codes for ${account}`, `Made ${new Date().toLocaleString()}`, '', ...codes, '',
    'Each code signs you in once, instead of the code from your phone. Keep them somewhere safe.'].join('\n');
  return (
    <div>
      <ol className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-base tracking-wider text-slate-900 print:border-0">
        {codes.map(c => <li key={c} className="rounded-md bg-white px-3 py-1.5 text-center shadow-sm ring-1 ring-slate-200">{c}</li>)}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2 print:hidden">
        <Button variant="secondary" size="sm" icon={copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 2500);
            } catch {
              /* the codes are on the screen to copy by hand */
            }
          }}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="secondary" size="sm" icon={<Download className="size-4" aria-hidden />}
          onClick={() => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
            a.download = `${issuer.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-backup-codes.txt`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }}>
          Download
        </Button>
        <Button variant="secondary" size="sm" icon={<Printer className="size-4" aria-hidden />} onClick={() => window.print()}>Print</Button>
      </div>
    </div>
  );
}

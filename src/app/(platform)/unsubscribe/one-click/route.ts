// The address in alert emails' List-Unsubscribe header (RFC 8058): a mail program's own
// "Unsubscribe" button posts here from anywhere, so the link's signature is the only check.
// Opening it in a browser goes to the page that asks first.
import { NextResponse, type NextRequest } from 'next/server';
import { readUnsubscribeToken, turnOffEmails } from '@/lib/accounts/alerts';
import { env } from '@/lib/env';

export async function POST(req: NextRequest) {
  let token = req.nextUrl.searchParams.get('token');
  if (!token) {
    try {
      token = String((await req.formData()).get('token') || '');
    } catch {
      token = null;
    }
  }
  const link = await readUnsubscribeToken(token);
  if (!link) return new NextResponse('This link is not valid.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  await turnOffEmails(link.userId, link.kind);
  return new NextResponse(link.kind === 'all' ? 'You will not get any more alert emails.' : `You will not get any more ${link.name}.`, {
    status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') || '';
  return NextResponse.redirect(new URL(`/unsubscribe?token=${encodeURIComponent(token)}`, env.appUrl), 303);
}

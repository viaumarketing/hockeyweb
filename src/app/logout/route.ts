// Sign out (POST from the account menu). GET shows nothing, so a link can't sign someone out.
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE, clearSessionCookie, destroySession } from '@/lib/auth/session';
import { env } from '@/lib/env';

export async function POST() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  await destroySession(token);
  await clearSessionCookie();
  return NextResponse.redirect(new URL('/', env.appUrl), 303);
}

export function GET() {
  return NextResponse.redirect(new URL('/account', env.appUrl), 303);
}

// Governed by .rules v1.0
import { NextResponse, type NextRequest } from 'next/server';

/** Tells the API which visitor is signing in, so one person cannot use up the sign-in limit for everyone. */
export function middleware(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // Only this server may set these.
  for (const name of ['x-cruisin-proxy-secret', 'x-cruisin-visitor-ip', 'x-cruisin-render']) headers.delete(name);
  const secret = process.env.PROXY_SHARED_SECRET;
  if (secret) {
    headers.set('x-cruisin-proxy-secret', secret);
    // The hosting edge sets this and overwrites anything a visitor sends.
    headers.set('x-cruisin-visitor-ip', headers.get('x-real-ip') ?? 'unknown');
  }
  return NextResponse.next({ request: { headers } });
}

// Sign-in only: the other routes carry photo uploads that are larger than middleware passes on.
export const config = { matcher: '/api/v1/employee/auth/:path*' };

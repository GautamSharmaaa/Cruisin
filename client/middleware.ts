// Governed by .rules v1.0
import { NextResponse, type NextRequest } from 'next/server';
import { visitorAddress } from '@/lib/visitor-address';

/** Tells the API which visitor it is serving, so request limits apply to each person separately. */
export function middleware(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // Only this server may set these.
  for (const name of ['x-cruisin-proxy-secret', 'x-cruisin-visitor-ip', 'x-cruisin-render']) headers.delete(name);
  const secret = process.env.PROXY_SHARED_SECRET;
  if (secret) {
    headers.set('x-cruisin-proxy-secret', secret);
    headers.set('x-cruisin-visitor-ip', visitorAddress(headers) ?? 'unknown');
  }
  return NextResponse.next({ request: { headers } });
}

export const config = { runtime: 'nodejs', matcher: '/api/v1/:path*' };

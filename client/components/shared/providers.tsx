// Governed by .rules v1.0
'use client';

import {StorefrontExperienceProvider} from '@/hooks/useStorefrontExperience';
import { ThemeProvider } from '@cruisin/ui';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { AuthBootstrap } from '@/components/shared/auth-bootstrap';
import { CartBootstrap } from '@/components/shared/cart-bootstrap';
import { GuestCheckoutSignIn } from '@/components/checkout/guest-checkout-sign-in';
import { IDENTITY_CONFIG } from '@/constants/config';

export interface ProvidersProps { children: ReactNode; }

export function Providers({ children }: ProvidersProps): ReactNode {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: 1 }, mutations: { retry: 0 } } }));
  const content = <QueryClientProvider client={queryClient}><StorefrontExperienceProvider><AuthBootstrap><CartBootstrap>{children}</CartBootstrap><GuestCheckoutSignIn /></AuthBootstrap></StorefrontExperienceProvider></QueryClientProvider>;
  const themed = <ThemeProvider defaultTheme="dark" storageKey="cruisin-storefront-theme">{content}</ThemeProvider>;
  return IDENTITY_CONFIG.googleClientId ? <GoogleOAuthProvider clientId={IDENTITY_CONFIG.googleClientId}>{themed}</GoogleOAuthProvider> : themed;
}

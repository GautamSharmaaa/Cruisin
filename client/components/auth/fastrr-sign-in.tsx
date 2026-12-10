'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COPY } from '@/constants/copy';
import { useVerifyFastrrOtp } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { fastrrOtpRequestSchema, fastrrOtpVerifySchema } from '@/lib/schemas';
import type { ApiEnvelope } from '@/types/api.types';
import type { User } from '@/types/user.types';

interface FastrrSignInProps { active: boolean; onSignedIn: (user: User) => void; onClose: () => void }

export function useFastrrLoginConfig() {
  return useQuery({
    queryKey: ['auth', 'fastrr', 'config'],
    queryFn: async () => (await api.get<ApiEnvelope<{enabled: boolean}>>('/auth/fastrr/config')).data.data,
    retry: false,
    staleTime: 60_000
  });
}

export function FastrrSignIn({ active, onSignedIn, onClose }: FastrrSignInProps): ReactNode {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const copy = COPY.auth.fastrr;
  const send = useMutation({ mutationFn: async () => { await api.post('/auth/fastrr/request', { phone }); } });
  const verify = useVerifyFastrrOtp();
  const inputId = useId();
  const codeSent = send.isSuccess;
  useEffect(() => {
    if (active) document.getElementById(inputId)?.focus({ preventScroll: true });
  }, [active, codeSent, inputId]);
  const canRequest = fastrrOtpRequestSchema.safeParse({ phone }).success;
  const canVerify = fastrrOtpVerifySchema.safeParse({ otp: code }).success;
  const busy = send.isPending || verify.isPending;
  const message = send.error?.message ?? verify.error?.message;

  return <div className="auth-form">
    <form className="auth-form" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      if (send.isSuccess && canVerify) verify.mutate(code, { onSuccess: result => onSignedIn(result.user) });
      else if (!send.isSuccess && canRequest) send.mutate();
    }}>
      {send.isSuccess ? <>
        <p className="auth-status" aria-live="polite">{copy.sent}</p>
        <Input key="code" id={inputId} label={copy.code} value={code} inputMode="numeric" autoComplete="one-time-code"
          onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
        <Button type="submit" className="auth-primary" isLoading={verify.isPending} disabled={!canVerify}>{copy.verify}</Button>
        <button type="button" className="auth-text-action" disabled={busy} onClick={() => { send.reset(); verify.reset(); setCode(''); }}>{copy.changeNumber}</button>
      </> : <>
        <Input key="phone" id={inputId} label={copy.phone} type="tel" value={phone} inputMode="tel" autoComplete="tel-national"
          onChange={event => setPhone(event.target.value.replace(/\D/g, '').slice(0, 10))} />
        <p className="auth-consent">{copy.consent} <a href="https://www.fastrr.ai/privacy-policy/" target="_blank" rel="noreferrer">{copy.privacy}</a></p>
        <Button type="submit" className="auth-primary" isLoading={send.isPending} disabled={!canRequest}>{copy.send}</Button>
      </>}
    </form>
    {message ? <p className="auth-error" role="alert">{message}</p> : null}
    <button type="button" className="auth-text-action" disabled={busy} onClick={onClose}>{copy.back}</button>
  </div>;
}

import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../config/env.js';
import { visitorKey } from '../utils/client-address.js';
import { clientAddress } from './client-address.middleware.js';

const secret = 's'.repeat(40);
const original = { PROXY_SHARED_SECRET: env.PROXY_SHARED_SECRET, RAILWAY_ENVIRONMENT_ID: env.RAILWAY_ENVIRONMENT_ID };

const app = express();
app.set('trust proxy', 1);
app.use(clientAddress);
app.get('/', (req, res) => { res.json({ ip: req.ip, render: Boolean(req.serverRender), leaked: req.headers['x-cruisin-proxy-secret'] ?? null }); });
const seen = async (headers: Record<string, string>) => (await request(app).get('/').set(headers)).body as { ip: string; render: boolean; leaked: string | null };

describe('visitor address', () => {
  beforeAll(() => { Object.assign(env, { PROXY_SHARED_SECRET: secret, RAILWAY_ENVIRONMENT_ID: 'production' }); });
  afterAll(() => { Object.assign(env, original); });

  it('takes the address the hosting edge saw, not one the visitor claims', async () => {
    expect((await seen({ 'x-real-ip': '106.195.50.123', 'x-forwarded-for': '1.2.3.4, 152.233.15.1' })).ip).toBe('106.195.50.123');
    expect((await seen({ 'x-real-ip': '106.195.50.123', 'x-cruisin-visitor-ip': '1.2.3.4' })).ip).toBe('106.195.50.123');
    expect((await seen({ 'x-real-ip': '106.195.50.123', 'x-cruisin-proxy-secret': 'wrong', 'x-cruisin-visitor-ip': '1.2.3.4' })).ip).toBe('106.195.50.123');
  });

  it('believes the shop about its visitor, and keeps the secret out of the request', async () => {
    const result = await seen({ 'x-real-ip': '152.55.188.79', 'x-cruisin-proxy-secret': secret, 'x-cruisin-visitor-ip': '2401:4900::5' });
    expect(result).toEqual({ ip: '2401:4900::5', render: false, leaked: null });
  });

  it('marks only the shop’s own page rendering', async () => {
    expect((await seen({ 'x-cruisin-proxy-secret': secret, 'x-cruisin-render': '1' })).render).toBe(true);
    expect((await seen({ 'x-cruisin-render': '1' })).render).toBe(false);
  });

  it('counts one IPv6 network as one visitor', () => {
    expect(visitorKey('2001:db8:1:2::9')).toBe(visitorKey('2001:0db8:0001:0002:ffff::1'));
    expect(visitorKey('2001:db8:1:3::9')).not.toBe(visitorKey('2001:db8:1:2::9'));
    expect(visitorKey('::ffff:203.0.113.5')).toBe('203.0.113.5');
  });
});

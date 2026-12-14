import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../config/env.js';
import { clientAddress } from './client-address.middleware.js';

const original = { APP_ENV: env.APP_ENV, RAILWAY_ENVIRONMENT_ID: env.RAILWAY_ENVIRONMENT_ID };
let limits: typeof import('./rate-limit.middleware.js');
const run = Math.floor(Math.random() * 60_000).toString(16);
const visitor = (n: number) => `2001:db8:${run}:${n}::1`;

const appWith = (limiter: RequestHandler) => {
  const app = express();
  app.use(express.json(), clientAddress);
  app.post('/', limiter, (req, res) => { res.status(req.body.password === 'right' ? 200 : 401).json({}); });
  return (ip: string, body: object = {}) => request(app).post('/').set('x-real-ip', ip).send(body).then(response => response.status);
};

describe('request limits', () => {
  beforeAll(async () => {
    Object.assign(env, { APP_ENV: 'production', RAILWAY_ENVIRONMENT_ID: 'production' });
    limits = await import('./rate-limit.middleware.js');
  });
  afterAll(() => { Object.assign(env, original); });

  it('counts each visitor separately', async () => {
    const send = appWith(limits.authLimiter);
    for (let i = 0; i < 5; i += 1) expect(await send(visitor(1))).toBe(401);
    expect(await send(visitor(1))).toBe(429);
    expect(await send(visitor(2))).toBe(401);
  });

  it('limits failed sign-ins to one account however many visitors try, without counting successes', async () => {
    const send = appWith(limits.loginAccountLimiter);
    const email = `target-${run}@limits.example`;
    for (let i = 0; i < 4; i += 1) expect(await send(visitor(10), { email, password: 'right' })).toBe(200);
    for (let i = 0; i < 10; i += 1) expect(await send(visitor(20 + i), { email: email.toUpperCase(), password: 'wrong' })).toBe(401);
    expect(await send(visitor(40), { email, password: 'wrong' })).toBe(429);
    expect(await send(visitor(41), { email: 'other-' + email, password: 'wrong' })).toBe(401);
  });
});

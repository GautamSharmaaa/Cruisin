// Governed by .rules v1.0
import { isIP } from 'node:net';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { sameSecret } from '../utils/client-address.js';

/**
 * Sets `req.ip` to the person actually making the request. Behind Railway every request otherwise appears
 * to come from a handful of edge addresses, so all visitors would share one set of request limits.
 *
 * - The Railway edge sets X-Real-IP to whoever connected to it, and overwrites any value sent to it.
 * - The shop and staff apps forward requests from their own server, so they also name their visitor. That
 *   is only believed together with the secret shared with those apps.
 */
export const clientAddress: RequestHandler = (req, _res, next): void => {
  const secret = req.get('x-cruisin-proxy-secret');
  const ownProxy = Boolean(env.PROXY_SHARED_SECRET && secret && sameSecret(secret, env.PROXY_SHARED_SECRET));
  const visitor = ownProxy ? req.get('x-cruisin-visitor-ip') : undefined;
  const edge = env.RAILWAY_ENVIRONMENT_ID ? req.get('x-real-ip') : undefined;
  const address = [visitor, edge].find((value) => value && isIP(value));
  if (address) Object.defineProperty(req, 'ip', { value: address, configurable: true, enumerable: true });
  // The shop's own page rendering reads public data for everyone, from one address.
  req.serverRender = ownProxy && !visitor && req.get('x-cruisin-render') === '1';
  delete req.headers['x-cruisin-proxy-secret'];
  next();
};

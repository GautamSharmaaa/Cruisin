// Governed by .rules v1.0
import axios from 'axios';
import { API_CONFIG } from '@/constants/config';

const proxyTarget = process.env.API_PROXY_TARGET?.replace(/\/$/, '');
const baseURL = proxyTarget ? `${proxyTarget}/api/v1` : API_CONFIG.baseUrl;

// The API limits each visitor. Rendering a page reads public data for all of them, so it says so.
const secret = process.env.PROXY_SHARED_SECRET;
const headers = secret ? { 'x-cruisin-proxy-secret': secret, 'x-cruisin-render': '1' } : undefined;

export const serverApi = axios.create({ baseURL, timeout: API_CONFIG.timeout, headers });

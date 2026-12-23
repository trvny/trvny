import { forwardHubRequest, hubHead } from './_shared/hub-backend.ts';
import { weatherResponse } from '../worker/weather-api.js';
import type { HubContext } from './_shared/types.ts';

function get(context: HubContext): Promise<Response> {
  return forwardHubRequest(context, weatherResponse, { fallbackOnMissingRoute: true });
}

export function onRequest(context: HubContext): Response | Promise<Response> {
  if (context.request.method === 'HEAD') return hubHead(context, get);
  if (context.request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  return get(context);
}

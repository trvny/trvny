import { forwardHubRequest, hubHead } from './_shared/hub-backend.js';
import { weatherResponse } from '../worker/weather-api.js';

function get(context) {
  return forwardHubRequest(context, weatherResponse, { fallbackOnMissingRoute: true });
}

export function onRequest(context) {
  if (context.request.method === 'HEAD') return hubHead(context, get);
  if (context.request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  return get(context);
}

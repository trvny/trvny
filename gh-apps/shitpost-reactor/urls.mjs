export const PUBLIC_ORIGIN = 'https://shitpost.bartek.lol';
export const WORKER_ORIGIN = 'https://shitpost-reactor.travny.workers.dev';
export const HUB_ORIGIN = 'https://bartek.lol';
export const HUB_REACTOR_PATH = '/shitpost';
export const READER_URL = HUB_ORIGIN + HUB_REACTOR_PATH;
export const LEGACY_ORIGIN = 'https://shitpost.trfny.com';
// Fixed protocol identity. No DNS dependency; preserve existing signed publishers.
export const PUBLISH_AUDIENCE = LEGACY_ORIGIN;

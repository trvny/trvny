import { readJson } from './radio-now.ts';
import { forwardHubRequest, hubHead } from '../_shared/hub-backend.ts';
import type { HubContext } from '../_shared/types.ts';

const BBC = 'https://rms.api.bbc.co.uk/v2/services/bbc_radio_one/segments/latest?experience=domestic&offset=0&limit=1';
const TRAVNY_ORIGIN = 'https://radio-bartek.taild44c6c.ts.net';
const TRAVNY_METADATA = TRAVNY_ORIGIN + '/api/now.json';
const MAX_BYTES = 512 * 1024;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

interface TrackResult {
  title: string;
  artist: string;
  album: string;
  cover: string;
  kind: string;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : '';
}
function safeImage(value: unknown, hosts: string[]): string {
  try {
    // String() keeps the URL constructor's own ToString coercion.
    const url = new URL(String(value));
    return url.protocol === 'https:' && hosts.includes(url.hostname) && !url.username && !url.password && !url.port ? url.href : '';
  } catch { return ''; }
}
function travnyCover(value: unknown): string {
  return typeof value === 'string' && /^\/artwork\/[a-f0-9]{20}\.(?:jpg|png)$/.test(value) ?
    TRAVNY_ORIGIN + value : '';
}
async function travnyTrack(): Promise<Response> {
  try {
    const upstream = await fetch(TRAVNY_METADATA, {
      signal:AbortSignal.timeout(6000),
      headers:{accept:'application/json'},
      cf:{cacheEverything:true,cacheTtlByStatus:{'200-299':5,'400-599':0}},
    });
    if (!upstream.ok) throw new Error('upstream unavailable');
    // View cast over the upstream JSON; the !title check below guarantees a
    // song object before data.song is read directly.
    const data = (await readJson(upstream, 32768)) as {
      live?: unknown;
      song: { title?: unknown; artist?: unknown; album?: unknown; cover?: unknown; startedAt?: unknown; duration?: unknown };
    };
    const title = clean(data?.song?.title);
    if (data?.live !== true || !title) throw new Error('not live');
    // The publisher can keep serving the last song with live:true after the
    // stream itself stops. When timing is present, a song that should have
    // ended minutes ago means no signal, whatever the flag says.
    const started = Date.parse(String(data.song.startedAt));
    const duration = Number(data.song.duration);
    if (Number.isFinite(started) && Number.isFinite(duration) && duration > 0 &&
        Date.now() > started + duration * 1000 + 180000) throw new Error('stale metadata');
    return Response.json({
      title,
      artist:clean(data.song.artist) || 'Radio Bartek',
      album:clean(data.song.album),
      cover:travnyCover(data.song.cover),
      kind:'track',
    }, {headers:{'cache-control':'public, max-age=0, s-maxage=5'}});
  } catch {
    return Response.json({error:'metadata_unavailable'}, {status:502,headers:{'cache-control':'no-store'}});
  }
}
function localClock(date: Date): { day: string; wallTime: number; ambiguous: boolean } {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Europe/Warsaw', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  });
  function read(instant: Date): { day: string; wallTime: number } {
    const parts = formatter.formatToParts(instant);
    const get = (type: string) => parts.find(part => part.type === type)?.value;
    const day = `${get('year')}-${get('month')}-${get('day')}`;
    return { day, wallTime:Date.parse(`${day}T${get('hour')}:${get('minute')}:${get('second')}Z`) };
  }
  const local=read(date);
  const now=date.getTime();
  const ambiguous=read(new Date(now-3600000)).wallTime===local.wallTime ||
    read(new Date(now+3600000)).wallTime===local.wallTime;
  return {...local,ambiguous};
}
function wallTime(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const iso = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(value);
  if (iso) return Date.parse(`${iso[1]}Z`);
  const rfc = /^\w{3}, (\d{2}) (\w{3}) (\d{4}) (\d{2}:\d{2}:\d{2})$/.exec(value);
  if (!rfc || !MONTHS.includes(rfc[2])) return NaN;
  return Date.parse(`${rfc[3]}-${String(MONTHS.indexOf(rfc[2])+1).padStart(2,'0')}-${rfc[1]}T${rfc[4]}Z`);
}
function bbcTrack(data: unknown): TrackResult | null {
  const root = data as Record<string, unknown> | null;
  const item = Array.isArray(root?.data) ? root.data[0] : null;
  const title=clean(item?.titles?.secondary), artist=clean(item?.titles?.primary);
  if (item?.offset?.now_playing !== true || !title || !artist) return null;
  const image = typeof item.image_url === 'string' ? item.image_url.replace('{recipe}', '400x400') : '';
  return { title, artist, album:'', cover:safeImage(image, ['ichef.bbci.co.uk']), kind:'track' };
}
function polishTrack(data: unknown, station: string, now: number): TrackResult | null {
  const programmes=station==='trojka' ? (data as Record<string, unknown> | null)?.data : data;
  if (!Array.isArray(programmes)) return null;
  const modern=station==='trojka';
  let best=null, active=null;
  for (const programme of programmes) {
    const start=wallTime(modern?programme.startTime:programme.Start);
    const end=wallTime(modern?programme.stopTime:programme.Stop);
    if (start<=now && end>now && (!active || start>active.start)) active={start,programme,title:clean(modern?programme.title:programme.Title)};
    const songs=modern?programme.playlistItems:programme.Songs;
    if (!Array.isArray(songs)) continue;
    for (const song of songs) {
      const started=wallTime(modern?song.startTime:song.Start);
      const title=clean(modern?song.title:song.Title), artist=clean(modern?song.artist:song.Artist);
      if (!title || !artist || !Number.isFinite(started) || started>now || (best && started<=best.started)) continue;
      best={started,title,artist,programme,cover:modern?song.cover:song.Photo,duration:modern?song.duration:0};
    }
  }
  if (best) {
    const age=(now-best.started)/1000;
    if (modern && active && best.programme===active.programme &&
        Number.isFinite(best.duration) && best.duration>0 && best.duration<=1800 && age<best.duration)
      return {title:best.title,artist:best.artist,album:'',cover:safeImage(best.cover,['static.prsa.pl','cdn.polskieradio.pl']),kind:'track'};
    if (!modern && age<=900)
      return {title:best.title,artist:best.artist,album:'',cover:safeImage(best.cover,['static.prsa.pl','cdn.polskieradio.pl']),kind:'recent'};
  }
  if (active?.title) return {title:active.title,artist:'Live programme',album:'',cover:'',kind:'programme'};
  return null;
}
export function onRequestGet(context: HubContext): Promise<Response> {
  return forwardHubRequest(context, radioStation);
}

export async function radioStation({ request }: { request: Request }): Promise<Response> {
  // get() returns null for a missing parameter; null and "" both fail every
  // check below identically, so ?? "" keeps the original branching.
  const station=new URL(request.url).searchParams.get('station') ?? '';
  if (!['trojka','czworka','bbc1','travny'].includes(station)) return Response.json({error:'unknown_station'},{status:400,headers:{'cache-control':'no-store'}});
  if (station === 'travny') return travnyTrack();
  const {day,wallTime:now,ambiguous}=localClock(new Date());
  if (ambiguous && station!=='bbc1') return Response.json({kind:'station'},{headers:{'cache-control':'no-store'}});
  const urlFor = (date: string) => station==='bbc1'?BBC:station==='trojka'?`https://trojka.polskieradio.pl/playlist?date=${date}`:`https://apipr.polskieradio.pl/api/playlist?date=${date}&antenneId=4`;
  const signal=AbortSignal.timeout(6000);
  async function fetchStation(date: string): Promise<unknown> {
    const headers={'accept':'application/json','user-agent':'Mozilla/5.0 (compatible; Radio Bartek/1.0; +https://bartek.lol/)'};
    const upstream=await fetch(urlFor(date),{signal,headers,cf:{cacheEverything:true,cacheTtlByStatus:{'200-299':20,'400-599':0}}});
    if(!upstream.ok)throw new Error('upstream unavailable');
    return readJson(upstream,MAX_BYTES);
  }
  try {
    const data=await fetchStation(day);
    let result=station==='bbc1'?bbcTrack(data):polishTrack(data,station,now);
    if (!result && station!=='bbc1' && new Date(now).getUTCHours()<6) {
      const previous=new Date(Date.parse(`${day}T00:00:00Z`)-86400000).toISOString().slice(0,10);
      try { result=polishTrack(await fetchStation(previous),station,now); } catch { /* station fallback */ }
    }
    return Response.json(result || {kind:'station'}, {headers:{'cache-control':'public, max-age=0, s-maxage=20'}});
  } catch {
    return Response.json({error:'metadata_unavailable'}, {status:502,headers:{'cache-control':'no-store'}});
  }
}

export function onRequestHead(context: HubContext): Promise<Response> {
  return hubHead(context, onRequestGet);
}

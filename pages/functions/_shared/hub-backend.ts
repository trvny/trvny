import type { HubContext } from "./types.ts";

// Keep local handlers available during deployment and binding outages.
export async function forwardHubRequest(
  context: HubContext,
  local: (context: HubContext) => Response | Promise<Response>,
  { fallbackOnMissingRoute = false }: { fallbackOnMissingRoute?: boolean } = {},
): Promise<Response> {
  if (context.env?.HUB_BACKEND && context.request) {
    try {
      const response = await context.env.HUB_BACKEND.fetch(context.request);
      // Older Worker versions do not dispatch newly added routes.
      if (!fallbackOnMissingRoute || response.status !== 404 || response.headers.has('x-travny-backend')) return response;
    } catch (error) {
      console.warn('Hub binding unavailable; using local handler', error instanceof Error ? error.name : 'unknown');
    }
  }
  return local(context);
}

// Explicit Pages HEAD handlers preserve GET headers even with the local fallback.
export async function hubHead(
  context: HubContext,
  get: (context: HubContext) => Response | Promise<Response>,
): Promise<Response> {
  // GET through the binding also works against pre-HEAD Worker deployments.
  const request = new Request(context.request, { method: 'GET' });
  const response = await get({ ...context, request });
  await response.body?.cancel();
  return new Response(null, { status: response.status, headers: response.headers });
}

// Bound internal JSON reads, including decode and local fallback.
export async function loadPrivateJson<T>(
  context: HubContext,
  { path, local, valid, empty, timeoutMs }: {
    path: string;
    local: (context: HubContext) => T | Promise<T>;
    valid: (data: unknown) => data is T;
    empty: T;
    timeoutMs: number;
  },
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  const binding = context.env?.HUB_BACKEND;
  const bindingRequest = binding ? new Request(new URL(path, context.request.url), { signal }) : null;
  async function read(): Promise<T> {
    if (binding && bindingRequest) {
      try {
        const response = await binding.fetch(bindingRequest);
        if (response.ok) {
          const data: unknown = await response.json();
          if (valid(data)) return data;
        } else {
          void response.body?.cancel().catch(() => {});
        }
      } catch {
        // Transport, decode or abort failure.
      }
    }
    return signal.aborted ? empty : local(context);
  }
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<T>(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      // Retain the request until abort propagation completes (Node 24 Request signals).
      if (bindingRequest && !bindingRequest.signal.aborted) console.warn("hub_request_abort_not_propagated");
      resolve(empty);
    }, timeoutMs);
  });
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

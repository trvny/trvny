export const WEBMCP_SCRIPT = String.raw`"use strict";
(() => {
  const context = document.modelContext;
  if (!context?.registerTool) return;

  const runtime = globalThis;
  const ownerKey = "__travnyWeatherWebMcpLifecycle";
  const previous = runtime[ownerKey];
  if (previous && typeof previous.abort === "function") previous.abort();

  const lifecycle = new AbortController();
  runtime[ownerKey] = lifecycle;

  const cleanup = () => {
    lifecycle.abort();
    if (runtime[ownerKey] === lifecycle) delete runtime[ownerKey];
  };
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) cleanup();
  }, { signal: lifecycle.signal });

  const readTool = ({ name, title, description, key, url, properties = {} }) => ({
    name,
    title,
    description,
    inputSchema: { type: "object", properties, additionalProperties: false },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}, options = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        // The only argument any tool takes is a bounded integer.
        || Object.entries(input).some(([field, value]) => !Object.hasOwn(properties, field)
          || (value !== undefined && !(Number.isInteger(value)
            && value >= properties[field].minimum && value <= properties[field].maximum)))) {
        return { ok: false, error: "Unexpected arguments." };
      }
      const response = await fetch(url(input), {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: options.signal,
      });
      if (!response.ok) {
        return { ok: false, status: response.status, error: "Weather data is unavailable." };
      }
      return { ok: true, [key]: await response.json() };
    },
  });

  const tools = [
    readTool({
      name: "read_weather_state",
      title: "Read Kościelec weather",
      description: "Read the full multi-source Kościelec/Chrzanów weather state: ensemble, forecast, air quality and IMGW warnings.",
      key: "state",
      url: () => "/state.json",
    }),
    readTool({
      name: "get_current_weather",
      title: "Current weather in Kościelec",
      description: "Compact current weather, air quality and active IMGW warnings.",
      key: "weather",
      url: () => "/api/now",
    }),
    readTool({
      name: "get_forecast",
      title: "Forecast for Kościelec",
      description: "Compact daily forecast, today first.",
      key: "forecast",
      url: (input) => "/api/forecast" + (input.days === undefined ? "" : "?days=" + encodeURIComponent(input.days)),
      properties: { days: { type: "integer", minimum: 1, maximum: 7 } },
    }),
  ];

  for (const tool of tools) {
    try {
      Promise.resolve(context.registerTool(tool, { signal: lifecycle.signal }))
        .catch((error) => console.warn("Weather WebMCP registration failed", error));
    } catch (error) {
      console.warn("Weather WebMCP registration failed", error);
    }
  }
})();
`;

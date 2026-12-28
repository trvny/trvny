// Reuse existing topic metadata; expose sources only on new educational entries.
const EDUCATIONAL_PREFIX = 'Educational / ';

export function educationalSourceTopic(source, topic, url) {
  return `${EDUCATIONAL_PREFIX}${source}: ${topic} (${url})`;
}

export function educationalSourceHref(topic) {
  if (typeof topic !== 'string' || !topic.startsWith(EDUCATIONAL_PREFIX)) return null;
  const match = /\s+\((https?:\/\/[^()\s]+)\)$/iu.exec(topic.trim());
  if (!match) return null;
  try {
    const url = new URL(match[1]);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

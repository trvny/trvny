import { createAnchorBotClient } from './client.ts';
import { collectRabbit } from './rabbit.ts';

async function main() {
  const client = createAnchorBotClient(process.env.ANCHOR_BOT_KEY ?? '');
  const result = await collectRabbit(client, process.env.GITHUB_TOKEN ?? '');
  process.stdout.write('Rabbit Collector: ' + JSON.stringify(result) + '\n');
}

main().catch((error: unknown) => {
  // Public Actions logs: no response bodies, signed URLs, credentials or file contents.
  const message = error instanceof Error && /^(rabbit|anchor)_[a-z0-9_]+$/.test(error.message)
    ? error.message
    : 'rabbit_collector_failed';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});

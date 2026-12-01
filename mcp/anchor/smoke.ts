import { createAnchorBotClient } from './client.ts';

const ANTHOLOGY_ID = 'a1a1dc32-c9eb-7664-a9b1-c791950bf20d';

async function main() {
  const key = process.env.ANCHOR_BOT_KEY ?? '';
  const client = createAnchorBotClient(key);
  const result = await client.call('read_file', { file_id: ANTHOLOGY_ID, start_line: 1, max_lines: 1 });
  const content = typeof result.content === 'string' ? result.content : result.text;
  if (typeof content !== 'string' || !content.includes('CODERABBIT: THE PULL REQUEST POETRY ANTHOLOGY')) {
    throw new Error('anchor_anthology_read_failed');
  }
  process.stdout.write('Anchor bot: authenticated; anthology read access verified.\n');
}

main().catch((error: unknown) => {
  // Public CI: log only fixed codes, never upstream response text.
  const message = error instanceof Error && /^anchor_[a-z_]+$/.test(error.message)
    ? error.message
    : 'anchor_smoke_failed';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});

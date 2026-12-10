import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openaiEmbed } from '../src/vectors.ts';

test('an OpenAI-style embedding server (llama.cpp) gives one vector per text, in order', async () => {
  let sent: any;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      sent = { url: req.url, body: JSON.parse(raw) };
      // Out of order on purpose: the reply says which text each vector is for.
      res.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  try {
    const embed = openaiEmbed(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'nomic-embed-text');
    const out = await embed(['first', 'second']);
    assert.deepEqual(out.map((v) => [...v]), [[1, 0], [0, 1]]);
    assert.deepEqual(sent, { url: '/v1/embeddings', body: { model: 'nomic-embed-text', input: ['first', 'second'] } });
  } finally {
    server.close();
  }
});

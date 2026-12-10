import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export type Embed = (texts: string[]) => Promise<Float32Array[]>;

const BATCH = 64;

function normalise(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const len = Math.sqrt(sum) || 1;
  return v.map((x) => x / len);
}

export function ollamaEmbed(url: string, model: string): Embed {
  return async (input) => {
    const res = await fetch(`${url}/api/embed`, { method: 'POST', body: JSON.stringify({ model, input }) });
    if (!res.ok) throw new Error(`Embedding failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const { embeddings } = (await res.json()) as { embeddings: number[][] };
    return embeddings.map((e) => Float32Array.from(e));
  };
}

/** An OpenAI-style embeddings server (llama.cpp's llama-server): the same nomic model, a far smaller image than Ollama's. */
export function openaiEmbed(url: string, model: string): Embed {
  return async (input) => {
    const res = await fetch(`${url}/v1/embeddings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, input }) });
    if (!res.ok) throw new Error(`Embedding failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const { data } = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    return data.sort((a, b) => a.index - b.index).map((d) => Float32Array.from(d.embedding));
  };
}

/**
 * One vector per text, kept on disk at `cache` so only the first start pays for it.
 * Returns a search giving the k closest texts as [index, cosine score], best first.
 */
export async function vectorIndex(texts: string[], embed: Embed, cache: string) {
  let vectors: Float32Array;
  if (existsSync(cache)) {
    const buf = readFileSync(cache);
    vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  } else {
    const all: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH).map((t) => `search_document: ${t}`);
      all.push(...(await embed(batch)).map(normalise));
      if (i % (BATCH * 50) === 0) console.log(`Indexing ${cache}: ${i}/${texts.length}`);
    }
    const dim = all[0]?.length ?? 0;
    vectors = new Float32Array(all.length * dim);
    all.forEach((v, i) => vectors.set(v, i * dim));
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(`${cache}.tmp`, vectors);
    renameSync(`${cache}.tmp`, cache);
  }
  const dim = texts.length ? vectors.length / texts.length : 0;
  if (!Number.isInteger(dim)) throw new Error(`${cache} doesn't match its texts. Delete it and restart.`);

  /** `only`: when given, just the texts it accepts are scored (a reader's recent chapters, say). */
  return async (query: string, k: number, only?: (i: number) => boolean): Promise<[index: number, score: number][]> => {
    if (!texts.length) return [];
    const q = normalise((await embed([`search_query: ${query}`]))[0]);
    // ponytail: brute-force scan; switch to an ANN index if the library passes ~500k chunks
    const scores = texts.flatMap((_, i) => {
      if (only && !only(i)) return [];
      let s = 0;
      for (let d = 0; d < dim; d++) s += q[d] * vectors[i * dim + d];
      return [[s, i]];
    });
    return scores.sort((a, b) => b[0] - a[0]).slice(0, k).map(([s, i]) => [i, s]);
  };
}

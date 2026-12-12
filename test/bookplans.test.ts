import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchors, blocks, firstRef, slugFor } from '../src/bookplans.ts';

test('a verse followed by its reference is one quote; prose stays text', () => {
  assert.deepEqual(blocks(['The north wind driveth away rain.', 'Proverbs 25:23', 'In nature…']), [
    { kind: 'quote', text: 'The north wind driveth away rain.', ref: 'Proverbs 25:23' },
    { kind: 'text', text: 'In nature…' },
  ]);
});

test('a reference with nothing before it stays text', () => {
  assert.deepEqual(blocks(['John 3:16', 'For God so loved.']), [
    { kind: 'text', text: 'John 3:16' },
    { kind: 'text', text: 'For God so loved.' },
  ]);
});

test('references come back in the Bible index names, ranges kept, versions dropped', () => {
  assert.equal(firstRef(['…', '1 Corinthians 5:6']), 'I Corinthians 5:6');
  assert.equal(firstRef(['Matthew 5:3-12']), 'Matthew 5:3-12');
  assert.equal(firstRef(['Psalm 23:1 (KJV)']), 'Psalms 23:1');
  assert.equal(firstRef(['no refs here']), undefined);
});

test("a chapter without a reference borrows its neighbour's; a book without any reads Psalm 1", () => {
  const ch = (...p: string[]) => ({ paragraphs: p });
  assert.deepEqual(anchors([ch('none'), ch('x', 'John 3:16'), ch('none')]), ['John 3:16', 'John 3:16', 'John 3:16']);
  assert.deepEqual(anchors([ch('a'), ch('b')]), ['Psalms 1:1-6', 'Psalms 1:1-6']);
});

test('the dagbooks.org slug comes from the EPUB title', () => {
  assert.equal(slugFor('100% Answered Prayer'), '100-percent-answered-prayer');
  assert.equal(slugFor('Not a book'), undefined);
});

test('a reference the Bible does not have is not an anchor', () => {
  const ch = (...p: string[]) => ({ paragraphs: p });
  const real = (r: string) => !r.startsWith('Chapter');
  assert.deepEqual(anchors([ch('x', 'Chapter 3:2'), ch('y', 'John 1:1')], real), ['John 1:1', 'John 1:1']);
});

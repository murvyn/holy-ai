/** Old English words in the KJV whose meaning has moved. A question using one gets the verse that holds it and the plain meaning. */
const OLD: { word: RegExp; meaning: string; refs: string[] }[] = [
  { word: /\breplenish/i, meaning: '"replenish" in the KJV means "fill"', refs: ['Genesis 1:28', 'Genesis 9:1'] },
  { word: /\bsuffer\b/i, meaning: '"suffer" in the KJV often means "allow" or "let"', refs: ['Matthew 19:14'] },
  { word: /\bprevent\b/i, meaning: '"prevent" in the KJV means "go before" or "come before"', refs: ['I Thessalonians 4:15'] },
  { word: /\bconversation\b/i, meaning: '"conversation" in the KJV means "conduct", the way a person lives', refs: ['Philippians 1:27'] },
  { word: /\bcharity\b/i, meaning: '"charity" in the KJV means "love"', refs: ['I Corinthians 13:13'] },
  { word: /\bquick\b/i, meaning: '"quick" in the KJV means "alive"', refs: ['II Timothy 4:1'] },
  { word: /\bpeculiar\b/i, meaning: '"peculiar" in the KJV means "God\'s own possession"', refs: ['I Peter 2:9'] },
  { word: /\bletteth\b/i, meaning: '"let" in the KJV can mean "hinder" or "restrain"', refs: ['II Thessalonians 2:7'] },
  { word: /\bcorn\b/i, meaning: '"corn" in the KJV means "grain" such as wheat or barley', refs: ['Matthew 12:1'] },
  { word: /\bmeat\b/i, meaning: '"meat" in the KJV means "food" of any kind', refs: ['Genesis 1:29'] },
  { word: /\bby and by\b/i, meaning: '"by and by" in the KJV means "at once"', refs: ['Matthew 13:21'] },
];

/** The old words found in a question: the verses to add and a line telling the model what each means. */
export function oldWords(question: string): { refs: string[]; note: string } {
  const hit = OLD.filter((o) => o.word.test(question));
  return {
    refs: hit.flatMap((o) => o.refs),
    note: hit.length
      ? `\n- ${hit.map((o) => `${o.meaning} (${o.refs.join(', ')})`).join('; ')}. The person is asking about that old meaning: answer from those verses first, and do not answer from other verses that only share the English word.`
      : '',
  };
}

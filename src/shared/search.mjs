// What the search bar understands: words, anywhere in the names, folders, category and tags, and
// "#tag" for a tag only.
export const plain = (text) => String(text).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Returns a test for files. Every word of the query has to be found, in any of their fields. */
export function searcher(query, titleOf = (clip) => clip.title || clip.name) {
  const words = plain(query).split(/\s+/).filter((word) => word && word !== '#');
  if (!words.length) return () => true;

  return (clip) => {
    const tags = clip.tags.map(plain);
    const text = plain([
      clip.name,
      titleOf(clip),
      clip.ext || '',
      clip.dir ? clip.dir.split(/[\/]/).at(-1) : '',
      clip.category,
      ...clip.tags,
    ].join('\n'));
    return words.every((word) => (word.startsWith('#')
      ? tags.some((tag) => tag.includes(word.slice(1)))
      : text.includes(word)));
  };
}

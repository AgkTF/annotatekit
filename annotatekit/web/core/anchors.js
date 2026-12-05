/* annotatekit core: the anchor kinds and the text of an anchor. It needs no DOM. A comment on a
   part of a section has an anchor { kind, text, line }. The server checks the same kinds. */

// The kinds, in the order of protocol.md.
export const KINDS = ['quote', 'item', 'row', 'paragraph', 'code', 'heading', 'blockquote'];

// The label of each kind on a comment card.
export const LABELS = {
  quote: 'Quote', item: 'Item', row: 'Row', paragraph: 'Paragraph', code: 'Code', heading: 'Heading', blockquote: 'Blockquote',
};

// The name of each block kind in the label of its comment button.
export const NAMES = {
  item: 'the item', row: 'the row', paragraph: 'the paragraph', code: 'the code block', heading: 'the heading', blockquote: 'the blockquote',
};

// The text of an anchor in the reply: one line, at most 200 characters and "…".
export function anchorText(text) {
  const chars = Array.from(String(text).replace(/\s+/g, ' ').trim());
  return chars.length > 200 ? chars.slice(0, 200).join('') + '…' : chars.join('');
}

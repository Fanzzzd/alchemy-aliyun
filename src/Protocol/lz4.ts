/** A match needs four equal bytes, and the format ends every block with literals. */
const MIN_MATCH = 4,
  LAST_LITERALS = 5,
  MATCH_LIMIT = 12,
  MAX_OFFSET = 65_535,
  HASH_BITS = 14;

/**
 * Compress to a single LZ4 block, the form Simple Log Service takes log data in.
 * The block carries no size, so the caller sends the raw size beside it.
 */
export function lz4Block(input: Uint8Array): Uint8Array {
  const size = input.length;
  const out = new Uint8Array(size + Math.ceil(size / 255) + 16);
  const view = new DataView(input.buffer, input.byteOffset, size);
  const seen = new Int32Array(1 << HASH_BITS).fill(-1);
  let end = 0,
    anchor = 0;
  /** What does not fit in the four bits of the token follows it in steps of 255. */
  const extend = (length: number) => {
    let rest = length - 15;
    for (; rest >= 255; rest -= 255) out[end++] = 255;
    out[end++] = rest;
  };
  /** Write the bytes since the last match, and a match unless they end the block. */
  const sequence = (until: number, offset?: number, length = MIN_MATCH) => {
    const literals = until - anchor,
      extra = length - MIN_MATCH;
    out[end++] = (Math.min(literals, 15) << 4) | (offset === undefined ? 0 : Math.min(extra, 15));
    if (literals >= 15) extend(literals);
    out.set(input.subarray(anchor, until), end);
    end += literals;
    if (offset === undefined) return;
    out[end++] = offset & 255;
    out[end++] = offset >> 8;
    if (extra >= 15) extend(extra);
  };
  for (let i = 0; i <= size - MATCH_LIMIT; i++) {
    const word = view.getUint32(i, true);
    const slot = Math.imul(word, 2_654_435_761) >>> (32 - HASH_BITS);
    const start = seen[slot];
    seen[slot] = i;
    if (start < 0 || i - start > MAX_OFFSET || view.getUint32(start, true) !== word) continue;
    let length = MIN_MATCH;
    while (i + length < size - LAST_LITERALS && input[start + length] === input[i + length])
      length++;
    sequence(i, i - start, length);
    anchor = i + length;
    i = anchor - 1;
  }
  sequence(size);
  return out.slice(0, end);
}

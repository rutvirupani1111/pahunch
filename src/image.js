// Removes location and other hidden data from uploaded photos before they are stored, for JPEG, PNG
// and WebP. Phones already re-encode photos before upload; this is the server-side guarantee for any
// file that did not go through the app. A file whose structure we cannot follow is refused (null),
// never stored as it came.

function concat(parts) {
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// JPEG: drops APP1..APP15 (EXIF, XMP, maker notes, ICC) and COM blocks. APP0 (JFIF) and the image stay.
function cleanJpeg(b) {
  if (!(b[0] === 0xff && b[1] === 0xd8)) return null;
  const parts = [b.subarray(0, 2)];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++; // fill bytes before a marker are allowed
    if (i >= b.length) return null;
    const marker = b[i];
    const start = i - 1;
    i++;
    if (marker === 0xd9) { parts.push(b.subarray(start, i)); return concat(parts); }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(b.subarray(start, i)); continue; }
    if (i + 2 > b.length) return null;
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) return null;
    if (marker === 0xda) { parts.push(b.subarray(start)); return concat(parts); } // the scan runs to the end
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!drop) parts.push(b.subarray(start, i + len));
    i += len;
  }
  return null;
}

// PNG: keeps only the chunks needed to draw the image. eXIf, tEXt, iTXt, zTXt, tIME and unknown
// chunks are dropped. Every kept chunk keeps its own checksum, so nothing is re-encoded.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
function cleanPng(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let k = 0; k < 8; k++) if (b[k] !== sig[k]) return null;
  const parts = [b.subarray(0, 8)];
  let i = 8;
  let ended = false;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (!/^[A-Za-z]{4}$/.test(type) || i + 12 + len > b.length) return null;
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, i + 12 + len));
    i += 12 + len;
    if (type === 'IEND') { ended = true; break; }
  }
  return ended ? concat(parts) : null;
}

// WebP: drops the EXIF and XMP chunks, clears their flags in VP8X and fixes the RIFF size.
function cleanWebp(b) {
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const parts = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const fourcc = tag(i);
    const size = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | ((b[i + 7] << 24) >>> 0);
    const padded = size + (size & 1);
    if (i + 8 + size > b.length) return null;
    const end = Math.min(b.length, i + 8 + padded);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const chunk = b.slice(i, end);
      if (fourcc === 'VP8X' && chunk.length > 8) chunk[8] &= ~(0x08 | 0x04);
      parts.push(chunk);
    }
    i = end;
  }
  if (!parts.length) return null;
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12), 0);
  out.set(body, 12);
  const riff = out.length - 8;
  out[4] = riff & 0xff; out[5] = (riff >> 8) & 0xff; out[6] = (riff >> 16) & 0xff; out[7] = (riff >>> 24) & 0xff;
  return out;
}

export function cleanImage(bytes, mime) {
  try {
    if (mime === 'image/jpeg') return cleanJpeg(bytes);
    if (mime === 'image/png') return cleanPng(bytes);
    if (mime === 'image/webp') return cleanWebp(bytes);
  } catch { /* fall through */ }
  return null;
}

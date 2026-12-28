// Removes location and other hidden data from uploaded photos before they are stored, for JPEG, PNG
// and WebP. Phones already re-encode photos before upload; this is the server-side guarantee for any
// file that did not go through the app. A file whose structure we cannot follow is refused (null),
// never stored as it came. Only the bytes that draw the image are kept: anything after the end of the
// image (where some phones append a second picture with its own location data) is dropped too.

// A photo the app sends is at most 1280 px on its longest side. Anything far larger than a phone camera
// makes is refused, so a small file that claims a huge size cannot freeze the phones that open it.
const MAX_SIDE = 8192;
const MAX_PIXELS = 25000000;
const sizeOk = (w, h) => w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS;

function concat(parts) {
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// JPEG: drops APP1..APP15 (EXIF, XMP, MPF, maker notes, ICC) and COM blocks, also between the scans of a
// progressive photo, and stops at the end-of-image marker. APP0 (JFIF), tables, frame and scans stay.
function cleanJpeg(b) {
  if (!(b[0] === 0xff && b[1] === 0xd8)) return null;
  const parts = [b.subarray(0, 2)];
  let i = 2;
  let sized = false;
  let scanned = false;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++; // fill bytes before a marker are allowed
    if (i >= b.length) return null;
    const marker = b[i];
    const start = i - 1;
    i++;
    if (marker === 0xd9) {
      if (!sized || !scanned) return null;
      parts.push(b.subarray(start, i));
      return concat(parts); // whatever follows the end of the image is not kept
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(b.subarray(start, i)); continue; }
    if (i + 2 > b.length) return null;
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) return null;
    // Start of frame (C0..CF except DHT C4, JPG C8 and DAC CC) carries the picture's size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (len < 7) return null;
      const h = (b[i + 3] << 8) | b[i + 4];
      const w = (b[i + 5] << 8) | b[i + 6];
      if (!sizeOk(w, h)) return null;
      sized = true;
    }
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!drop) parts.push(b.subarray(start, i + len));
    i += len;
    if (marker === 0xda) {
      // Compressed image data runs until the next real marker. In it, FF 00 is a data byte and
      // FF D0..D7 are restart markers.
      if (!sized) return null;
      scanned = true;
      const from = i;
      while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const next = b[i + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { i += 2; continue; }
        if (next === 0xff) { i++; continue; }
        break;
      }
      if (i >= b.length) return null; // cut off before the end of the image
      parts.push(b.subarray(from, i));
    }
  }
  return null;
}

// PNG: keeps only the chunks needed to draw the image. eXIf, tEXt, iTXt, zTXt, tIME and unknown
// chunks are dropped, and so is anything after IEND. Every kept chunk keeps its own checksum, so
// nothing is re-encoded.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
function cleanPng(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let k = 0; k < 8; k++) if (b[k] !== sig[k]) return null;
  const parts = [b.subarray(0, 8)];
  let i = 8;
  let ended = false;
  let first = true;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (!/^[A-Za-z]{4}$/.test(type) || i + 12 + len > b.length) return null;
    if (first) {
      if (type !== 'IHDR' || len !== 13) return null;
      const w = ((b[i + 8] << 24) >>> 0) + (b[i + 9] << 16) + (b[i + 10] << 8) + b[i + 11];
      const h = ((b[i + 12] << 24) >>> 0) + (b[i + 13] << 16) + (b[i + 14] << 8) + b[i + 15];
      if (!sizeOk(w, h)) return null;
      first = false;
    }
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, i + 12 + len));
    i += 12 + len;
    if (type === 'IEND') { ended = true; break; }
  }
  return ended ? concat(parts) : null;
}

// WebP: keeps only the chunks that draw the image, inside the declared RIFF size. EXIF, XMP and any
// unknown chunk are dropped, their flags are cleared in VP8X and the RIFF size is fixed.
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
function cleanWebp(b) {
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const u32 = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | ((b[o + 3] << 24) >>> 0)) >>> 0;
  if (b.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const end = Math.min(b.length, 8 + u32(4));
  const parts = [];
  let i = 12;
  let w = 0;
  let h = 0;
  let image = false;
  while (i + 8 <= end) {
    const fourcc = tag(i);
    const size = u32(i + 4);
    if (i + 8 + size > end) return null;
    const next = Math.min(end, i + 8 + size + (size & 1));
    const d = i + 8;
    if (fourcc === 'VP8X') {
      if (size < 10) return null;
      w = Math.max(w, 1 + (b[d + 4] | (b[d + 5] << 8) | (b[d + 6] << 16)));
      h = Math.max(h, 1 + (b[d + 7] | (b[d + 8] << 8) | (b[d + 9] << 16)));
    } else if (fourcc === 'VP8 ') {
      if (size < 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
      w = Math.max(w, (b[d + 6] | (b[d + 7] << 8)) & 0x3fff);
      h = Math.max(h, (b[d + 8] | (b[d + 9] << 8)) & 0x3fff);
      image = true;
    } else if (fourcc === 'VP8L') {
      if (size < 5 || b[d] !== 0x2f) return null;
      const bits = u32(d + 1);
      w = Math.max(w, (bits & 0x3fff) + 1);
      h = Math.max(h, ((bits >>> 14) & 0x3fff) + 1);
      image = true;
    } else if (fourcc === 'ANMF') {
      image = true;
    }
    if (WEBP_KEEP.has(fourcc)) {
      const chunk = b.slice(i, next);
      if (fourcc === 'VP8X') chunk[8] &= ~(0x08 | 0x04);
      parts.push(chunk);
    }
    i = next;
  }
  if (!image || !sizeOk(w, h)) return null;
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

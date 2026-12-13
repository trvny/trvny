// Explicit bytes only. No arbitrary URL fetch; caller strips metadata before upload.
export const MAX_IMAGE_BYTES = 2_000_000;
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
function matches(bytes, values, offset = 0) {
  return values.every((value, i) => bytes[offset + i] === value);
}
export function prepareImage(input) {
  if (!input || typeof input !== 'object' || !TYPES.has(input.mimeType) ||
      !(input.bytes instanceof Uint8Array) || input.bytes.length < 12 ||
      input.bytes.length > MAX_IMAGE_BYTES || typeof input.alt !== 'string' ||
      !input.alt.trim() || Array.from(input.alt).length > 1000) throw new Error('invalid_image');
  const { bytes, mimeType } = input;
  const valid = mimeType === 'image/png' ? matches(bytes, PNG) :
    mimeType === 'image/jpeg' ? matches(bytes, [255, 216, 255]) :
      matches(bytes, [82, 73, 70, 70]) && matches(bytes, [87, 69, 66, 80], 8);
  if (!valid) throw new Error('image_format_mismatch');
  return { mimeType, bytes: new Uint8Array(bytes), alt: input.alt.trim().normalize('NFC') };
}

export async function imageDigest(input) {
  const { bytes } = prepareImage(input);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
}

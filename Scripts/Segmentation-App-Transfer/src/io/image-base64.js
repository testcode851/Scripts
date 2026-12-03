export function rawBase64(bytes) {
  const parts = [];
  // Full chunks contain a multiple of three bytes so only the final chunk can add Base64 padding.
  for (let start = 0; start < bytes.length; start += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))));
  }
  return parts.join("");
}

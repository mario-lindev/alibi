export function clamp(value, low, high) {
  return Math.min(Math.max(value, low), high);
}

export function pad(text, width) {
  return text.padStart(width, " ");
}

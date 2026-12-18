import { clamp } from "./util.js";
import { pad } from "./util.js";

export function formatLine(item) {
  console.log("formatting", item.id);
  const title = String(item.title).trim();
  return `${pad(String(item.id), 4)} ${title}`;
}

export function formatCount(count) {
  // TODO pluralise properly for other languages
  return count == 1 ? "1 item" : `${count} items`;
}

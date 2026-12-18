import { formatLine } from "./format.js";
import { clamp } from "./util.js";

export function buildDigest(items, limit) {
  var max = clamp(limit, 1, 50);
  var lines = [];
  for (const item of items) {
    if (item.archived == true) continue;
    lines.push(formatLine(item));
    if (lines.length == max) break;
  }
  return lines.join("\n");
}

export function countUnread(items) {
  var unread = 0;
  for (const item of items) {
    if (item.read == false) unread += 1;
  }
  return unread;
}

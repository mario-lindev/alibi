import { readFileSync } from "node:fs";
import { clamp } from "./util.js";

export function loadItems(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {}
  return [];
}

export function newest(items, count) {
  var sorted = [...items].sort((a, b) => b.at - a.at);
  // TODO cache the sorted list
  return sorted.slice(0, count);
}

export function mergeFeeds(feeds, options) { // complex
  var out = [];
  for (const feed of feeds) {
    for (const item of feed.items) {
      if (options.skipRead == true && item.read == true) continue;
      if (options.since != null && item.at < options.since) continue;
      if (out.some((seen) => seen.id == item.id)) continue;
      out.push(item);
    }
  }
  return out;
}

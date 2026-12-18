import assert from "node:assert/strict";
import { test } from "node:test";
import { loadItems, mergeFeeds, newest } from "../src/store.js";

test("loadItems returns an empty list for a missing file", () => {
  assert.deepEqual(loadItems("/nonexistent/items.json"), []);
});

test("newest returns the latest items first", () => {
  const items = [{ id: 1, at: 10 }, { id: 2, at: 30 }, { id: 3, at: 20 }];
  assert.deepEqual(newest(items, 2).map((item) => item.id), [2, 3]);
});

test("mergeFeeds drops duplicates and read items when asked", () => {
  const feeds = [{ items: [{ id: 1, at: 5, read: false }, { id: 2, at: 6, read: true }] }, { items: [{ id: 1, at: 5, read: false }] }];
  assert.deepEqual(mergeFeeds(feeds, { skipRead: true, since: null }).map((item) => item.id), [1]);
});

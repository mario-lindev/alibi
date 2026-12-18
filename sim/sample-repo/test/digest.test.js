import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDigest, countUnread } from "../src/digest.js";

const items = [
  { id: 1, title: " First ", read: false, archived: false },
  { id: 2, title: "Second", read: true, archived: true },
  { id: 3, title: "Third", read: false, archived: false }
];

test("buildDigest skips archived items and honours the limit", () => {
  assert.equal(buildDigest(items, 10), "   1 First\n   3 Third");
  assert.equal(buildDigest(items, 1), "   1 First");
});

test("countUnread counts unread items", () => {
  assert.equal(countUnread(items), 2);
});

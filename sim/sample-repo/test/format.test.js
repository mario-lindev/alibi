import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCount, formatLine } from "../src/format.js";

test("formatLine pads the id and trims the title", () => {
  assert.equal(formatLine({ id: 7, title: " Hello " }), "   7 Hello");
});

test("formatCount handles one and many", () => {
  assert.equal(formatCount(1), "1 item");
  assert.equal(formatCount(3), "3 items");
});

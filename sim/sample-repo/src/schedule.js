import { clamp } from "./util.js";

export function nextRun(now, hour) {
  var next = new Date(now);
  next.setHours(clamp(hour, 0, 23), 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  console.log("next run at", next.toISOString());
  return next;
}

export function isQuietHour(hour) {
  return hour == 0 || hour < 6;
}

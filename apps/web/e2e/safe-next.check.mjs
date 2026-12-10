// Sign-in redirect guard (audit 2026-12-09, S2). Run: node --experimental-strip-types e2e/safe-next.check.mjs
import { safeNext } from "../lib/safe-next.ts";
const o = "https://nba.example";
const cases = [["/games?date=2026-12-10#x", "/games?date=2026-12-10#x"], ["/", "/"], [null, "/"], ["", "/"], ["games", "/"],
  ["//evil.example", "/"], ["/\\evil.example", "/"], ["/\\/evil.example", "/"], ["/\t/evil.example", "/"], ["/\n/evil.example", "/"],
  ["https://evil.example/", "/"], ["/login", "/"], ["/login?next=/x", "/"], ["/login/x", "/"], ["/loginx", "/loginx"],
  ["/players/9001", "/players/9001"], ["/%5Cevil.example", "/%5Cevil.example"], ["/a/../../b", "/b"]];
let bad = 0;
for (const [i, want] of cases) { const got = safeNext(i, o); if (got !== want) { bad++; console.log("FAIL", JSON.stringify(i), got, want); } }
console.log(bad ? `${bad} failed` : `safeNext: ${cases.length} cases passed`);
process.exit(bad ? 1 : 0);

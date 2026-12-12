// e2e fake of gh (DULL_GH, through the wrapper the "integrations" group writes; ../cases.ts). Never the real one. State in
// $FAKE_INTEGRATION_DIR, every call logged to gh-calls (its arguments joined by spaces):
// `api repos/<owner>/<name>/branches/<b> --jq .commit.sha` prints a sha when "branches" has the line "<owner>/<name> <b>",
// else gh's 404.
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_INTEGRATION_DIR;
if (!dir) {
  process.stderr.write("FAKE_INTEGRATION_DIR is not set\n");
  process.exit(1);
}
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "gh-calls"), `${args.join(" ")}\n`);
const m = args[0] === "api" ? /^repos\/([^/]+\/[^/]+)\/branches\/(.+)$/.exec(args[1] ?? "") : null;
const list = path.join(dir, "branches");
const branches = fs.existsSync(list) ? fs.readFileSync(list, "utf8").split("\n").map((l) => l.trim()) : [];
if (m && branches.includes(`${m[1]} ${decodeURIComponent(m[2])}`)) {
  process.stdout.write("0123456789abcdef0123456789abcdef01234567\n");
  process.exit(0);
}
process.stderr.write("gh: Not Found (HTTP 404)\n");
process.exit(1);

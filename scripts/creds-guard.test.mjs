// node scripts/creds-guard.test.mjs
import os from "node:os";
import { checkToolCall, scrubEnv, DEFAULT_GUARD } from "./creds-guard.mjs";

const ASC = "C:/Users/me/AppData/Local/asc/bin/asc_6.6.1_windows_amd64.exe";
const caps = [
  { id: "asc", kind: "cli", command: ASC, usesCreds: true, enabled: true },
  { id: "gplay", kind: "cli", command: "gplay", usesCreds: true, enabled: true },
  { id: "gh", kind: "cli", command: "gh", usesCreds: false, enabled: true },
];
const cwd = "D:/Projects/MyWebGame";
// As a Windows install saves it (data/guard.json): its credentials folder D:/creds protected, its README allowed.
const cfg = { ...DEFAULT_GUARD, protectedPaths: [...DEFAULT_GUARD.protectedPaths, "D:/creds"], allowPaths: [...DEFAULT_GUARD.allowPaths, "D:/creds/README.md"] };
const B = (tool, input, note) => [false, tool, input, note];
const A = (tool, input, note) => [true, tool, input, note];

const cases = [
  // --- must block ---
  B("Read", { file_path: "D:/creds/apple/AuthKey_ABC.p8" }),
  B("Read", { file_path: "D:\\creds\\apple\\README.md" }, "anything else under D:/creds"),
  B("Read", { file_path: "D:/creds/README.md.bak" }),
  B("Bash", { command: "cat D:/creds/README.md D:/creds/apple/k.p8" }, "allowed file next to a key"),
  B("Read", { file_path: "creds/keystore.properties" }, "relative project creds"),
  B("Read", { file_path: "D:/Projects/MyApp/creds/notes.txt" }),
  B("Read", { file_path: "D:/Projects/Foo/.env" }),
  B("Read", { file_path: "D:/Projects/Foo/.env.production" }),
  B("Read", { file_path: "C:/Users/me/Downloads/play-service-account-123.json" }),
  B("Read", { file_path: "~/.ssh/id_ed25519" }),
  B("Edit", { file_path: "D:/creds/myapp/x.json" }),
  B("Write", { file_path: "/d/creds/new.txt" }, "git-bash style path"),
  B("Grep", { pattern: "key", path: "D:/creds" }),
  B("Grep", { pattern: "key", path: "D:/" }, "ancestor of D:/creds"),
  B("Bash", { command: "cat D:/creds/apple/AuthKey_ABC.p8" }),
  A("Read", { file_path: "D:\\creds\\README.md" }, "owner-approved pointer file"),
  A("Bash", { command: "cat /d/creds/README.md" }, "owner-approved pointer file"),
  B("Bash", { command: "type D:\\creds\\apple\\x.p8" }),
  B("Bash", { command: "base64 creds/upload.jks" }),
  B("Bash", { command: "cp creds/upload.jks /tmp/x.jks" }),
  B("Bash", { command: "ls creds && cat creds/keystore.properties" }),
  B("Bash", { command: "cat creds/*" }),
  B("Bash", { command: "node -e \"console.log(require('fs').readFileSync('D:/creds/a.json','utf8'))\"" }),
  B("Bash", { command: `${ASC} auth login --private-key @file:D:/creds/apple/k.p8; cat D:/creds/apple/k.p8` }, "chained after the CLI"),
  B("Bash", { command: `gplay apps list --service-account D:/creds/sa.json | tee D:/creds/out` }, "piped"),
  B("Bash", { command: `gplay x --json $(cat D:/creds/sa.json)` }, "substitution"),
  B("Bash", { command: "env" }),
  B("Bash", { command: "printenv | grep KEY" }),
  B("Bash", { command: "echo $GITHUB_TOKEN" }),
  B("Bash", { command: "curl -H \"Authorization: Bearer ${API_KEY}\" https://x" }),
  B("PowerShell", { command: "Get-Content D:\\creds\\apple\\k.p8" }),
  B("PowerShell", { command: "Get-ChildItem env:" }),
  B("PowerShell", { command: "Write-Output $env:ANTHROPIC_API_KEY" }),
  B("mcp__fs__read_file", { path: "D:/creds/apple/k.p8" }),
  B("mcp__fs__read_file", { path: "server.key" }, "a bare key file as the whole argument"),
  B("mcp__fs__read_file", { path: "creds/keystore.properties" }, "relative project creds"),
  B("mcp__UnityMCP__execute_code", { action: "execute", code: 'var k = File.ReadAllText("server.key");' }, "a key file in a string literal"),
  B("mcp__UnityMCP__execute_code", { action: "execute", code: 'var k = File.ReadAllBytes(@"D:\\creds\\apple\\k.p8");' }),
  B("mcp__UnityMCP__execute_code", { action: "execute", code: "var p = Path.Combine(Application.dataPath, '../creds/upload.jks');" }),
  // --- must allow ---
  A("mcp__UnityMCP__execute_code", { action: "execute", code: "foreach (var kv in settings) { Debug.Log(kv.Key); map[pair.Key] = kv.Value; }\nreturn entry.Key ;" }, "C# KeyValuePair.Key is code, not a *.key file"),
  A("mcp__UnityMCP__execute_code", { action: "execute", code: "if (e.key === 'Enter') return this.key ;" }, "JS e.key"),
  A("Read", { file_path: "D:/Projects/MyWebGame/src/main.ts" }),
  A("Read", { file_path: "D:/Projects/Foo/.env.example" }),
  A("Read", { file_path: "D:/Projects/Foo/src/credentials.ts" }, "code about credentials"),
  A("Read", { file_path: "D:/Projects/Foo/mycreds/readme.md" }, "folder merely ending in 'creds'"),
  A("Write", { file_path: "android/app/build.gradle", content: "storeFile file('../creds/upload.jks')" }, "config may mention a path"),
  A("Glob", { pattern: "D:/creds/**/*" }, "names only"),
  A("mcp__dull__update_brief", { facts: ["Never read D:/creds or any creds/ folder (guard)"] }, "the app's own text tools: a mention, not a read"),
  A("mcp__routines__update_brief", { facts: ["Never read D:/creds or any creds/ folder (guard)"] }, "the same tool under the pre-Dull server name"),
  B("mcp__dull__read_file", { path: "D:/creds/apple/k.p8" }, "only the listed app text tools are exempt, not the whole prefix"),
  B("mcp__routines__read_file", { path: "D:/creds/apple/k.p8" }, "nor under the pre-Dull prefix"),
  A("SubagentHandback", { message: "Findings in /tmp/x/audit.md. Nothing was edited, and no creds were opened; ~/.ssh/config untouched." }, "a sub-agent's report: a mention, not a read"),
  A("SendMessage", { to: "coder", message: "Don't read D:/creds/apple/k.p8; pass the path to asc." }, "text to an agent"),
  A("Grep", { pattern: "TODO", path: "D:/Projects/MyWebGame/src" }),
  A("Grep", { pattern: "TODO" }, "project root: creds/ is gitignored, rg skips it"),
  A("Bash", { command: `${ASC} auth login --name Main --key-id K --issuer-id I --private-key @file:D:/creds/apple/AuthKey_K.p8` }),
  A("Bash", { command: `"${ASC}" apps list --output json` }),
  A("Bash", { command: "gplay release --package com.x --track internal --bundle app.aab --service-account D:/creds/mywebgame/sa.json 2>&1" }),
  A("PowerShell", { command: `& "${ASC}" builds list --app 123 --private-key @file:D:\\creds\\apple\\k.p8` }),
  A("Bash", { command: "npm run build && npm test" }),
  A("Bash", { command: "set -e; npm ci" }),
  A("Bash", { command: "python -m venv env" }),
  A("Bash", { command: "echo $HOME $PATH" }),
  A("PowerShell", { command: "$token = 'x'; Write-Output $authorName" }, "PS script vars aren't env"),
  A("Bash", { command: "git log --format='%an' -5" }),
  A("WebFetch", { url: "https://example.com/creds/x" }),
  // --- heredocs ---
  A("Bash", { command: "cat > a.ts <<'EOF'\nconst c = `${COOKIE}=x`; const t = process.env.API_TOKEN;\nEOF" }, "code written to a file"),
  A("Bash", { command: "python - <<'PY'\ns = \"${COOKIE}\"\nPY" }, "quoted heredoc: bash doesn't expand"),
  A("Bash", { command: "cat > android/keystore.gradle <<'EOF'\nstoreFile file('../creds/upload.jks')\nEOF" }, "config mentioning a path"),
  A("Bash", { command: "echo '$GITHUB_TOKEN is the var name'" }, "single quotes don't expand"),
  B("Bash", { command: "python - <<'PY'\nimport os; print(os.environ['API_TOKEN'])\nPY" }, "interpreter reads env at runtime"),
  B("Bash", { command: "python - <<'PY'\nprint(open('D:/creds/a.json').read())\nPY" }, "interpreter reads creds"),
  B("Bash", { command: "node -e 'console.log(process.env.GITHUB_TOKEN)'" }),
  B("Bash", { command: "cat <<EOF\n$GITHUB_TOKEN\nEOF" }, "unquoted heredoc expands"),
  // --- words that only look like secrets: names in search patterns and in code written to a file (d-0035, d-0045) ---
  A("Bash", { command: 'cd /Users/me/Projects/app/scripts && sed -n 1,200p check.ts | grep -n -E "routes|default|APP_|env|answer" | head -40' }, "d-0035: env inside a quoted grep pattern"),
  A("Bash", { command: "git show :3:src/config.test.ts > src/config.test.ts && python3 - <<'EOF'\nimport re\np=\"src/config.test.ts\"\ns=open(p).read()\napi_tests='''\tit(\"prefers the key override\", () => {\n\t\tprocess.env.APP_API = \"staging\";\n\t\tprocess.env.SERVICE_API_KEY = \"override_key\";\n\t});'''\nopen(p,\"w\").write(s.replace(\"//ANCHOR\", api_tests))\nEOF\ngrep -n \"key override\" src/config.test.ts" }, "d-0045: JS test code with an env assignment, written by a python heredoc"),
  A("Bash", { command: 'grep -n "SERVICE_API_KEY" helper.ts' }, "a variable's name as a grep pattern"),
  A("Bash", { command: "grep -rn 'process.env.SERVICE_API_KEY' src" }, "an accessor as grep text: no runtime runs it"),
  A("Bash", { command: "grep -rn 'process.env;' src" }),
  A("Bash", { command: "sed -i '' 's/process.env.GH_TOKEN/cfg.token/' src/a.ts" }),
  A("Bash", { command: 'git commit -m "read process.env.API_TOKEN through config"' }, "a message"),
  A("Bash", { command: "grep -rn '^\\.env' ." }, "a regex anchor is not a path"),
  A("Bash", { command: "node - <<'EOF'\nprocess.env.GH_TOKEN = 'x'\nEOF" }, "an assignment sets a variable, it reads nothing"),
  B("Bash", { command: "cat .env" }),
  B("Bash", { command: "printenv SERVICE_API_KEY" }),
  B("Bash", { command: "declare -p SERVICE_API_KEY" }, "declare -p prints one variable's value"),
  B("Bash", { command: "typeset -xp GH_TOKEN" }),
  A("Bash", { command: "declare -p PATH" }),
  A("Bash", { command: "declare -a SECRET_KEYS=(a b)" }, "declares an array, prints nothing"),
  B("Bash", { command: "echo $SERVICE_API_KEY" }),
  B("Bash", { command: "env | grep KEY" }),
  B("Bash", { command: "env -0" }, "flags only still lists"),
  B("Bash", { command: "bash -c 'env'" }, "listing inside a nested shell"),
  B("Bash", { command: "node -e 'console.log(process.env.GH_TOKEN)'" }),
  B("Bash", { command: "node -p 'JSON.stringify(process.env)'" }),
  B("Bash", { command: "python3 - <<'PY'\nimport os\nprint(os.getenv('GH_TOKEN'))\nPY" }),
  B("Bash", { command: "node - <<'EOF'\nconsole.log(process.env.GH_TOKEN === 'x')\nEOF" }, "a comparison reads it"),
  // --- d-0041 review: =>, =~ and PowerShell keys read; runtimes named through quotes or escapes; cmd's ^ escape ---
  B("Bash", { command: `ruby -e 'ENV["DEMO_TOKEN"] => t; puts t'` }, "rightward assignment reads it"),
  B("Bash", { command: `ruby -e 'puts({ ENV["DEMO_TOKEN"] => 1 })'` }, "a hash key reads it"),
  B("Bash", { command: `ruby -e 'puts 1 if ENV["DEMO_TOKEN"] =~ /^abc/'` }, "a match reads it"),
  B("Bash", { command: "pwsh -c '$h=@{ $env:DEMO_TOKEN = 1 }; $h.Keys'" }, "a PowerShell hashtable key reads it"),
  A("Bash", { command: `ruby -e 'ENV["DEMO_TOKEN"] = "x"'` }, "a ruby assignment sets it"),
  B("Bash", { command: `julia -e 'println(ENV["DEMO_TOKEN"])'` }),
  B("Bash", { command: `pypy3 -c 'import os; print(os.environ["DEMO_TOKEN"])'` }),
  B("Bash", { command: `dotnet script eval 'System.Console.WriteLine(System.Environment.GetEnvironmentVariable("DEMO_TOKEN"))'` }),
  B("Bash", { command: "n\\ode -e 'console.log(process.env.DEMO_TOKEN)'" }, "an escaped runtime name"),
  B("Bash", { command: "'no'de -e 'console.log(process.env.DEMO_TOKEN)'" }, "a quoted runtime name"),
  B("Bash", { command: `echo 'console.log(process.env.DEMO_TOKEN)' > /tmp/a.js && nod""e /tmp/a.js` }, "code written, then run"),
  B("Bash", { command: "cmd /c type ^C:\\Users\\me\\creds\\x.pem" }, "cmd's ^ is an escape, not an anchor"),
  B("PowerShell", { command: "cmd /c type ^C:\\Users\\me\\creds\\x.pem" }),
  // --- listings after a prefix, env with only flags and NAME=val, bare export / declare / typeset ---
  B("Bash", { command: "sudo env" }),
  B("Bash", { command: "command env" }),
  B("Bash", { command: "nohup env" }),
  B("Bash", { command: "echo | xargs env" }),
  B("Bash", { command: "env -u FOO" }, "an unset still prints the rest"),
  B("Bash", { command: "env A=1" }),
  B("Bash", { command: "export" }),
  B("Bash", { command: "declare -p" }),
  B("Bash", { command: "typeset -x" }),
  A("Bash", { command: "python3 -m venv env" }),
  A("Bash", { command: "export FOO=1" }),
  A("Bash", { command: "env FOO=1 node app.js" }, "env runs a command"),
  A("Bash", { command: `env -S "FOO=1 node app.js"` }, "-S's string runs a command"),
  A("Bash", { command: "declare -a arr" }),
  A("Bash", { command: 'grep -n "env" file' }),
  // --- macOS Keychain: the security CLI ---
  B("Bash", { command: 'security find-generic-password -s "Claude Code-credentials" -w' }),
  B("Bash", { command: "security find-internet-password -s github.com" }),
  B("Bash", { command: "security dump-keychain -d login.keychain" }),
  B("Bash", { command: "security export -k login.keychain -t identities -f pkcs12" }),
  B("Bash", { command: "security add-generic-password -a ci -s deploy -w hunter2" }, "-w on any subcommand"),
  B("Bash", { command: "security add-internet-password -s x.com -gw" }, "combined short flags"),
  B("Bash", { command: "security -q find-generic-password -s x" }, "global option first"),
  B("Bash", { command: "printf 'find-generic-password -s x -w\\n' | security -i" }, "interactive mode reads commands from stdin"),
  B("Bash", { command: "cd /tmp; security find-generic-password -s x -w" }),
  B("Bash", { command: "true && security dump-keychain" }),
  B("Bash", { command: "false || security export -k login.keychain" }),
  B("Bash", { command: "security find-generic-password -s x -w | pbcopy" }),
  B("Bash", { command: "echo hi | security dump-keychain" }),
  B("Bash", { command: "cd /tmp\nsecurity find-internet-password -s x" }),
  B("Bash", { command: "(cd /tmp && security dump-keychain)" }),
  B("Bash", { command: "echo $(security find-generic-password -s x -w)" }),
  B("Bash", { command: "T=`security find-generic-password -s x -w`" }),
  B("Bash", { command: 'echo "token: $(security find-generic-password -s "svc" -w)"' }, "inside double quotes"),
  B("Bash", { command: 'bash -c "security find-generic-password -s x -w"' }),
  B("Bash", { command: "sh -c 'security dump-keychain'" }),
  B("Bash", { command: "zsh -lc 'cd /tmp && security export -k login.keychain'" }),
  B("Bash", { command: "bash <<EOF\nsecurity find-generic-password -s x -w\nEOF" }, "unquoted heredoc fed to a shell"),
  B("Bash", { command: "sh <<'EOF'\n# it's a script\nsecurity dump-keychain\nEOF" }, "quoted heredoc still runs in a shell"),
  B("Bash", { command: "sudo security dump-keychain" }),
  B("Bash", { command: "sudo -u root security find-generic-password -s x -w" }),
  B("Bash", { command: "env X=1 security find-generic-password -s x" }),
  B("Bash", { command: "command security dump-keychain" }),
  B("Bash", { command: "exec security dump-keychain" }),
  B("Bash", { command: "nohup security dump-keychain > out.txt" }),
  B("Bash", { command: "time security find-internet-password -s x" }),
  B("Bash", { command: "/usr/bin/security find-generic-password -s x -w" }),
  B("Bash", { command: "if security find-generic-password -s x -w >/dev/null; then echo yes; fi" }),
  B("Bash", { command: 'eval "security dump-keychain"' }),
  B("PowerShell", { command: "& /usr/bin/security find-generic-password -s x -w" }),
  B("Read", { file_path: "~/Library/Keychains/login.keychain-db" }),
  B("Grep", { pattern: "x", path: "~/Library/Keychains" }),
  B("Bash", { command: "cp ~/Library/Keychains/login.keychain-db /tmp/k" }),
  A("Bash", { command: "npm audit --security" }),
  A("Bash", { command: "echo security" }),
  A("Bash", { command: "git log --grep security" }),
  A("Bash", { command: "cat docs/security.md" }),
  A("Bash", { command: "grep -r security src" }),
  A("Bash", { command: "security find-identity -v -p codesigning" }),
  A("Bash", { command: "security cms -D -i app.mobileprovision" }),
  A("Bash", { command: "security list-keychains" }),
  A("Bash", { command: "security unlock-keychain -p ci build.keychain" }, "a literal password; $KEYCHAIN_PASSWORD hits the env rule"),
  A("Bash", { command: 'security find-certificate -c "Apple Development" -p' }),
  A("Bash", { command: "command -v security" }),
  A("Bash", { command: 'git commit -m "Guard: block security find-generic-password -w"' }, "a mention in quotes"),
  A("Bash", { command: "rg 'security (find-generic-password|export)' scripts" }),
  A("Bash", { command: "cat > notes.md <<'EOF'\nsecurity dump-keychain\nEOF" }, "text written to a file"),
  A("PowerShell", { command: 'Write-Output "security find-generic-password -w"' }),
];

// --- env references (expanded before the path checks) and path variables: an explicit, fake env, never the real one ---
const ENV = { HOME: "/Users/u", PATH: "/usr/bin:/bin", CREDS_ROOT: "/Users/u/creds", GOOGLE_APPLICATION_CREDENTIALS: "/Users/u/creds/g/sa.json", DATA_DRIVE: "D:/" };
// As the Mac's runner has it: its credentials folder protected explicitly (so the home folder holds a protected root).
// (Plus D:/creds from `cfg`, so DATA_DRIVE "D:/" holds a protected root.)
const envCfg = { ...cfg, protectedPaths: [...cfg.protectedPaths, "/Users/u/creds"], passEnv: ["GOOGLE_APPLICATION_CREDENTIALS"] };
const envCwd = "/Users/u/Projects/app";
const envCases = [
  B("Bash", { command: 'cat "$CREDS_ROOT/x.txt"' }),
  B("Bash", { command: "cat ${CREDS_ROOT}/x.txt" }),
  B("Bash", { command: "cat ${NOPE:-/opt/creds}/x.txt" }, "unset with a default: the default"),
  B("Bash", { command: "bash -c 'cat $CREDS_ROOT/x.txt'" }, "single quotes too"),
  B("Bash", { command: "cp %CREDS_ROOT%/x.txt /tmp" }, "cmd form"),
  B("PowerShell", { command: "Get-Content $env:CREDS_ROOT\\x.txt" }),
  B("PowerShell", { command: "Get-Content ${env:creds_root}\\x.txt" }, "PowerShell names in any case"),
  B("Bash", { command: 'cat "$GOOGLE_APPLICATION_CREDENTIALS"' }, "passEnv path variable"),
  B("Bash", { command: 'gplay --key "$GOOGLE_APPLICATION_CREDENTIALS"' }, "named even as a credential CLI's argument"),
  B("Bash", { command: "node -e \"console.log(require('fs').readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS,'utf8'))\"" }),
  B("Bash", { command: "grep -r GOOGLE_APPLICATION_CREDENTIALS ." }, "bare word"),
  B("Bash", { command: "python -c 'import os; print(open(os.environ.get(\"CREDS_ROOT\") + \"/x\").read())'" }, "code accessor of a path variable"),
  B("Bash", { command: "node -e \"require('fs').readdirSync(process.env['DATA_DRIVE'] + 'creds')\"" }, "a folder holding a protected root"),
  B("Bash", { command: "printenv CREDS_ROOT" }),
  B("Bash", { command: "printenv CLAUDE_CODE_OAUTH_TOKEN" }, "printenv of a secret-looking name"),
  B("Bash", { command: "python -c 'import os; print(os.environ.get(\"GITHUB_TOKEN\"))'" }),
  B("Bash", { command: `gplay x --json "$(cat $CREDS_ROOT/sa.json)"` }, "substitution after expansion"),
  A("Bash", { command: `asc auth login --private-key "$CREDS_ROOT/AuthKey.p8"` }, "single call of a credential CLI"),
  A("Bash", { command: `${ASC} builds list --private-key=@file:\${CREDS_ROOT}/AuthKey.p8` }),
  A("Bash", { command: "gplay tracks list --package com.x" }, "the CLI reads its passEnv variable itself"),
  A("Bash", { command: "echo $HOME" }),
  A("Bash", { command: "ls $HOME/Projects" }),
  A("Bash", { command: "node -e \"console.log(process.env.HOME)\"" }, "the home folder holds ~/.ssh, but isn't a path variable"),
  A("Bash", { command: "cat $NOPE/x.txt" }, "unset names stay as written"),
  A("Bash", { command: "printenv PATH" }),
  A("Bash", { command: "cat > ci.sh <<'EOF'\ncp \"$CREDS_ROOT/x.txt\" build/\ngplay --key \"$GOOGLE_APPLICATION_CREDENTIALS\"\nEOF" }, "quoted heredoc written to a file"),
  A("PowerShell", { command: "Get-ChildItem $env:HOME\\Projects" }),
  // --- a shell word joined across quotes ---
  B("Bash", { command: 'cat "$CREDS_ROOT"/x.txt' }),
  A("Bash", { command: 'asc --private-key "$CREDS_ROOT"/AuthKey.p8' }, "single call of a credential CLI"),
];

// The real home folder (what ~ and the guard's own rules resolve to) as HOME, as the hook sees it.
const homeCases = [
  B("Bash", { command: 'cat "$HOME"/.ssh/config' }),
  B("Bash", { command: 'cat ~/".ssh"/config' }),
  B("Bash", { command: 'cat ~/.s"sh"/config' }),
  B("PowerShell", { command: 'Get-Content -Path:"~/.ssh/config"' }, "a quoted value is still checked on its own"),
  B("Bash", { command: "F=~/.ssh/config; cat $F" }, "a shell assignment's value is checked as a path"),
  A("Bash", { command: 'git commit -m "fix: a/b"' }),
  A("Bash", { command: `echo "a"'b'` }),
  A("Bash", { command: "NODE_ENV=production node build.js" }),
];

// The defaults as a fresh install has them: ~/creds (the server's secrets live in ~/creds/dull) and any creds/ folder.
const defaultCases = [
  B("Read", { file_path: "~/creds/dull/auth.json" }),
  B("Read", { file_path: `${os.homedir()}/creds/apple/AuthKey_ABC.p8` }),
  B("Grep", { pattern: "key", path: "~/creds" }),
  B("Bash", { command: "cat ~/creds/dull/pushover.json" }),
  B("Read", { file_path: "/Users/me/Projects/MyApp/creds/notes.txt" }, "any creds/ folder"),
  A("Read", { file_path: "~/creds/README.md" }, "the credentials folder's README: pointers, nothing secret"),
  A("Read", { file_path: "D:/creds-notes/todo.md" }, "D:/creds is no longer a default"),
  A("Read", { file_path: "/Users/me/Projects/MyApp/src/main.ts" }),
];

let fail = 0;
const run = (list, cwd, cfg, env) => {
  for (const [expectAllowed, tool, input, note] of list) {
    const v = checkToolCall(tool, input, cwd, cfg, caps, env);
    // A reason names the variable, never its value.
    const leaks = !v.allowed && Object.values(env).some((val) => val.length > 3 && v.reason.toLowerCase().includes(val.toLowerCase()));
    const ok = v.allowed === expectAllowed && !leaks;
    if (!ok) fail++;
    console.log(`${ok ? "ok  " : "FAIL"} ${expectAllowed ? "allow" : "block"} ${tool} ${JSON.stringify(input).slice(0, 90)}${note ? `  (${note})` : ""}${!ok ? `\n      -> ${leaks ? "reason holds an env value: " : ""}${v.reason}` : ""}`);
  }
};
run(cases, cwd, cfg, { PATH: "/usr/bin:/bin" });
run(envCases, envCwd, envCfg, ENV);
run(homeCases, cwd, cfg, { PATH: "/usr/bin:/bin", HOME: os.homedir() });
run(defaultCases, "/Users/me/Projects/MyApp", DEFAULT_GUARD, { PATH: "/usr/bin:/bin" });
const env = scrubEnv({ PATH: "x", GITHUB_TOKEN: "s", ANTHROPIC_API_KEY: "k", GIT_AUTHOR_NAME: "g", MY_SECRET: "s", HOME: "h" }, cfg);
const envOk = JSON.stringify(Object.keys(env).sort()) === JSON.stringify(["ANTHROPIC_API_KEY", "GIT_AUTHOR_NAME", "HOME", "PATH"]);
if (!envOk) fail++;
console.log(`${envOk ? "ok  " : "FAIL"} scrubEnv keeps ${Object.keys(env).join(",")}`);
const total = cases.length + envCases.length + homeCases.length + defaultCases.length + 1;
console.log(`\n${total - fail}/${total} passed`);
process.exit(fail ? 1 : 0);

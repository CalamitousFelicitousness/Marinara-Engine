// ──────────────────────────────────────────────
// Fork Guard: repo .env in the dev runner and Vite config
// ──────────────────────────────────────────────
//
// Port resolution is upstream's: dev.mjs resolveServerPort and vite.config.ts
// readEnvOrRootEnv read PORT and VITE_PORT from the server's .env. Neither reads
// its other keys, so this fork loads the whole file with process.loadEnvFile in
// both: dev.mjs hands it to the server and Vite it spawns, and vite.config.ts
// loads it above its module-load reads (AUTO_OPEN_BROWSER, VITE_HOST,
// VITE_CACHE_DIR) for a standalone `pnpm dev:client`. Without it,
// AUTO_OPEN_BROWSER=false in .env no longer stops the dev tab opening.
//
// An upstream merge that touches either file can drop the load silently, so
// this guard runs inside `pnpm check` rather than in the slow regression lane.
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_RUNNER = resolve(ROOT, "scripts/dev.mjs");
const VITE_CONFIG = resolve(ROOT, "packages/client/vite.config.ts");

const failures = [];

function read(path) {
  if (!existsSync(path)) {
    failures.push(`Missing ${relative(ROOT, path)}.`);
    return null;
  }
  return readFileSync(path, "utf8");
}

function require_(condition, message) {
  if (!condition) failures.push(message);
}

const devRunner = read(DEV_RUNNER);
if (devRunner) {
  require_(
    devRunner.includes("process.loadEnvFile("),
    "scripts/dev.mjs no longer loads the repo-root .env, so the server and Vite it spawns stop seeing .env keys such as AUTO_OPEN_BROWSER. Restore the loadRepoEnvFile() call.",
  );
  require_(
    devRunner.includes("MARINARA_ENV_FILE"),
    "scripts/dev.mjs stopped honouring MARINARA_ENV_FILE, so it diverges from the server's env-file resolution in config/runtime-config.ts.",
  );
}

const viteConfig = read(VITE_CONFIG);
if (viteConfig) {
  const loadIndex = viteConfig.indexOf("process.loadEnvFile(");
  const portConstIndex = viteConfig.indexOf("const DEV_SERVER_PORT");

  require_(
    loadIndex !== -1,
    "packages/client/vite.config.ts no longer loads the repo-root .env, so a standalone `pnpm dev:client` ignores .env keys such as AUTO_OPEN_BROWSER. Restore the loadEnvFile call.",
  );

  // These constants are evaluated at module load, so a load moved below them
  // (or into the config factory) reads the environment too late, and .env can
  // no longer switch the browser auto-open off.
  const openConstIndex = viteConfig.indexOf("const DEV_SERVER_OPEN");
  for (const [name, index] of [
    ["DEV_SERVER_PORT", portConstIndex],
    ["DEV_SERVER_OPEN", openConstIndex],
  ]) {
    if (loadIndex === -1 || index === -1) continue;
    require_(
      loadIndex < index,
      `packages/client/vite.config.ts loads the repo-root .env after ${name} is computed. These constants evaluate at module load, so the load must stay above them.`,
    );
  }

  // The target is upstream's resolveDevProxyPort, which reads the exported PORT first, so it runs after the load.
  const proxyPortIndex = viteConfig.indexOf("const DEV_PROXY_PORT = resolveDevProxyPort()");
  require_(
    /target:\s*`http:\/\/127\.0\.0\.1:\$\{DEV_PROXY_PORT\}/.test(viteConfig) && proxyPortIndex > loadIndex,
    "packages/client/vite.config.ts no longer proxies /api to DEV_PROXY_PORT resolved after the .env load, so the client can proxy to a port the server is not listening on.",
  );
}

if (failures.length > 0) {
  process.stderr.write("[dev-ports] Fork patch that loads the repo .env for the dev servers is missing or altered:\n");
  for (const failure of failures) process.stderr.write(`  - ${failure}\n`);
  process.stderr.write("[dev-ports] See FORK-CHANGES.md for why this fork carries the patch.\n");
  process.exit(1);
}

process.stdout.write("[dev-ports] dev.mjs and vite.config.ts load the repo .env before their env reads.\n");

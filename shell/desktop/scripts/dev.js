// Launch electron-vite dev with ELECTRON_RUN_AS_NODE removed
// (Claude Code sets this env var which breaks Electron's main process)
const { execSync } = require('child_process');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

try {
  execSync('npx electron-vite dev', {
    stdio: 'inherit',
    env,
    cwd: __dirname.replace(/[\\/]scripts$/, ''),
  });
} catch {
  process.exit(1);
}

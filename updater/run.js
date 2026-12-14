'use strict';
const { spawn } = require('node:child_process');

/** A command runner for the updater: exit code and combined output (capped), with a time limit. */
function makeRun(dir) {
  /** Runs a command and returns its exit code and combined output (capped). */
  function run(cmd, args, { cwd = dir, timeoutMs = 10 * 60_000, env = {} } = {}) {
    return new Promise((resolve) => {
      let out = '';
      const keep = (b) => { out += b; if (out.length > 64_000) out = out.slice(-48_000); };
      let child;
      try {
        child = spawn(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) { resolve({ code: 127, out: e.message }); return; }
      const timer = setTimeout(() => { keep(`\n(stopped after ${Math.round(timeoutMs / 1000)} s)`); child.kill('SIGTERM'); }, timeoutMs);
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, out: e.message }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out }); });
    });
  }
  return run;
}

module.exports = { makeRun };

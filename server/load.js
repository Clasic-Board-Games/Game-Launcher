'use strict';
// Live server load for the admin panel.
//
// The launcher runs in a container, but /proc/stat, /proc/meminfo and /proc/loadavg
// are not namespaced, so CPU, memory and load here are the WHOLE HOST's (every game
// container included). The launcher's own share comes from its process and cgroup.
// Disk is the filesystem holding the database volume.
// Game containers are checked by asking each one for its page over the Docker
// network (up/down and response time). Their own CPU and memory would need the
// Docker socket, which the launcher deliberately does not get.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const SAMPLE_MS = 10_000;
const HISTORY = 360; // one hour of 10-second samples

function readFile(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function cpuTimes() {
  let idle = 0; let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function memory() {
  const info = readFile('/proc/meminfo');
  const total = os.totalmem();
  let available = os.freemem();
  if (info) {
    const m = /MemAvailable:\s+(\d+)/.exec(info);
    if (m) available = Number(m[1]) * 1024;
  }
  return { total, used: total - available, available };
}

/** The launcher container's own memory (cgroup v2, then v1). Null outside a container. */
function cgroupMemory() {
  const cur = readFile('/sys/fs/cgroup/memory.current') ?? readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (cur == null) return null;
  const maxRaw = (readFile('/sys/fs/cgroup/memory.max') ?? readFile('/sys/fs/cgroup/memory/memory.limit_in_bytes') ?? '').trim();
  const max = /^\d+$/.test(maxRaw) && Number(maxRaw) < 2 ** 60 ? Number(maxRaw) : null;
  return { used: Number(cur.trim()), limit: max };
}

function disk(dir) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { total, used: total - free, free };
  } catch { return null; }
}

function createLoadMonitor({ dataDir, games, io, rooms, fetchImpl = globalThis.fetch, sampleMs = SAMPLE_MS }) {
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const history = [];
  let lastCpu = cpuTimes();
  let lastProc = process.cpuUsage();
  let lastAt = process.hrtime.bigint();

  function sample() {
    const cpu = cpuTimes();
    const dTotal = cpu.total - lastCpu.total;
    const hostCpu = dTotal > 0 ? Math.max(0, Math.min(100, 100 * (1 - (cpu.idle - lastCpu.idle) / dTotal))) : 0;
    const now = process.hrtime.bigint();
    const proc = process.cpuUsage();
    const elapsedUs = Number(now - lastAt) / 1000;
    // Share of ONE core, like `top` shows it.
    const procCpu = elapsedUs > 0 ? (100 * ((proc.user - lastProc.user) + (proc.system - lastProc.system))) / elapsedUs : 0;
    lastCpu = cpu; lastProc = proc; lastAt = now;
    const mem = memory();
    const s = {
      at: Date.now(),
      cpu: round(hostCpu),
      launcherCpu: round(procCpu),
      memUsed: mem.used,
      memTotal: mem.total,
      load1: round(os.loadavg()[0], 2),
      rss: process.memoryUsage().rss,
      lagMs: round(loop.mean / 1e6, 1),
      sockets: io?.engine?.clientsCount ?? 0,
      rooms: rooms?.size ?? 0,
    };
    loop.reset();
    history.push(s);
    if (history.length > HISTORY) history.shift();
    return s;
  }

  const timer = setInterval(sample, sampleMs);
  timer.unref();

  function current() {
    const last = history.at(-1);
    const fresh = !last || Date.now() - last.at > 2000 ? sample() : last;
    const pm = process.memoryUsage();
    return {
      sampledEverySeconds: sampleMs / 1000,
      host: {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model?.trim() || null,
        cpu: fresh.cpu,
        load: os.loadavg().map((v) => round(v, 2)),
        memory: memory(),
        disk: disk(dataDir),
        uptimeSeconds: Math.round(os.uptime()),
      },
      launcher: {
        cpu: fresh.launcherCpu,
        rss: pm.rss,
        heapUsed: pm.heapUsed,
        heapTotal: pm.heapTotal,
        container: cgroupMemory(),
        eventLoopLagMs: fresh.lagMs,
        uptimeSeconds: Math.round(process.uptime()),
        node: process.version,
        sockets: fresh.sockets,
        rooms: fresh.rooms,
      },
      history: history.map((h) => ({ at: h.at, cpu: h.cpu, launcherCpu: h.launcherCpu, mem: h.memTotal ? round((100 * h.memUsed) / h.memTotal) : 0, load1: h.load1, lagMs: h.lagMs, sockets: h.sockets })),
    };
  }

  // ---- Game containers -----------------------------------------------
  const health = new Map(); // id -> { at, result }
  const HEALTH_TTL = 15_000;

  /** Where to reach a game from inside the launcher: GAME_HEALTH_URL_<ID>, a full external URL, or http://<id>:2567/. */
  function healthUrl(m) {
    const env = process.env[`GAME_HEALTH_URL_${m.id.toUpperCase().replace(/-/g, '_')}`];
    if (env) return env;
    const url = m.external?.url || '';
    if (/^https?:\/\//.test(url)) return url + '/';
    return `http://${m.id}:2567/`;
  }

  async function probe(m) {
    const url = healthUrl(m);
    const started = Date.now();
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(2500), redirect: 'manual' });
      return { up: res.status < 500, status: res.status, ms: Date.now() - started, url };
    } catch (e) {
      return { up: false, status: null, ms: null, url, error: e.name === 'TimeoutError' ? 'No answer in 2.5 s' : 'Not reachable' };
    }
  }

  async function gameHealth() {
    const out = {};
    const jobs = [];
    for (const g of games.values()) {
      const m = g.manifest;
      if (m.kind !== 'external') { out[m.id] = { up: true, inLauncher: true }; continue; }
      if (!m.playable) { out[m.id] = { up: false, error: 'Not set up' }; continue; }
      const cached = health.get(m.id);
      if (cached && Date.now() - cached.at < HEALTH_TTL) { out[m.id] = cached.result; continue; }
      jobs.push(probe(m).then((result) => { health.set(m.id, { at: Date.now(), result }); out[m.id] = result; }));
    }
    await Promise.all(jobs);
    return out;
  }

  function stop() { clearInterval(timer); loop.disable(); }

  sample();
  return { current, gameHealth, stop };
}

function round(v, d = 1) { const f = 10 ** d; return Math.round(v * f) / f; }

module.exports = { createLoadMonitor, defaultDataDir: (dbFile) => (dbFile === ':memory:' ? os.tmpdir() : path.dirname(dbFile)) };

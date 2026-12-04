/**
 * @file motionBricksSidecarManager.ts — Vite dev-server plugin that starts and
 * stops the local MotionBricks Python/CUDA sidecar (`aralia_sidecar.py`) from
 * the Entity Forge toolbar.
 *
 * Endpoints:
 *   POST /api/motionbricks-start  (or /Aralia/api/motionbricks-start)
 *   POST /api/motionbricks-stop   (or /Aralia/api/motionbricks-stop)
 */

import { execSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const MOTIONBRICKS_DIR = process.env.MOTIONBRICKS_DIR || 'F:\\Repos\\motionbricks';
const SIDECAR_SCRIPT = path.join(MOTIONBRICKS_DIR, 'aralia_sidecar.py');
const VENV_PYTHON = path.join(MOTIONBRICKS_DIR, '.venv', 'Scripts', 'python.exe');
const SIDECAR_PORT = 8791;
const SIDECAR_HEALTH_URL = `http://127.0.0.1:${SIDECAR_PORT}/health`;

let trackedChild: ChildProcess | null = null;

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, unknown>): void {
  if (res.headersSent) return;
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

/** Find PIDs currently listening on TCP port 8791 on Windows. */
function findListeningPidsOnPort(port: number): number[] {
  if (process.platform !== 'win32') return [];
  try {
    const out = execSync(`netstat -ano -p tcp`, { encoding: 'utf8', windowsHide: true });
    const pids = new Set<number>();
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes(`:${port} `) || !line.includes('LISTENING')) continue;
      const parts = line.trim().split(/\s+/);
      const pid = Number(parts[parts.length - 1]);
      if (Number.isInteger(pid) && pid > 0) pids.add(pid);
    }
    return [...pids];
  } catch {
    return [];
  }
}

function killPidTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // Process may already have exited.
  }
}

async function isSidecarHealthy(): Promise<boolean> {
  try {
    const r = await fetch(SIDECAR_HEALTH_URL, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

export function motionBricksSidecarManager() {
  return {
    name: 'motionbricks-sidecar-manager',
    configureServer(server: {
      middlewares: {
        use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void;
      };
    }) {
      server.middlewares.use((req, res, next) => {
        const parsed = new URL(req.url ?? '/', 'http://localhost');
        const p = parsed.pathname;
        const isStart = p === '/api/motionbricks-start' || p === '/Aralia/api/motionbricks-start';
        const isStop = p === '/api/motionbricks-stop' || p === '/Aralia/api/motionbricks-stop';
        if (!isStart && !isStop) {
          next();
          return;
        }

        if (isStart) {
          void (async () => {
            if (await isSidecarHealthy()) {
              sendJson(res, 200, { ok: true, status: 'running' });
              return;
            }
            if (!fs.existsSync(SIDECAR_SCRIPT)) {
              sendJson(res, 404, {
                ok: false,
                error: `MotionBricks sidecar script not found at ${SIDECAR_SCRIPT}`,
              });
              return;
            }
            const pythonBin = fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : 'python';
            try {
              const child = spawn(pythonBin, [SIDECAR_SCRIPT], {
                cwd: MOTIONBRICKS_DIR,
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
              });
              child.unref();
              trackedChild = child;
              child.on('exit', () => {
                if (trackedChild === child) trackedChild = null;
              });
              sendJson(res, 200, { ok: true, status: 'starting', pid: child.pid ?? null });
            } catch (err) {
              sendJson(res, 500, {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          })();
          return;
        }

        // Stop: terminate tracked child and any process listening on port 8791.
        const pids = new Set<number>(findListeningPidsOnPort(SIDECAR_PORT));
        if (trackedChild?.pid) pids.add(trackedChild.pid);
        trackedChild = null;
        for (const pid of pids) killPidTree(pid);
        sendJson(res, 200, { ok: true, status: 'stopped', killed: [...pids] });
      });
    },
  };
}

import { spawn } from 'node:child_process';

const services = [
  { name: 'api', cmd: ['npm', '--workspace=apps/api', 'run', 'dev'], color: '\x1b[36m' },
  { name: 'web', cmd: ['npm', '--workspace=apps/web', 'run', 'dev'], color: '\x1b[32m' },
  {
    name: 'worker:discovery',
    cmd: ['npm', '--workspace=apps/workers', 'run', 'dev:discovery'],
    color: '\x1b[33m',
  },
  {
    name: 'worker:execution',
    cmd: ['npm', '--workspace=apps/workers', 'run', 'dev:execution'],
    color: '\x1b[35m',
  },
];

const reset = '\x1b[0m';
const children = [];
let shuttingDown = false;

function prefixStream(stream, prefix) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      process.stdout.write(`${prefix} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buffer.trim()) {
      process.stdout.write(`${prefix} ${buffer}\n`);
    }
  });
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(exitCode), 600);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

for (const svc of services) {
  const child = spawn(svc.cmd[0], svc.cmd.slice(1), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  children.push(child);
  const tag = `${svc.color}[${svc.name}]${reset}`;
  prefixStream(child.stdout, tag);
  prefixStream(child.stderr, tag);

  child.on('exit', (code) => {
    if (!shuttingDown && code && code !== 0) {
      process.stderr.write(`${tag} exited with code ${code}\n`);
      shutdown(code);
    }
  });
}

process.stdout.write(
  '\n[qa-platform] Menjalankan API (:3001), Web UI (:3000), Discovery Worker, dan Execution Worker...\n\n',
);


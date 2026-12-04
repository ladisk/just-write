// npm run dev: the server (restarts on change) plus Vite with hot reload, which proxies api/ws to it.

import { spawn } from 'node:child_process';

const port = process.env.PORT ?? '8791';
const procs = [
  spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', 'server/main.ts'],
    { stdio: 'inherit', env: { ...process.env, PORT: port } }),
  spawn('npx', ['vite', '--host'], { stdio: 'inherit', env: { ...process.env, PORT: port } }),
];
const stop = () => { for (const p of procs) p.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', stop);

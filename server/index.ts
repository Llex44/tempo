import { startServer } from './http.ts';
import { staticNow } from './static/ddragon.ts';

const running = await startServer({ port: Number(process.env.PORT ?? 5175), open: process.argv.includes('--open') });
console.log(`Tempo is running at ${running.url.replace('127.0.0.1', 'localhost')}  (patch ${staticNow().patch})`);

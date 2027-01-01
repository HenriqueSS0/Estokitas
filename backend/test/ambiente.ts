import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';

const RAIZ = path.join(__dirname, '..');
export const JWT_SECRET = 'segredo-usado-somente-nos-testes';
export const FRONTEND_URL = 'http://localhost:8080';

function portaLivre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Sobe um PostgreSQL temporário e a API de verdade, cada um em uma porta livre. */
export async function subirAmbiente(opcoes: { antesDaApi?: (db: Pool) => Promise<void> } = {}) {
  const [portaDb, portaApi] = [await portaLivre(), await portaLivre()];
  const pasta = fs.mkdtempSync(path.join(RAIZ, '.pg-teste-'));
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(pasta, 'dados'),
    user: 'postgres',
    password: 'teste',
    port: portaDb,
    persistent: true, // a pasta é apagada em encerrar(), com novas tentativas
    initdbFlags: ['--encoding=UTF8', '--locale=C', '--no-sync'],
    // Banco descartável: dispensa a gravação segura em disco para o teste andar mais rápido.
    postgresFlags: ['-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('estokitas_teste');

  const db = new Pool({
    host: '127.0.0.1', port: portaDb, user: 'postgres', password: 'teste', database: 'estokitas_teste',
  });
  const url = `http://127.0.0.1:${portaApi}`;
  let api: ChildProcess | undefined;

  async function ligarApi() {
    let saida = '';
    api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: RAIZ,
      env: {
        ...process.env,
        NODE_ENV: 'test', PORT: String(portaApi), FRONTEND_URL, JWT_SECRET,
        ENCRYPTION_KEY: 'chave-de-teste-com-32-caracteres',
        DB_HOST: '127.0.0.1', DB_PORT: String(portaDb), DB_NAME: 'estokitas_teste',
        DB_USER: 'postgres', DB_PASSWORD: 'teste', DB_SSL: 'false',
      },
    });
    api.stdout!.on('data', (d) => (saida += d));
    api.stderr!.on('data', (d) => (saida += d));
    for (let i = 0; i < 150; i++) {
      if (api.exitCode !== null) break;
      const ok = await fetch(`${url}/health`).then((r) => r.ok, () => false);
      if (ok) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`A API não subiu:\n${saida}`);
  }

  async function desligarApi() {
    if (!api || api.exitCode !== null) return;
    const fim = new Promise((r) => api!.once('exit', r));
    api.kill();
    await fim;
  }

  async function encerrar() {
    await desligarApi();
    await db.end();
    await pg.stop();
    fs.rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  try {
    await opcoes.antesDaApi?.(db);
    await ligarApi();
  } catch (err) {
    await encerrar();
    throw err;
  }

  let n = 0;
  return {
    url, db, encerrar,
    reiniciarApi: async () => { await desligarApi(); await ligarApi(); },

    async criarUsuario() {
      const r = await fetch(`${url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `loja${++n}@teste.local`, password: 'senha-de-teste' }),
      });
      if (r.status !== 201) throw new Error(`signup falhou: ${r.status} ${await r.text()}`);
      const { user } = (await r.json()) as { user: { id: string } };
      const cookie = r.headers.get('set-cookie')!.split(';')[0];
      return { id: user.id, cookie };
    },

    async criarProduto(userId: string, estoque: number, variaveis?: unknown[]) {
      const r = await db.query(
        `INSERT INTO produtos (user_id, nome, preco, estoque, variaveis)
         VALUES ($1, 'Camiseta', 10, $2, $3) RETURNING id_produto`,
        [userId, estoque, variaveis ? JSON.stringify(variaveis) : null]
      );
      return r.rows[0].id_produto as string;
    },

    async chamar(metodo: string, caminho: string, headers: Record<string, string>, corpo?: unknown) {
      const r = await fetch(url + caminho, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
      });
      return { status: r.status, corpo: (await r.json()) as any };
    },
  };
}

export type Ambiente = Awaited<ReturnType<typeof subirAmbiente>>;

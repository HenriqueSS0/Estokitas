import fs from 'fs';
import path from 'path';
import { pool } from './pool';

/**
 * Aplica as migrations que ainda não rodaram neste banco, cada uma em uma transação.
 * Bancos anteriores à tabela schema_migrations repetem a 001, que aceita repetição.
 */
export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         nome        TEXT PRIMARY KEY,
         aplicada_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`
    );
    const { rows } = await client.query('SELECT nome FROM schema_migrations');
    const aplicadas = new Set(rows.map((r) => r.nome));

    const migrationsDir = path.join(__dirname, 'migrations');
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      if (aplicadas.has(file)) continue;
      console.log(`[Migrate] Running: ${file}`);
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (nome) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    console.log('[Migrate] ✓ Done');
  } finally {
    client.release();
  }
}

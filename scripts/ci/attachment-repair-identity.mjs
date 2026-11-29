// Synthetic, opt-in migration verification. Never uses the application's DB URL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, cp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const url = new URL(process.env.ATTACHMENT_IDENTITY_TEST_DATABASE_URL || '');
assert(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname.endsWith('_test'),
  'Use an explicitly disposable loopback *_test PostgreSQL database');
assert(!url.search, 'Connection options are not accepted');
const migration = '20261129060000_add_attachment_repair_identity';
const client = new pg.Client({ connectionString: url.toString() });
await client.connect();
const directory = await mkdtemp(path.join(tmpdir(), 'mailhub-repair-identity-'));
const bytes = Buffer.from('synthetic attachment bytes\0');
const file = path.join(directory, 'synthetic.bin');
await writeFile(file, bytes);
const deploy = config => execFileSync(path.resolve('node_modules/.bin/prisma'),
  ['migrate', 'deploy', '--config', config], { stdio: 'pipe', env: process.env });
try {
  for (const upgrade of [false, true]) {
    const schema = `repair_${randomUUID().replaceAll('-', '')}`;
    await client.query(`CREATE SCHEMA "${schema}"`);
    try {
      await client.query(`SET search_path TO "${schema}"`);
      const fixture = path.join(directory, schema);
      await cp('prisma', fixture, { recursive: true });
      if (upgrade) await rm(path.join(fixture, 'migrations', migration), { recursive: true });
      const databaseUrl = new URL(url);
      databaseUrl.searchParams.set('schema', schema);
      // Config lives beside the project so Prisma can resolve its own module.
      const projectConfig = path.resolve(`.repair-${schema}.config.ts`);
      await writeFile(projectConfig, `import { defineConfig } from 'prisma/config';\nexport default defineConfig({schema:${JSON.stringify(path.join(fixture, 'schema.prisma'))},migrations:{path:${JSON.stringify(path.join(fixture, 'migrations'))}},datasource:{url:${JSON.stringify(databaseUrl.toString())}}});\n`);
      try {
        deploy(projectConfig);
        const user = randomUUID(), org = randomUUID(), account = randomUUID(), object = randomUUID();
        const email = randomUUID(), target = randomUUID(), alias = randomUUID();
        await client.query(`INSERT INTO organizations (id,name,slug,updated_at) VALUES ($1,'Synthetic',$2,now())`, [org, `synthetic-${org}`]);
        await client.query(`INSERT INTO users (id,email,name,password_hash,updated_at) VALUES ($1,'fixture@example.test','Synthetic','synthetic',now())`, [user]);
        await client.query(`INSERT INTO organization_members (organization_id,user_id) VALUES ($1,$2)`, [org,user]);
        await client.query(`INSERT INTO email_accounts (id,organization_id,owner_user_id,label,email_address,provider,updated_at) VALUES ($1,$2,$3,'Synthetic','fixture@example.test','imap',now())`, [account, org,user]);
        await client.query(`INSERT INTO emails (id,account_id,message_id,folder) VALUES ($1,$2,'synthetic','INBOX')`, [email, account]);
        for (const id of [target, alias]) await client.query(`INSERT INTO attachments (id,email_id,filename,storage_path,size_bytes,content_type) VALUES ($1,$2,'synthetic.bin',$3,$4,'application/octet-stream')`, [id, email, file, bytes.length]);
        await client.query(`INSERT INTO stored_attachment_objects (id,storage_key,organization_id,account_id,state,measured_bytes,observed_at,revision) VALUES ($1,$2,$3,$4,'PRESENT',$5,now(),17)`, [object, file, org, account, bytes.length]);
        for (const id of [target, alias]) await client.query(`INSERT INTO stored_attachment_references VALUES ($1,$2)`, [id, object]);
        const insert = async (purpose, targetId, snapshot, key = randomUUID()) => client.query(`INSERT INTO attachment_storage_reservations (id,operation_key,organization_id,account_id,object_id,reserved_bytes,expires_at,purpose,target_attachment_id,repair_snapshot) VALUES ($1,$2,$3,$4,$5,42,now()+interval '1 hour',$6,$7,$8::jsonb)`, [randomUUID(), key, org, account, object, purpose, targetId, snapshot]);
        for (const state of ['RESERVED', 'COMMITTED', 'RELEASED', 'EXPIRED']) await client.query(`INSERT INTO attachment_storage_reservations (id,operation_key,organization_id,account_id,object_id,reserved_bytes,state,expires_at) VALUES ($1,$2,$3,$4,$5,42,$6,'2030-01-01')`, [randomUUID(), randomUUID(), org, account, object, state]);
        const tables = ['attachments', 'stored_attachment_objects', 'stored_attachment_references', 'attachment_storage_reservations'];
        const before = [];
        for (const table of tables) before.push((await client.query(`SELECT * FROM ${table} ORDER BY 1`)).rows);
        if (upgrade) await cp(path.join('prisma/migrations', migration), path.join(fixture, 'migrations', migration), { recursive: true });
        deploy(projectConfig);
        deploy(projectConfig);
        for (const [i, table] of tables.entries()) {
          const after = (await client.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;
          if (upgrade && table === 'attachment_storage_reservations') for (const row of after) {
            assert.equal(row.purpose, 'CREATE'); assert.equal(row.target_attachment_id, null); assert.equal(row.repair_snapshot, null);
            delete row.purpose; delete row.target_attachment_id; delete row.repair_snapshot;
          }
          assert.deepEqual(after, before[i]);
        }
        assert.deepEqual(await readFile(file), bytes);
        const old = await client.query(`INSERT INTO attachment_storage_reservations (id,operation_key,organization_id,account_id,object_id,reserved_bytes,expires_at) VALUES ($1,$2,$3,$4,$5,0,now()) RETURNING purpose,target_attachment_id,repair_snapshot`, [randomUUID(), randomUUID(), org, account, object]);
        assert.deepEqual(old.rows[0], { purpose: 'CREATE', target_attachment_id: null, repair_snapshot: null });
        for (const args of [ ['UNKNOWN',null,null], [null,null,null], ['CREATE',target,null], ['CREATE',target,'{}'], ['CREATE',null,'{}'], ['CREATE',null,'null'], ['REPAIR',null,null], ['REPAIR',null,'{}'], ...[null,'null','[]','1','true','"scalar"'].map(value => ['REPAIR',target,value]) ]) {
          await assert.rejects(insert(...args), error => ['23514','23502'].includes(error.code));
        }
        const key = randomUUID();
        const snapshot = JSON.stringify({ version: 1, provider: 'imap', source: { uid: '7', uidValidity: '11' }, expectedStoragePath: file, expectedObjectId: object });
        await insert('REPAIR', target, snapshot, key);
        await assert.rejects(insert('REPAIR',target,snapshot,key), { code: '23505' });
        await assert.rejects(client.query(`UPDATE attachment_storage_reservations SET repair_snapshot = 'null' WHERE operation_key=$1`, [key]), { code: '23514' });
        await client.query('DELETE FROM email_accounts WHERE id=$1', [account]);
        assert.equal((await client.query('SELECT id FROM attachments WHERE id=$1', [target])).rowCount, 0);
        const evidence = (await client.query('SELECT * FROM attachment_storage_reservations WHERE operation_key=$1', [key])).rows[0];
        assert.equal(evidence.target_attachment_id, target);
        assert.deepEqual(evidence.repair_snapshot, JSON.parse(snapshot));
        assert.equal(evidence.account_id, account);
        await insert('REPAIR', target, '{}'); // deleted UUID remains valid journal evidence
        await assert.rejects(insert('CREATE', null, null, key), { code: '23505' });
        assert.equal((await client.query('SELECT * FROM stored_attachment_references')).rowCount, 2);
        // Old application projection still works while evidence remains populated.
        await client.query('SELECT id,operation_key,object_id,reserved_bytes,state,expires_at FROM attachment_storage_reservations');
        // Destructive schema rollback is tested ONLY in a transaction in this fixture.
        await client.query('BEGIN');
        await client.query('ALTER TABLE attachment_storage_reservations DROP COLUMN purpose, DROP COLUMN target_attachment_id, DROP COLUMN repair_snapshot');
        await client.query('SELECT id,operation_key FROM attachment_storage_reservations');
        await client.query(`INSERT INTO attachment_storage_reservations (id,operation_key,organization_id,account_id,object_id,reserved_bytes,expires_at) VALUES ($1,$2,$3,$4,$5,0,now())`, [randomUUID(), randomUUID(), org, account, object]);
        await client.query(`INSERT INTO attachment_storage_reservations (id,operation_key,organization_id,account_id,object_id,reserved_bytes,expires_at) VALUES ($1,$2,$3,$4,$5,0,now())`, [randomUUID(), randomUUID(), org, account, object]);
        await client.query('ROLLBACK');
        assert.deepEqual((await client.query('SELECT * FROM attachment_storage_reservations WHERE operation_key=$1', [key])).rows[0], evidence);
        console.log(`${upgrade ? 'Upgrade' : 'Fresh'} migration, repeat deploy, constraints, retention and compatibility passed`);
      } finally { await rm(projectConfig, { force: true }); }
    } finally {
      await client.query('ROLLBACK');
      await client.query('SET search_path TO public');
      await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  }
} finally {
  await client.end();
  await rm(directory, { recursive: true, force: true });
}

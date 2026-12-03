import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { getElapsedWorkMinutes } from '../../src/lib/utils.js';

test('punch location is atomic, scoped to the employee and supports overnight shifts', async (t) => {
  const db = new PGlite();
  const employee = '10000000-0000-0000-0000-000000000001';
  const other = '10000000-0000-0000-0000-000000000002';
  const admin = '10000000-0000-0000-0000-000000000003';
  const inactive = '10000000-0000-0000-0000-000000000004';
  const inactiveAdmin = '10000000-0000-0000-0000-000000000005';
  const location = { status: 'captured', latitude: -23.55052, longitude: -46.633308, accuracy: 15, secret: 'discard', recorded_at: '1900-01-01' };
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE SCHEMA private;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
      CREATE TABLE funcionarios(id uuid PRIMARY KEY, auth_id uuid UNIQUE, ativo boolean, role text, tipo_contrato text, escala_trabalho jsonb, data_admissao date);
      CREATE TABLE registros_ponto(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), funcionario_id uuid REFERENCES funcionarios,
        data date, entrada time, saida_almoco time, retorno_almoco time, saida time, saida_data date, turno_trabalhado text,
        tipo_contrato text, created_at timestamptz DEFAULT now(), UNIQUE(funcionario_id, data));
      CREATE TABLE private.punch_contract_history(funcionario_id uuid, vigente_desde timestamptz, tipo_contrato text);
      CREATE TABLE auditoria(admin_id uuid, acao text, alvo_id uuid, detalhes jsonb);
      CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$SELECT EXISTS(SELECT 1 FROM public.funcionarios WHERE auth_id=auth.uid() AND role='admin' AND ativo=true)$$;
      ALTER TABLE registros_ponto ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON registros_ponto, funcionarios TO authenticated;
      CREATE POLICY own_record ON registros_ponto FOR SELECT TO authenticated USING (
        funcionario_id IN (SELECT id FROM funcionarios WHERE auth_id=auth.uid() AND ativo=true) OR public.is_admin());
    `);
    const source = await readFile(new URL('../migrations/20261030174501_work_schedules_and_historical_punches.sql', import.meta.url), 'utf8');
    for (const name of ['kairopont_infer_shift', 'kairopont_infer_employee_schedule', 'registrar_ponto', 'prevent_late_punch_record_changes', 'admin_apply_historical_punch']) {
      const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
      await db.exec(source.slice(start, source.indexOf('$$;', start) + 3));
    }
    await db.exec(`CREATE TRIGGER prevent_late_punch_record_changes
      BEFORE UPDATE OR DELETE ON registros_ponto FOR EACH ROW EXECUTE FUNCTION public.prevent_late_punch_record_changes();`);
    await db.exec('REVOKE ALL ON FUNCTION registrar_ponto(uuid,text) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION registrar_ponto(uuid,text) TO authenticated;');
    await db.exec(await readFile(new URL('../migrations/20261110164734_punch_location_sharing.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261112113641_async_punch_location.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261112115139_offline_punch_sync.sql', import.meta.url), 'utf8'));
    const adminEdit = await readFile(new URL('../migrations/20261013195909_require_meal_break_after_six_hours.sql', import.meta.url), 'utf8');
    await db.exec(adminEdit.slice(adminEdit.indexOf('CREATE OR REPLACE FUNCTION public.admin_edit_punch_record(')));
    await db.exec(await readFile(new URL('../migrations/20261030175016_admin_punch_change_observations.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261130162241_allow_optional_pj_lunch.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261130164027_preserve_lunch_on_punch_correction.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261130172650_pj_lunch_waivers.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261201135217_automatic_pj_lunch.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261202150719_punch_commute.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261116215820_pj_projects.sql', import.meta.url), 'utf8'));
    const roles = await readFile(new URL('../migrations/20261110175945_reject_null_employee_access.sql', import.meta.url), 'utf8');
    await db.exec(roles.slice(
      roles.indexOf('CREATE OR REPLACE FUNCTION public.admin_update_employee('),
      roles.indexOf('CREATE OR REPLACE FUNCTION public.admin_update_employee_employment('),
    ));
    await db.exec(await readFile(new URL('../migrations/20261203170002_require_admin_mfa.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261203201228_allow_admin_password_sign_in.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261203202424_update_admin_authorization_messages.sql', import.meta.url), 'utf8'));
    for (const [id, role, active] of [[employee, 'employee', true], [other, 'employee', true], [admin, 'admin', true], [inactive, 'employee', false], [inactiveAdmin, 'admin', false]]) {
      await db.query('INSERT INTO funcionarios(id,auth_id,ativo,role,tipo_contrato) VALUES($1,$1,$2,$3,$4)', [id, active, role, 'pj']);
    }
    async function setActor(actor, aal = 'aal1') {
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true)",
        [actor || '', JSON.stringify(aal ? { aal } : {})]);
    }
    async function as(actor, callback, role = 'authenticated', aal = 'aal1') {
      await db.exec('BEGIN');
      try {
        await setActor(actor, aal);
        await db.exec(`SET LOCAL ROLE ${role}`);
        return await callback();
      } finally { await db.exec('ROLLBACK'); }
    }
    const punch = (id, type, data = location) => db.query('SELECT registrar_ponto($1,$2,$3::jsonb)', [id, type, data]);
    const records = async () => (await db.query('SELECT * FROM registros_ponto ORDER BY data')).rows;
    const captureId = '20000000-0000-0000-0000-000000000001';
    const startCapture = async (type, token = captureId) =>
      (await db.query('SELECT registrar_ponto($1,$2,NULL,$3) AS id', [employee, type, token])).rows[0].id;
    const finishCapture = async (id, type, data = location, token = captureId) =>
      (await db.query('SELECT finalizar_localizacao_ponto($1,$2,$3,$4) AS location', [id, type, token, data])).rows[0].location;
    const offline = async (id, field, shift, occurred, position = null) => (
      await db.query('SELECT sincronizar_marcacao_ponto($1,$2,$3,$4,$5,$6) AS result', [employee, id, field, shift, occurred, position])
    ).rows[0].result;
    const entryWithCommute = async (ownCar, note, occurred = null, position = null) => (
      await db.query('SELECT sincronizar_entrada_com_deslocamento($1,$2,$3,$4,$5,$6) AS result',
        [employee, captureId, occurred, position, ownCar, note])
    ).rows[0].result;
    const exitId = '20000000-0000-0000-0000-000000000002';
    const employeeShift = async (contract = 'pj') => {
      const { date } = (await db.query('SELECT (current_date - 8)::text AS date')).rows[0];
      await db.query(`INSERT INTO registros_ponto (id,funcionario_id,data,entrada,created_at,tipo_contrato)
        VALUES ($1,$2,$3,'08:00',now() - interval '8 days',$4)`, [captureId, employee, date, contract]);
      return `${date}T17:00:00-03:00`;
    };
    const exitWithLunchRequest = async (occurred, reason, position = null) => (
      await db.query('SELECT sincronizar_saida_pj_sem_almoco($1,$2,$3,$4,$5,$6) AS result',
        [employee, exitId, captureId, occurred, position, reason])
    ).rows[0].result;
    const decideLunchRequest = (approve) => db.query('SELECT decidir_solicitacao_almoco_pj($1,$2)', [captureId, approve]);
    const lunchRequestRecord = async () => (await db.query(
      'SELECT to_jsonb(p) AS record FROM registros_ponto p WHERE p.id=$1', [captureId],
    )).rows[0].record;

    await t.test('offline punches retain device time, close overnight shifts and safely replay with late coordinates', async () => {
      await as(employee, async () => {
        const { entry, exit } = (await db.query(`SELECT
          (current_date - 10 + time '22:01') AT TIME ZONE 'America/Sao_Paulo' AS entry,
          (current_date - 9 + time '05:02') AT TIME ZONE 'America/Sao_Paulo' AS exit`)).rows[0];
        const pending = await offline(captureId, 'entrada', captureId, entry);
        assert.equal(pending.registro.entrada, '22:01:00');
        assert.equal(pending.localizacao_finalizada, false);
        const saved = await offline(exitId, 'saida', captureId, exit, { status: 'timeout' });
        assert.equal(saved.registro.saida, '05:02:00');
        assert.ok(saved.registro.saida_data > saved.registro.data);
        assert.equal(saved.registro.saida_localizacao.status, 'timeout');
        const replay = await offline(captureId, 'entrada', captureId, null, location);
        assert.equal(replay.registro.id, captureId);
        assert.equal(replay.registro.entrada, '22:01:00');
        assert.equal(replay.registro.entrada_localizacao.latitude, location.latitude);
        assert.equal((await offline(captureId, 'entrada', captureId, entry, { status: 'denied' })).registro.entrada_localizacao.status, 'captured');
        assert.equal((await records()).length, 1);
        await db.exec('RESET ROLE');
        const audit = (await db.query("SELECT detalhes FROM auditoria WHERE acao = 'ponto_offline_sincronizado'")).rows;
        assert.equal(audit.length, 2);
        assert.ok(audit.every(({ detalhes }) => Date.parse(detalhes.horario_aparelho) < Date.parse(detalhes.recebido_em)));
      });
    });
    const lunchOutId = '20000000-0000-0000-0000-000000000003';
    const lunchReturnId = '20000000-0000-0000-0000-000000000004';
    const lunchEntry = '2026-11-28T22:00:00-03:00';
    const lunchOut = '2026-11-28T23:45:00-03:00';
    const lunchReturn = '2026-11-29T00:15:00-03:00';
    const lunchExit = '2026-11-29T07:00:00-03:00';

    await t.test('PJ can close a long overnight shift with only entry and exit', async () => {
      await as(employee, async () => {
        await offline(captureId, 'entrada', captureId, lunchEntry);
        const closed = await offline(exitId, 'saida', captureId, lunchExit);
        assert.equal(closed.registro.saida_data, '2026-11-29');
        assert.equal(closed.registro.saida, '07:00:00');
        assert.equal(closed.registro.saida_almoco, null);
        assert.equal(closed.registro.retorno_almoco, null);
        assert.equal(getElapsedWorkMinutes(closed.registro), 8 * 60);
      });
    });

    await t.test('PJ lunch punches from older clients are rejected', async () => {
      for (const [id, field, at] of [
        [lunchOutId, 'saida_almoco', lunchOut],
        [lunchReturnId, 'retorno_almoco', lunchReturn],
      ]) {
        await as(employee, async () => {
          await offline(captureId, 'entrada', captureId, lunchEntry);
          await assert.rejects(offline(id, field, captureId, at), { code: '22023', detail: 'pj_lunch_is_automatic' });
        });
      }
    });

    await t.test('PJ can close a shift with an open lunch from before the change', async () => {
      await as(employee, async () => {
        await db.exec('RESET ROLE');
        await db.query(`INSERT INTO registros_ponto (id,funcionario_id,data,entrada,saida_almoco,tipo_contrato)
          VALUES ($1,$2,'2026-11-28','22:00','23:45','pj')`, [captureId, employee]);
        await db.exec('SET LOCAL ROLE authenticated');
        const { registro } = await offline(exitId, 'saida', captureId, lunchExit);
        assert.equal(registro.saida, '07:00:00');
        assert.equal(registro.saida_almoco, '23:45:00');
        assert.equal(registro.retorno_almoco, null);
        assert.equal(getElapsedWorkMinutes(registro), 8 * 60);
      });
    });

    await t.test('CLT still needs one hour of lunch on a long Saturday shift', async () => {
      await as(employee, async () => {
        await db.exec('RESET ROLE');
        await db.query("UPDATE funcionarios SET tipo_contrato = 'clt' WHERE id = $1", [employee]);
        await db.exec('SET LOCAL ROLE authenticated');
        await offline(captureId, 'entrada', captureId, '2026-11-28T08:00:00-03:00');
        await offline(lunchOutId, 'saida_almoco', captureId, '2026-11-28T12:00:00-03:00');
        await assert.rejects(offline(lunchReturnId, 'retorno_almoco', captureId, '2026-11-28T12:30:00-03:00'), /pelo menos 1 hora/);
      });
    });

    await t.test('admin corrections accept short PJ breaks and shifts without lunch', async () => {
      await as(admin, async () => {
        const inserted = await db.query(`SELECT admin_apply_historical_punch(
          NULL,$1,'2026-11-29','22:00','23:45','00:15','07:00','2026-11-30','Horários conferidos') AS id`, [employee]);
        const id = inserted.rows[0].id;
        assert.equal((await records())[0].turno_trabalhado, null);
        await db.query(`SELECT admin_edit_punch_record($1,'22:00','23:45','00:20','07:00','2026-11-30','Retorno conferido')`, [id]);
        assert.equal((await records())[0].retorno_almoco, '00:20:00');
        await db.query(`SELECT admin_edit_punch_record($1,'22:00',NULL,NULL,'07:00','2026-11-30','Jornada sem intervalo')`, [id]);
        assert.equal((await records())[0].saida_almoco, null);
      });
    });

    const editBoundaries = (changes) => db.query('SELECT admin_edit_punch_boundaries($1,$2,$3)', [
      captureId, changes, 'Horários conferidos pela administração',
    ]);

    await t.test('administrative RPCs require an active administrator', async () => {
      const changeRole = () => db.query("SELECT admin_update_employee($1,true,'admin')", [employee]);
      for (const call of [
        changeRole,
        () => editBoundaries({ entrada: '08:10' }),
        () => decideLunchRequest(true),
        () => db.query("SELECT salvar_contrato_pj(NULL,NULL,'Teste',NULL,NULL,NULL,ARRAY[]::uuid[])"),
      ]) {
        await as(inactiveAdmin, () => assert.rejects(call(), { code: '42501' }));
        await as(employee, () => assert.rejects(call(), { code: '42501' }), 'authenticated', 'aal2');
      }
      await as(admin, async () => {
        await changeRole();
        const { rows } = await db.query('SELECT role FROM funcionarios WHERE id=$1', [employee]);
        assert.equal(rows[0].role, 'admin');
      });
    });

    await t.test('boundary updates preserve precise meal punches and the other boundary', async () => {
      await as(admin, async () => {
        await db.exec('RESET ROLE');
        await db.query(`INSERT INTO registros_ponto
          (id,funcionario_id,data,entrada,saida_almoco,retorno_almoco,saida,saida_data,turno_trabalhado,tipo_contrato)
          VALUES ($1,$2,'2026-11-30','08:00:17.345678','12:00:44.123456','13:00:59.123456','17:00:13.456789','2026-11-30','turno2','clt')`,
          [captureId, employee]);
        await db.exec('SET LOCAL ROLE authenticated');
        await editBoundaries({ entrada: '08:10' });
        const [record] = await records();
        assert.equal(record.entrada, '08:10:00');
        assert.equal(record.saida, '17:00:13.456789');
        assert.equal(record.saida_almoco, '12:00:44.123456');
        assert.equal(record.retorno_almoco, '13:00:59.123456');
        assert.equal(record.turno_trabalhado, 'turno2');
        await db.exec('RESET ROLE');
        const audit = (await db.query('SELECT acao, detalhes FROM auditoria')).rows[0];
        assert.equal(audit.acao, 'editar_registro_ponto');
        assert.equal(audit.detalhes.antes.entrada, '08:00:17.345678');
        assert.equal(audit.detalhes.depois.entrada, '08:10:00');
      });
    });

    await t.test('historical CLT boundaries can be corrected without adding lunch punches', async () => {
      await as(admin, async () => {
        await db.exec('RESET ROLE');
        await db.query(`INSERT INTO registros_ponto (id,funcionario_id,data,entrada,saida,turno_trabalhado,tipo_contrato,created_at)
          VALUES ($1,$2,'2026-11-23','08:00','17:00','turno2','clt',now() - interval '7 days')`, [captureId, employee]);
        await db.exec('SET LOCAL ROLE authenticated');
        await editBoundaries({ entrada: '08:05', saida: '17:05' });
        const [record] = await records();
        assert.equal(record.entrada, '08:05:00');
        assert.equal(record.saida, '17:05:00');
        assert.equal(record.saida_almoco, null);
        assert.equal(record.retorno_almoco, null);
        assert.equal(record.saida_data, null);
        await db.exec('RESET ROLE');
        const audit = (await db.query('SELECT acao, detalhes FROM auditoria')).rows[0];
        assert.equal(audit.acao, 'editar_registro_historico');
        assert.ok(audit.detalhes.observacao);
      });
    });

    await t.test('boundary corrections require an administrator and must respect recorded meal times', async () => {
      await as(employee, () => assert.rejects(editBoundaries({ saida: '17:15' }), /restrita a administradores/));
      await as(admin, async () => {
        await db.exec('RESET ROLE');
        await db.query(`INSERT INTO registros_ponto (id,funcionario_id,data,entrada,saida_almoco,retorno_almoco,saida,saida_data,tipo_contrato)
          VALUES ($1,$2,'2026-11-28','22:00','00:30','01:00','07:00','2026-11-29','pj')`, [captureId, employee]);
        await db.exec('SET LOCAL ROLE authenticated');
        await editBoundaries({ saida: '06:45' });
        const [record] = await records();
        assert.equal(record.saida, '06:45:00');
        assert.equal(record.retorno_almoco, '01:00:00');
        await assert.rejects(editBoundaries({ saida: '00:50' }), /depois das marcações de almoço/);
      });
    });

    await t.test('offline submissions cannot use a different owner, a different open shift or a future clock', async () => {
      await as(other, () => assert.rejects(offline(captureId, 'entrada', captureId, null), /inválido ou inativo/));
      await as(null, () => assert.rejects(offline(captureId, 'entrada', captureId, null), /permission denied/), 'anon');
      await as(employee, () => assert.rejects(offline(captureId, 'entrada', captureId, '2099-01-01T11:00:00Z'), /marcação está no futuro/));
      await as(employee, async () => {
        await offline(captureId, 'entrada', captureId, null);
        await assert.rejects(offline(exitId, 'saida', employee, null), /jornada mudou/i);
      });
    });
    await t.test('commute answers persist atomically with an offline entry and survive a location retry', async () => {
      await as(employee, async () => {
        const { entry } = (await db.query(`SELECT
          (current_date - 8 + time '08:00') AT TIME ZONE 'America/Sao_Paulo' AS entry`)).rows[0];
        const saved = await entryWithCommute(true, ' \tSim\n ', entry);
        assert.equal(saved.registro.entrada, '08:00:00');
        assert.equal(saved.registro.veio_carro_proprio, true);
        assert.equal(saved.registro.carona_observacao, 'Sim');
        assert.equal(saved.localizacao_finalizada, false);
        const replay = await entryWithCommute(false, null, null, location);
        assert.equal(replay.registro.veio_carro_proprio, true);
        assert.equal(replay.registro.carona_observacao, 'Sim');
        assert.equal(replay.registro.entrada_localizacao.status, 'captured');
        assert.equal(replay.localizacao_finalizada, true);
        assert.equal((await records()).length, 1);

        await setActor(other);
        assert.equal((await records()).length, 0);
        await setActor(admin);
        assert.equal((await records())[0].carona_observacao, 'Sim');
      });
    });
    await t.test('commute distinguishes explicit no from legacy entries and rejects inconsistent answers', async () => {
      await as(other, () => assert.rejects(entryWithCommute(false, null), /inválido ou inativo/));
      await as(null, () => assert.rejects(entryWithCommute(false, null), /permission denied/), 'anon');
      await as(employee, async () => {
        for (const [ownCar, note] of [[true, ' \t\n '], [true, 'a'.repeat(501)], [false, 'Sim'], [null, null]]) {
          await db.exec('SAVEPOINT invalid_commute');
          await assert.rejects(entryWithCommute(ownCar, note), /Confira a resposta/);
          await db.exec('ROLLBACK TO invalid_commute; RELEASE invalid_commute');
        }
        assert.equal((await records()).length, 0);
        await entryWithCommute(false, null);
        const [record] = await records();
        assert.equal(record.veio_carro_proprio, false);
        assert.equal(record.carona_observacao, null);
      });
      await as(employee, async () => {
        const legacy = await offline(captureId, 'entrada', captureId, null);
        assert.equal(legacy.registro.veio_carro_proprio, null);
        assert.equal(legacy.registro.carona_observacao, null);
      });
    });
    await t.test('a location payload cannot discard a queued punch and a correction still clears pending coordinates', async () => {
      await as(employee, async () => {
        const saved = await offline(captureId, 'entrada', captureId, null, { ...location, accuracy: -1 });
        assert.equal(saved.registro.entrada_localizacao.status, 'unavailable');
        assert.ok(saved.registro.entrada);
      });
      await as(employee, async () => {
        await offline(captureId, 'entrada', captureId, null);
        await db.exec('RESET ROLE');
        await db.exec("UPDATE registros_ponto SET entrada = entrada + interval '1 second'");
        await db.exec('SET LOCAL ROLE authenticated');
        const saved = await offline(captureId, 'entrada', captureId, null, location);
        assert.equal(saved.localizacao_finalizada, true);
        assert.equal(saved.registro.entrada_localizacao.status, 'adjusted');
      });
    });
    await t.test('an old offline exit can complete the original shift after the ordinary edit window', async () => {
      await as(employee, async () => {
        await db.exec('RESET ROLE');
        const date = (await db.query('SELECT (current_date - 8)::text AS date')).rows[0].date;
        await db.query(`INSERT INTO registros_ponto (id,funcionario_id,data,entrada,created_at)
          VALUES ($1,$2,$3,'08:00',now() - interval '8 days')`, [captureId, employee, date]);
        await db.exec('SET LOCAL ROLE authenticated');
        const readEditFlag = async () => (await db.query("SELECT current_setting('kairopont.allow_historical_punch_edit', true) AS flag")).rows[0].flag;
        const previous = await readEditFlag();
        const saved = await offline(exitId, 'saida', captureId, `${date}T17:00:00-03:00`, location);
        assert.equal(saved.registro.entrada, '08:00:00');
        assert.equal(saved.registro.saida, '17:00:00');
        assert.equal(await readEditFlag(), previous ?? 'off');
      });
    });

    await t.test('the PJ exit and lunch request sync together and only approval changes the total', async () => {
      await as(employee, async () => {
        await db.exec('RESET ROLE');
        const occurred = await employeeShift();
        await db.exec('SET LOCAL ROLE authenticated');
        const reason = 'Fiquei no atendimento.';
        const result = await exitWithLunchRequest(occurred, ` ${reason} `);
        assert.equal(result.registro.saida, '17:00:00');
        assert.equal(result.registro.situacao_almoco_pj, 'pendente');
        assert.equal(getElapsedWorkMinutes(result.registro), 480);
        assert.equal((await db.query('SELECT justificativa FROM solicitacoes_almoco_pj')).rows.length, 0);

        const replay = await exitWithLunchRequest(occurred, reason, location);
        assert.equal(replay.registro.situacao_almoco_pj, 'pendente');
        assert.equal(replay.registro.saida_localizacao.status, 'captured');
        await db.exec('SAVEPOINT employee_review');
        await assert.rejects(decideLunchRequest(true), /restrita a administradores/);
        await db.exec('ROLLBACK TO employee_review');

        await setActor(admin);
        assert.deepEqual((await db.query('SELECT justificativa FROM solicitacoes_almoco_pj')).rows, [{ justificativa: reason }]);
        await decideLunchRequest(true);
        await decideLunchRequest(true);
        const approved = await lunchRequestRecord();
        assert.equal(approved.situacao_almoco_pj, 'aprovada');
        assert.equal(approved.saida, result.registro.saida);
        assert.equal(getElapsedWorkMinutes(approved), 540);
        await db.exec('SAVEPOINT second_decision');
        await assert.rejects(decideLunchRequest(false), /já foi analisado/);
        await db.exec('ROLLBACK TO second_decision');

        await db.exec('RESET ROLE');
        const { rows } = await db.query("SELECT admin_id FROM auditoria WHERE acao = 'decidir_solicitacao_almoco_pj'");
        assert.deepEqual(rows, [{ admin_id: admin }]);
      });
    });

    await t.test('blank reasons and CLT shifts are rejected and refusal keeps the discount', async () => {
      await as(employee, async () => {
        await db.exec('RESET ROLE');
        const occurred = await employeeShift('clt');
        await db.exec('SET LOCAL ROLE authenticated');
        await db.exec('SAVEPOINT clt_request');
        await assert.rejects(exitWithLunchRequest(occurred, 'Sem almoço.'), /jornada PJ aberta/);
        await db.exec('ROLLBACK TO clt_request');
        assert.equal((await records())[0].saida, null);
      });

      await as(employee, async () => {
        await db.exec('RESET ROLE');
        const occurred = await employeeShift();
        await db.exec('SET LOCAL ROLE authenticated');
        await db.exec('SAVEPOINT blank_reason');
        await assert.rejects(exitWithLunchRequest(occurred, ' \n\t '), /Informe uma justificativa/);
        await db.exec('ROLLBACK TO blank_reason');
        assert.equal((await records())[0].saida, null);
        await exitWithLunchRequest(occurred, 'Sem almoço.');
        await setActor(admin);
        await decideLunchRequest(false);
        const refused = await lunchRequestRecord();
        assert.equal(refused.situacao_almoco_pj, 'recusada');
        assert.equal(getElapsedWorkMinutes(refused), 480);
      });
    });

    await t.test('the official punch exists before coordinates arrive, with one result per marking', async () => {
      await as(employee, async () => {
        const id = await startCapture('entrada');
        const [pending] = await records();
        assert.equal(pending.id, id);
        assert.ok(pending.entrada);
        assert.equal(pending.entrada_localizacao.captura_id, captureId);
        assert.equal(await finishCapture(id, 'saida'), null);
        const saved = await finishCapture(id, 'entrada');
        assert.equal(saved.latitude, location.latitude);
        assert.equal(saved.captura_id, undefined);
        assert.equal(saved.secret, undefined);
        assert.equal(await finishCapture(id, 'entrada', { status: 'timeout' }), null);
        assert.equal(await startCapture('saida'), id);
        assert.equal((await finishCapture(id, 'saida', { status: 'timeout' })).status, 'timeout');
        const [final] = await records();
        assert.equal(final.entrada, pending.entrada);
        assert.deepEqual(final.entrada_localizacao, saved);
        assert.equal(final.saida_localizacao.status, 'timeout');
      });
    });

    await t.test('a capture cannot cross employee, expiry or administrative correction boundaries', async () => {
      await as(employee, async () => {
        const id = await startCapture('entrada');
        await setActor(other);
        assert.equal(await finishCapture(id, 'entrada'), null);
        await setActor(employee);
        assert.equal(await finishCapture(id, 'entrada', location, other), null);
        await db.exec('RESET ROLE');
        await db.exec("UPDATE registros_ponto SET entrada_localizacao = entrada_localizacao || jsonb_build_object('recorded_at', now() - interval '3 minutes')");
        await db.exec('SET LOCAL ROLE authenticated');
        assert.equal(await finishCapture(id, 'entrada'), null);
        await db.exec('RESET ROLE');
        await db.exec("UPDATE registros_ponto SET entrada = entrada + interval '1 second'");
        await db.exec('SET LOCAL ROLE authenticated');
        assert.equal(await finishCapture(id, 'entrada'), null);
        assert.deepEqual((await records())[0].entrada_localizacao, { status: 'adjusted' });
      });
      await as(null, () => assert.rejects(finishCapture(employee, 'entrada'), /permission denied/), 'anon');
    });

    await t.test('anonymous, inactive and other employees cannot punch for an employee', async () => {
      await as(null, () => assert.rejects(punch(employee, 'entrada'), /permission denied/), 'anon');
      await as(other, () => assert.rejects(punch(employee, 'entrada'), /inválido ou inativo/));
      await as(inactive, () => assert.rejects(punch(inactive, 'entrada'), /inválido ou inativo/));
    });
    await t.test('entry and exit persist distinct readings with server time and discard arbitrary metadata', async () => {
      await as(employee, async () => {
        await punch(employee, 'entrada');
        await punch(employee, 'saida', { ...location, latitude: 0, longitude: 0 });
        const [record] = await records();
        assert.equal(record.entrada_localizacao.latitude, location.latitude);
        assert.equal(record.saida_localizacao.latitude, 0);
        assert.equal(record.entrada_localizacao.accuracy, 15);
        assert.equal(record.entrada_localizacao.secret, undefined);
        assert.notEqual(record.entrada_localizacao.recorded_at, location.recorded_at);
        const clock = (await db.query("SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::time AS value")).rows[0].value;
        assert.equal(record.entrada, clock);
        assert.equal(record.saida, clock);
      });
    });
    await t.test('all failure states still save punches without client coordinates', async () => {
      for (const status of ['denied', 'timeout', 'unsupported', 'unavailable', 'not_collected']) {
        await as(employee, async () => {
          await punch(employee, 'entrada', { ...location, status });
          const [record] = await records();
          assert.equal(record.entrada_localizacao.status, status);
          assert.equal(record.entrada_localizacao.latitude, undefined);
        });
      }
    });
    await t.test('invalid location input rolls back without a partial punch', async () => {
      for (const invalid of [{ ...location, latitude: 91 }, { ...location, longitude: -181 }, { ...location, accuracy: -1 }, { status: 'captured' }, { ...location, latitude: '23' }, [], { status: 'invented' }]) {
        await as(employee, () => assert.rejects(punch(employee, 'entrada', invalid)));
        assert.equal((await records()).length, 0);
      }
    });
    await t.test('failure in the existing punch validation cannot leave location data behind', async () => {
      await as(employee, async () => {
        await punch(employee, 'entrada');
        await assert.rejects(punch(employee, 'entrada'), /Já existe/);
      });
      assert.equal((await records()).length, 0);
      await as(employee, () => assert.rejects(punch(employee, 'saida'), /Não há jornada/));
    });
    await t.test('yesterday CLT night shift and PJ shift receive exit location on their original row', async () => {
      for (const contract of ['pj', 'clt']) {
        await db.query('UPDATE funcionarios SET tipo_contrato=$1 WHERE id=$2', [contract, employee]);
        await db.query("INSERT INTO registros_ponto(funcionario_id,data,entrada,turno_trabalhado) VALUES($1,(now() AT TIME ZONE 'America/Sao_Paulo')::date-1,'22:00','turno3')", [employee]);
        // CLT fixture has a completed one-hour break even on a weekend.
        await db.exec("UPDATE registros_ponto SET saida_almoco='23:00',retorno_almoco='00:00'");
        await as(employee, async () => {
          await punch(employee, 'saida');
          const [record] = await records();
          assert.equal(record.saida_localizacao.status, 'captured');
          assert.ok(record.saida_data > record.data);
          assert.equal((await records()).length, 1);
        });
        await db.exec('DELETE FROM registros_ponto');
      }
    });
    await t.test('the revised policy preserves ordinary recent offline sync and replay', async () => {
      await db.exec(await readFile(new URL('../migrations/20261203170000_punch_policy.sql', import.meta.url), 'utf8'));
      await db.query("UPDATE funcionarios SET tipo_contrato='pj' WHERE id=$1", [employee]);
      await as(employee, async () => {
        const entry = (await db.query("SELECT clock_timestamp() - interval '95 hours' AS value")).rows[0].value;
        const exit = (await db.query("SELECT clock_timestamp() - interval '93 hours' AS value")).rows[0].value;
        const opened = await entryWithCommute(false, null, entry);
        assert.equal(opened.registro.veio_carro_proprio, false);
        const saved = await offline(exitId, 'saida', captureId, exit, { status: 'timeout' });
        assert.equal(saved.registro.id, captureId);
        const expiredTime = (await db.query("SELECT clock_timestamp() - interval '97 hours' AS value")).rows[0].value;
        const replay = await offline(captureId, 'entrada', captureId, expiredTime, location);
        assert.equal(replay.registro.id, captureId);
        assert.equal(replay.registro.entrada, opened.registro.entrada);
        assert.equal(replay.registro.veio_carro_proprio, false);
        assert.equal(replay.registro.entrada_localizacao.status, 'captured');
      });
    });
    await t.test('new offline marks expire and all employee entry APIs require a declaration', async () => {
      const expiredTime = (await db.query("SELECT clock_timestamp() - interval '97 hours' AS value")).rows[0].value;
      const expired = { code: '22023', detail: 'offline_sync_window_expired' };
      const requiresCommute = { code: '22023', detail: 'commute_required' };
      for (const attempt of [
        () => db.query("SELECT registrar_ponto($1,'entrada')", [employee]),
        () => punch(employee, 'entrada'),
        () => startCapture('entrada'),
        () => offline(captureId, 'entrada', captureId, null),
      ]) await as(employee, () => assert.rejects(attempt(), requiresCommute));
      await as(employee, () => assert.rejects(entryWithCommute(false, null, expiredTime), expired));
      await as(employee, () => assert.rejects(offline(exitId, 'saida', captureId, expiredTime), expired));
      await as(employee, () => assert.rejects(entryWithCommute(true, ' \t '), { code: '22023' }));
      await as(employee, () => assert.rejects(entryWithCommute(null, null), { code: '22023' }));
      assert.equal((await records()).length, 0);
    });
    await t.test('RLS isolates coordinates and direct writes remain forbidden', async () => {
      await db.query("INSERT INTO registros_ponto(funcionario_id,data,entrada,entrada_localizacao) VALUES($1,current_date,'08:00',$2)", [employee, location]);
      await as(other, async () => { assert.equal((await records()).length, 0); });
      await as(inactive, async () => { assert.equal((await records()).length, 0); });
      await as(admin, async () => { assert.equal((await records()).length, 1); });
      await as(employee, () => assert.rejects(db.query("UPDATE registros_ponto SET entrada_localizacao='{}'"), /permission denied/));
    });
    await t.test('administrative time corrections invalidate only the corresponding original location', async () => {
      await db.query("UPDATE registros_ponto SET saida='17:00',saida_data=data,saida_localizacao=$1", [location]);
      await db.exec("UPDATE registros_ponto SET entrada='09:00'");
      let [record] = await records();
      assert.deepEqual(record.entrada_localizacao, { status: 'adjusted' });
      assert.equal(record.saida_localizacao.status, 'captured');
      await db.exec("UPDATE registros_ponto SET saida='18:00'");
      [record] = await records();
      assert.deepEqual(record.saida_localizacao, { status: 'adjusted' });
    });
  } finally { await db.close(); }
});

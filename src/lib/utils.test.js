import test from 'node:test';
import assert from 'node:assert/strict';
import { formatEmployeeDocument, normalizeEmployeeDocument, validateEmployeeDocument } from '../../supabase/functions/_shared/employee-document.mjs';
import {
  addIsoDays,
  calcDailyTotal,
  calcElapsedDailyTotal,
  calcNightAdjustedMilliseconds,
  formatDate,
  formatPunchExitDate,
  getCreditedDailyMinutes,
  formatMinutesAsHours,
  getElapsedWorkMinutes,
  getExpectedShiftMinutes,
  getOvertimeMinutes,
  getPunchContract,
  getSaturdayScheduleNote,
  getTodayInSP,
  isValidDateRange,
  getMonthRangeForDateInSP,
  getWeekRangeForDateInSP,
  validateCPF,
} from './utils.js';

test('validates CPF check digits and rejects repeated digits', () => {
  assert.equal(validateCPF('529.982.247-25'), true);
  assert.equal(validateCPF('111.111.111-11'), false);
  assert.equal(validateCPF('123'), false);
});

test('formats CPF and CNPJ without dropping letters or leading zeros', () => {
  assert.equal(formatEmployeeDocument('52998224725'), '529.982.247-25');
  assert.equal(formatEmployeeDocument('04252011000110'), '04.252.011/0001-10');
  assert.equal(formatEmployeeDocument('12abc34501de35'), '12.ABC.345/01DE-35');
  assert.equal(normalizeEmployeeDocument('12.abc.345/01de-35'), '12ABC34501DE35');
  assert.equal(validateEmployeeDocument('529.982.247-25', 'pj'), true);
  assert.equal(validateEmployeeDocument('00.000.000/0000-00', 'pj'), false);
  assert.equal(validateEmployeeDocument('12.ABC.345/01DE-35', 'clt'), false);
});

test('formats calendar dates in São Paulo without shifting the day', () => {
  assert.equal(formatDate('2026-10-15'), '15/10/2026');
  assert.equal(formatDate('2026-10-15T00:00:00'), '15/10/2026');
});

test('uses the São Paulo date on both sides of midnight', () => {
  assert.equal(getTodayInSP(new Date('2026-11-12T02:59:59Z')), '2026-11-11');
  assert.equal(getTodayInSP(new Date('2026-11-12T03:00:00Z')), '2026-11-12');
});

test('punch reports use the recorded contract after the profile changes', () => {
  assert.equal(getPunchContract({ tipo_contrato: 'clt' }, 'pj'), 'clt');
  assert.equal(getPunchContract({ tipo_contrato: 'pj' }, 'clt'), 'pj');
});

test('a completed fixed night shift earns the published eight hours without crediting early exits', () => {
  const record = { data: '2026-11-10', entrada: '14:00:00', saida: '22:52:00', turno_trabalhado: 'turno3' };
  assert.equal(getCreditedDailyMinutes(record), 480);
  assert.equal(getExpectedShiftMinutes(record), 480);
  assert.ok(getCreditedDailyMinutes({ ...record, saida: '22:51:59' }) < 480);
  assert.ok(getCreditedDailyMinutes({ ...record, entrada: '14:00:01' }) < 480);
});

test('shared overtime calculation credits all completed holiday work', () => {
  const record = { data: '2026-10-12', entrada: '08:00:00', saida: '17:00:00', turno_trabalhado: 'turno2' };
  assert.equal(getOvertimeMinutes(record, 'turno2'), 0);
  assert.equal(getOvertimeMinutes(record, 'turno2', true), 480);
  assert.equal(getOvertimeMinutes({ ...record, saida: null }, 'turno2', true), 0);
});

test('advances calendar days across leap days and year boundaries', () => {
  assert.equal(addIsoDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addIsoDays('2024-02-28', 2), '2024-03-01');
  assert.equal(addIsoDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addIsoDays('2027-01-01', -1), '2026-12-31');
});

test('exports an exit date only for a recorded exit', () => {
  const record = { data: '2026-12-31', saida: null, saida_data: null };
  assert.equal(formatPunchExitDate(record), '');
  assert.equal(formatPunchExitDate({ ...record, saida: '18:00:00' }), 'Mesmo dia');
  assert.equal(formatPunchExitDate({ ...record, saida: '01:00:00', saida_data: '2027-01-01' }), '01/01/2027');
});

test('builds Monday-to-Sunday ranges across month and year boundaries', () => {
  assert.deepEqual(getWeekRangeForDateInSP('2026-01-01'), {
    start: '2025-12-29', end: '2026-01-04',
  });
  assert.deepEqual(getWeekRangeForDateInSP('2026-10-18'), {
    start: '2026-10-12', end: '2026-10-18',
  });
});

test('builds month ranges including leap years', () => {
  assert.deepEqual(getMonthRangeForDateInSP('2024-02-15'), {
    start: '2024-02-01', end: '2024-02-29',
  });
  assert.deepEqual(getMonthRangeForDateInSP('2026-02-15'), {
    start: '2026-02-01', end: '2026-02-28',
  });
});

test('validates custom date ranges and rejects reversed or impossible dates', () => {
  assert.equal(isValidDateRange('2026-10-01', '2026-10-17'), true);
  assert.equal(isValidDateRange('2026-10-17', '2026-10-17'), true);
  assert.equal(isValidDateRange('2026-10-18', '2026-10-17'), false);
  assert.equal(isValidDateRange('2026-02-29', '2026-03-01'), false);
  assert.equal(isValidDateRange('', '2026-10-17'), false);
});

test('keeps a 59-minute remainder instead of rounding it to a full hour', () => {
  assert.equal(formatMinutesAsHours(59), '0h 59min');
  assert.equal(formatMinutesAsHours(119), '1h 59min');
  assert.equal(formatMinutesAsHours(120), '2h');
});

test('applies the reduced night-hour credit only to work inside the night window', () => {
  assert.equal(calcNightAdjustedMilliseconds('2026-10-15', '21:00', '2026-10-15', '22:00'), 60 * 60 * 1000);
  assert.equal(calcNightAdjustedMilliseconds('2026-10-15', '22:00', '2026-10-15', '23:00'), 60 * 60 * 1000 * 8 / 7);
});

test('computes CLT hours using the fixed lunch window for a weekday', () => {
  assert.equal(calcDailyTotal({
    data: '2026-10-15', entrada: '08:00:00', saida: '17:00:00',
    saida_almoco: null, retorno_almoco: null, turno_trabalhado: 'turno1',
  }), '8h');
});

test('computes PJ elapsed hours across midnight and subtracts a marked break', () => {
  const record = {
    data: '2026-10-15', entrada: '22:00:00', saida: '06:00:00', saida_data: '2026-10-16',
    saida_almoco: '02:00:00', retorno_almoco: '03:00:00',
  };
  assert.equal(getElapsedWorkMinutes(record), 7 * 60);
  assert.equal(calcElapsedDailyTotal(record), '7h');
  assert.equal(calcElapsedDailyTotal({ ...record, saida_almoco: null, retorno_almoco: null }), '7h');
  assert.equal(calcElapsedDailyTotal({ ...record, retorno_almoco: '03:30:00' }), '6h 30min');
});

test('deducts a minimum hour when the PJ shift exceeds six hours', () => {
  const record = { data: '2026-10-15', entrada: '08:00:24' };
  assert.equal(calcElapsedDailyTotal({ ...record, saida: '14:00:24' }), '6h');
  assert.equal(calcElapsedDailyTotal({ ...record, saida: '14:01:24' }), '5h 1min');
  assert.equal(calcElapsedDailyTotal({ ...record, saida: '17:00:24' }), '8h');
  assert.equal(calcElapsedDailyTotal({
    ...record, saida: '14:01:24', saida_almoco: '12:00:00', retorno_almoco: '12:30:00',
  }), '5h 1min');
});

test('all configured shifts expect eight hours on weekdays and four on Saturday', () => {
  const dates = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17'];
  const weeklyMinutes = dates.reduce((sum, data) => sum + getExpectedShiftMinutes({ data }, 'turno3'), 0);
  assert.equal(weeklyMinutes, 44 * 60);
});

test('configured turno 2 adds up to 44 credited hours from Monday through Saturday', () => {
  const dates = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17'];
  const weeklyMinutes = dates.reduce((sum, data) => sum + getExpectedShiftMinutes({ data }, 'turno2'), 0);
  assert.ok(Math.abs(weeklyMinutes - 44 * 60) < 1);
});

test('credits all time worked on Saturdays from December 2026 as overtime', () => {
  const worked = { entrada: '08:00:00', saida: '13:00:00', turno_trabalhado: 'turno2' };
  const previous = { ...worked, data: '2026-11-28' };
  const current = { ...worked, data: '2026-12-05' };
  assert.equal(getExpectedShiftMinutes(previous), 240);
  assert.equal(getOvertimeMinutes(previous), 60);
  assert.equal(getExpectedShiftMinutes(current), 0);
  assert.equal(getExpectedShiftMinutes({ data: current.data }), 0);
  assert.equal(getOvertimeMinutes(current), 300);
  assert.equal(getOvertimeMinutes(current, 'turno2', true), 300);
  assert.equal(getOvertimeMinutes({ ...current, saida: null }), 0);
  assert.equal(getExpectedShiftMinutes({ ...current, data: '2026-12-01' }), 480);
  assert.equal(getExpectedShiftMinutes({ ...current, data: '2026-12-04' }), 480);
  assert.equal(getExpectedShiftMinutes({ ...current, data: '2026-12-06' }), null);
});

test('Saturday report notices follow the first affected Saturday and the report period', () => {
  assert.match(getSaturdayScheduleNote('2026-11-01', '2026-11-30'), /4h/);
  const december = getSaturdayScheduleNote('2026-12-01', '2026-12-31');
  assert.match(december, /05\/12\/2026/);
  assert.doesNotMatch(december, /4h/);
  assert.match(getSaturdayScheduleNote('2026-11-28', '2026-12-05'), /4h.*05\/12\/2026/);
});

test('Saturday overtime excludes a recorded break and credits an overnight Saturday shift', () => {
  const withBreak = {
    data: '2026-12-05', entrada: '08:00:00', saida_almoco: '12:00:00', retorno_almoco: '13:00:00', saida: '16:00:00',
  };
  const overnight = { data: '2026-12-05', entrada: '21:00:00', saida_data: '2026-12-06', saida: '01:30:00', turno_trabalhado: 'turno3' };
  assert.equal(getOvertimeMinutes(withBreak), 420);
  assert.equal(getOvertimeMinutes(overnight), 300);
});

test('only an approved PJ request waives the minimum lunch deduction', () => {
  const overnight = { data: '2026-11-28', entrada: '15:40:00', saida: '00:46:00', saida_data: '2026-11-29' };
  const daytime = { data: '2026-11-29', entrada: '08:00:00', saida: '17:00:00' };
  assert.equal(calcElapsedDailyTotal(overnight), '8h 6min');
  for (const status of [null, 'pendente', 'recusada']) {
    assert.equal(calcElapsedDailyTotal({ ...daytime, situacao_almoco_pj: status }), '8h');
  }
  assert.equal(calcElapsedDailyTotal({ ...daytime, situacao_almoco_pj: 'aprovada' }), '9h');
  assert.equal(calcElapsedDailyTotal({ ...daytime, saida_almoco: '12:00:00', retorno_almoco: '12:30:00', situacao_almoco_pj: 'aprovada' }), '8h');
  assert.equal(calcElapsedDailyTotal({ ...overnight, saida_almoco: '23:50:00', retorno_almoco: '00:20:00' }), '8h 6min');
  assert.equal(calcElapsedDailyTotal({ ...overnight, data: '2026-11-27', saida_data: '2026-11-28' }), '8h 6min');
});

test('does not calculate completed daily totals for open shifts', () => {
  assert.equal(calcElapsedDailyTotal({ data: '2026-10-15', entrada: '08:00:00' }), '—');
});

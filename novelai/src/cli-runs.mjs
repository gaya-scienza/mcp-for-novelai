/**
 * Local run records of `nai generate`: one per caller key, under <cliDir>/runs, so a retried or resumed command never
 * prepares or pays twice for the same key.
 *
 * A run is two files, each written once and never replaced:
 *   <id>.json          {format, intent, createdAt, prepared}: the frozen prepare result and an HMAC of the intent;
 *   <id>.receipt.json  {format, enqueuedAt, receipt}: the frozen enqueue receipt.
 * <id> is a SHA-256 of the key and `intent` an HMAC-SHA-256 of the recipeHash of the intent keyed with the key, so neither the
 * key nor the prompts are stored (and the intent hash cannot be tested against guesses without the key). `prepared`
 * is stored as prepare() returned it; it must not hold prompt text or the key.
 *
 * Each file is written to a temporary name beside it and hard-linked to its final name: the link fails with EEXIST if
 * the name exists, so creation is atomic and exclusive, a reader never sees half a file, and nothing is left to unlock
 * after a crash. Concurrent callers with one key share the first record and the first receipt. Two of them may both
 * call enqueue before either receipt is frozen; the host's own idempotency (same request key) decides what is paid.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { recipeHash } from './recipe-queue.mjs';
import { CliUsageError } from './cli-spec.mjs';

const RECORD_FORMAT = 'nai-run/1';
const RECEIPT_FORMAT = 'nai-run-receipt/1';
const MAX_KEY_LENGTH = 120;

/** A run record that cannot be read or written. `receipt` is set when enqueue returned one that could not be frozen. */
export class RunRecordError extends Error {
  constructor(code, message, { cause, receipt } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'RunRecordError'; this.code = code;
    if (receipt !== undefined) this.receipt = receipt;
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkKey(key) {
  if (typeof key !== 'string' || !key.trim() || key.length > MAX_KEY_LENGTH || /[\x00-\x1f\x7f]/.test(key) || !key.isWellFormed())
    throw new CliUsageError(`The run key must be a non-empty string of at most ${MAX_KEY_LENGTH} characters.`);
}

/** The run id and the files of `key` in `cliDir`. */
export function runFiles(cliDir, key) {
  if (typeof cliDir !== 'string' || !path.isAbsolute(cliDir)) throw new TypeError('cliDir must be an absolute path.');
  checkKey(key);
  const id = createHash('sha256').update(`nai-run-key\0${key}`).digest('hex');
  const dir = path.join(cliDir, 'runs');
  return { id, dir, record: path.join(dir, `${id}.json`), receipt: path.join(dir, `${id}.receipt.json`) };
}

const intentHash = (key, intent) => createHmac('sha256', key).update(recipeHash(intent)).digest('hex');

/** Creates `file` with `value` unless it exists: true when this call created it, false when it was already there. */
async function createOnce(file, value) {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); }
    finally { await handle.close(); }
    await link(temporary, file);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/** The parsed file, or null when it does not exist. */
async function readOnce(file, format, valid) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw new RunRecordError('run_record_unreadable', `The run record ${path.basename(file)} cannot be read (${error?.code ?? 'error'}).`, { cause: error });
  }
  let value;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!object(value) || value.format !== format || !valid(value)) throw new RunRecordError('run_record_corrupt', `The run record ${path.basename(file)} is not a valid ${format} record.`);
  return value;
}

const validPrepared = prepared => object(prepared) && Array.isArray(prepared.items) && prepared.items.length > 0
  && prepared.items.every(object) && Array.isArray(prepared.warnings);
const validReceipt = receipt => object(receipt) && typeof receipt.batchId === 'string' && receipt.batchId !== '';
const readRecord = file => readOnce(file, RECORD_FORMAT, value => typeof value.intent === 'string' && validPrepared(value.prepared));
const readReceipt = file => readOnce(file, RECEIPT_FORMAT, value => validReceipt(value.receipt));

/**
 * Runs one generation idempotently per `key`.
 * - `intent`: the raw request (input draft, explicit options, group/prefix …); undefined resumes an existing run only.
 * - `prepare()` → {items:[{name, recipeId, recipeRevision, inputHash, …}], warnings:[…], styles?, group?, prefix?,
 *   interval?}; called only when the key has no record yet. Its value is frozen before anything is paid. Warnings are
 *   only reported (they stay in `prepared`); they never hold the run back.
 * - `enqueue(prepared, key)` → {batchId, …}; always use this key for host deduplication.
 *
 * A frozen record is never prepared again and a frozen receipt is never enqueued again: a retry or resume neither
 * re-reads the library nor re-resolves default styles. The receipt is read before the record; since the record is
 * always frozen first, a receipt without a record is damage, never something to pair with a new request.
 *
 * Returns {prepared, receipt, resumed, reused}; resumed: the record existed before this call; reused: the receipt was
 * already frozen. Throws CliUsageError (run_key_conflict, run_not_found), RunRecordError (run_record_unwritable:
 * nothing enqueued; run_record_failed: enqueued but not frozen, carries `receipt`, a retry with the key enqueues it
 * again and the host returns the same batch; run_receipt_unknown, run_record_unreadable, run_record_corrupt), or
 * whatever prepare/enqueue throw.
 */
export async function runGeneration({ cliDir, key, intent, prepare, enqueue }) {
  const files = runFiles(cliDir, key);
  const hash = intent === undefined ? undefined : intentHash(key, intent);

  const frozen = await readReceipt(files.receipt);
  let record = await readRecord(files.record);
  if (frozen && !record) throw new RunRecordError('run_record_corrupt', 'The run has an enqueue receipt but no run record.');
  const resumed = record !== null;
  if (!record) {
    if (hash === undefined) throw new CliUsageError('No run was started with this key; give the request to start one.', 'run_not_found');
    const prepared = await prepare();
    if (!validPrepared(prepared)) throw new TypeError('prepare() must return {items:[…], warnings:[…]} with at least one item.');
    const fresh = { format: RECORD_FORMAT, intent: hash, createdAt: new Date().toISOString(), prepared };
    let created;
    try { await mkdir(files.dir, { recursive: true, mode: 0o700 }); created = await createOnce(files.record, fresh); }
    catch (error) { throw new RunRecordError('run_record_unwritable', `The run record could not be written (${error?.code ?? 'error'}). Nothing was enqueued.`, { cause: error }); }
    // When another caller froze this key first, its record wins and ours is dropped.
    record = created ? fresh : await readRecord(files.record);
    if (!record) throw new RunRecordError('run_record_unreadable', 'The run record disappeared while it was being created.');
  }
  if (hash !== undefined && record.intent !== hash)
    throw new CliUsageError('This run key was already used for a different request. Use a new key, or resume the earlier run without a request.', 'run_key_conflict');

  const { prepared } = record;
  if (frozen) return { prepared, receipt: frozen.receipt, resumed, reused: true };
  const receipt = await enqueue(prepared, key);
  if (!validReceipt(receipt)) throw new RunRecordError('run_receipt_unknown', 'The enqueue answer has no batchId. Retry only with the same key.');
  try {
    if (await createOnce(files.receipt, { format: RECEIPT_FORMAT, enqueuedAt: new Date().toISOString(), receipt })) return { prepared, receipt, resumed, reused: false };
    // Another caller froze a receipt first: that one is the run's receipt.
    const first = await readReceipt(files.receipt);
    if (!first) throw new Error('the receipt record disappeared');
    return { prepared, receipt: first.receipt, resumed, reused: true };
  } catch (error) {
    throw new RunRecordError('run_record_failed', `Enqueued as batch ${receipt.batchId}, but its run record could not be written (${error?.code ?? error?.message ?? 'error'}). Retry with the same key: the host's request key makes the retry return this batch.`, { cause: error, receipt });
  }
}

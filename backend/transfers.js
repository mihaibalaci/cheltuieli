/**
 * Inter-account transfer detection.
 *
 * Moving money between your own accounts is not income and not spending — it is
 * the same euro changing pockets. Counting either leg distorts every total, so
 * both legs get flagged with is_transfer = 1 and excluded from reports.
 *
 * Two independent detectors run, because neither alone is sufficient:
 *
 *   1. Text matching — one of your own account numbers appears in the
 *      description or counterparty. Catches most SEPA transfers, which quote the
 *      other side's IBAN, but misses transfers where the bank omits it.
 *
 *   2. Pair matching — a debit on one of your accounts and a credit on another
 *      for the identical amount within a few days. Catches what the text misses,
 *      including the leg that lands in an account whose statement says only
 *      "Personal account".
 *
 * Detection is idempotent: a re-run recomputes flags from scratch rather than
 * accumulating, so adding an account later fixes historical data.
 */

const MIN_NEEDLE_LENGTH = 6;

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

/**
 * Build the set of strings that identify one of your own accounts inside a
 * transaction description.
 *
 * Accounts may be stored either as a full IBAN (NL56ABNA0865474001) or as the
 * bare ABN AMRO account number (865474001), while statements can quote either
 * form. Generating both directions means detection works regardless of which
 * format the user entered.
 */
function ibanNeedles(iban) {
  const normalized = normalizeText(iban);
  if (!normalized) return [];
  const needles = new Set();
  if (normalized.length >= MIN_NEEDLE_LENGTH) needles.add(normalized);

  // Trailing digit block of an IBAN is the domestic account number
  const trailing = normalized.match(/(\d+)$/);
  if (trailing) {
    const digits = trailing[1];
    if (digits.length >= MIN_NEEDLE_LENGTH) needles.add(digits);
    const stripped = digits.replace(/^0+/, '');
    if (stripped.length >= MIN_NEEDLE_LENGTH) needles.add(stripped);
  }
  return [...needles];
}

function buildOwnAccountNeedles(db) {
  const rows = db.prepare('SELECT id, iban FROM accounts').all();
  const needles = [];
  for (const row of rows) {
    for (const needle of ibanNeedles(row.iban)) {
      needles.push({ accountId: row.id, needle });
    }
  }
  return needles;
}

/**
 * Text detector for a single parsed transaction, used at import time.
 * `ownNeedles` comes from buildOwnAccountNeedles.
 *
 * A transaction only counts as a transfer when it references an account OTHER
 * than the one it belongs to — a statement line that merely repeats its own
 * account number is an ordinary payment, not a transfer.
 */
function detectIsTransferByText(tx, ownNeedles, accountId = null) {
  const haystack = normalizeText(`${tx.description || ''} ${tx.counterparty || ''}`);
  if (!haystack) return 0;
  for (const { accountId: ownerId, needle } of ownNeedles) {
    if (accountId != null && ownerId === accountId) continue;
    if (haystack.includes(needle)) return 1;
  }
  return 0;
}

function daysBetween(isoA, isoB) {
  const a = Date.parse(isoA + 'T00:00:00Z');
  const b = Date.parse(isoB + 'T00:00:00Z');
  if (isNaN(a) || isNaN(b)) return Infinity;
  return Math.abs(a - b) / 86400000;
}

function amountKey(tx) {
  return `${tx.currency || 'EUR'}|${Math.round(tx.amount * 100)}`;
}

// Wording banks use for moving money between accounts rather than paying someone.
const TRANSFER_HINTS = [
  'overboeking', 'eigen rekening', 'eigen spaarrekening', 'spaarrekening',
  'personal account', 'own account', 'internal transfer', 'transfer',
  'bijschrijving', 'naar sparen', 'from savings', 'to savings',
];

function looksLikeTransferText(tx) {
  const text = `${tx.description || ''} ${tx.counterparty || ''}`.toLowerCase();
  return TRANSFER_HINTS.some(hint => text.includes(hint));
}

function normalizeCounterparty(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Guard against pairing on numeric coincidence alone.
 *
 * Matching amount and date is not enough: a €100 grocery debit and a €100
 * interest credit landing the same day would pair, silently erasing real
 * spending. A genuine transfer leaves corroborating traces — the two legs name
 * the same party (usually you), one side names nobody, or the wording says
 * "overboeking"/"personal account". Two clearly different external counterparties
 * mean two unrelated transactions.
 */
function pairIsCorroborated(debit, credit) {
  const a = normalizeCounterparty(debit.counterparty);
  const b = normalizeCounterparty(credit.counterparty);
  if (!a || !b) return true;             // one side unidentified
  if (a === b) return true;              // same party on both legs
  if (a.includes(b) || b.includes(a)) return true;
  return looksLikeTransferText(debit) || looksLikeTransferText(credit);
}

/**
 * Recompute is_transfer for every transaction that belongs to a known account.
 *
 * Rows with no account_id are left alone: without knowing which account they
 * belong to we cannot tell an internal move from an external payment, and
 * guessing would silently drop real spending from the totals.
 *
 * Returns counts so callers can report what changed.
 */
function redetectTransfers(db, { matchDays = 3 } = {}) {
  const ownNeedles = buildOwnAccountNeedles(db);
  const ownAccountIds = new Set(db.prepare('SELECT id FROM accounts').all().map(a => a.id));

  const rows = db.prepare(`
    SELECT id, date, amount, currency, description, counterparty, transaction_type, account_id
    FROM transactions
    WHERE account_id IS NOT NULL
    ORDER BY date ASC, id ASC
  `).all();

  const flagged = new Map(); // transaction id -> transfer_pair_id (null when unpaired)

  // Pass 1 — text matching
  for (const row of rows) {
    if (detectIsTransferByText(row, ownNeedles, row.account_id)) {
      flagged.set(row.id, null);
    }
  }

  // Pass 2 — pair matching between two different own accounts
  const creditsByAmount = new Map();
  for (const row of rows) {
    if (row.transaction_type !== 'credit') continue;
    if (!ownAccountIds.has(row.account_id)) continue;
    const key = amountKey(row);
    if (!creditsByAmount.has(key)) creditsByAmount.set(key, []);
    creditsByAmount.get(key).push(row);
  }

  const consumed = new Set();
  let pairSeq = 0;
  const pairs = [];

  for (const debit of rows) {
    if (debit.transaction_type !== 'debit') continue;
    if (!ownAccountIds.has(debit.account_id)) continue;
    if (consumed.has(debit.id)) continue;

    const candidates = creditsByAmount.get(amountKey(debit)) || [];
    // Prefer the closest date so chains of equal-value transfers pair up sensibly
    let best = null;
    let bestDistance = Infinity;
    for (const credit of candidates) {
      if (consumed.has(credit.id)) continue;
      if (credit.account_id === debit.account_id) continue;
      const distance = daysBetween(debit.date, credit.date);
      if (distance > matchDays) continue;
      if (!pairIsCorroborated(debit, credit)) continue;
      if (distance < bestDistance) {
        best = credit;
        bestDistance = distance;
      }
    }
    if (!best) continue;

    pairSeq++;
    consumed.add(debit.id);
    consumed.add(best.id);
    flagged.set(debit.id, pairSeq);
    flagged.set(best.id, pairSeq);
    pairs.push({ pairId: pairSeq, debitId: debit.id, creditId: best.id });
  }

  // Apply atomically: reset in-scope rows, then write the freshly computed flags
  const reset = db.prepare('UPDATE transactions SET is_transfer = 0, transfer_pair_id = NULL WHERE account_id IS NOT NULL');
  const setFlag = db.prepare('UPDATE transactions SET is_transfer = 1, transfer_pair_id = ? WHERE id = ?');

  db.transaction(() => {
    reset.run();
    for (const [id, pairId] of flagged) {
      setFlag.run(pairId, id);
    }
  })();

  return {
    flagged: flagged.size,
    paired: pairs.length * 2,
    pairs: pairs.length,
    scanned: rows.length,
    matchDays,
  };
}

module.exports = {
  normalizeText,
  ibanNeedles,
  buildOwnAccountNeedles,
  detectIsTransferByText,
  pairIsCorroborated,
  redetectTransfers,
};

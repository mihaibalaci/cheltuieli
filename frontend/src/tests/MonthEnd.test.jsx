import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import MonthEnd from '../pages/MonthEnd';

const balancedAccount = {
  id: 1, name: 'Current Account', color: '#3b82f6', iban: '865474001',
  currency: 'EUR', currencies: ['EUR'],
  opening_balance: 1200, closing_balance: 1050,
  money_in: 50, money_out: 200, net_flow: -150,
  external_spend: 200, external_income: 50, internal_in: 0, internal_out: 0,
  derived_closing: 1050, difference: 0, reconciled: true,
  transactions: 2, has_statement_balances: true,
};

const mismatchedAccount = {
  id: 2, name: 'Savings', color: '#22c55e', iban: '869898825',
  currency: 'EUR', currencies: ['EUR'],
  opening_balance: 9200, closing_balance: 11572.99,
  money_in: 7062.99, money_out: 4690, net_flow: 2372.99,
  external_spend: 0, external_income: 62.99, internal_in: 7000, internal_out: 4690,
  derived_closing: 11572.99, difference: 0, reconciled: true,
  transactions: 17, has_statement_balances: true,
};

const unknownAccount = {
  id: 3, name: 'Rent Deposit', color: '#f59e0b', iban: '880287152',
  currency: 'EUR', currencies: [],
  opening_balance: null, closing_balance: null,
  money_in: 0, money_out: 0, net_flow: 0,
  external_spend: 0, external_income: 0, internal_in: 0, internal_out: 0,
  derived_closing: null, difference: null, reconciled: null,
  transactions: 0, has_statement_balances: false,
};

const baseResponse = {
  period: '2026-01',
  period_start: '2026-01-01',
  period_end: '2026-01-31',
  accounts: [balancedAccount, mismatchedAccount, unknownAccount],
  totals: {
    total_balance: 12622.99,
    accounts_with_balance: 2,
    accounts_missing_balance: 1,
    money_in: 7112.99,
    money_out: 4890,
    external_spend: 200,
    external_income: 112.99,
    internal_moved: 4690,
    unreconciled: 0,
    mixed_currency: false,
    currencies: ['EUR'],
  },
};

vi.mock('../utils/api.js', () => ({
  api: {
    getPeriods: vi.fn().mockResolvedValue([{ period: '2026-01', year: '2026', month: '01', count: 20 }]),
    getReconciliation: vi.fn(),
    redetectTransfers: vi.fn().mockResolvedValue({ flagged: 17, pairs: 2, scanned: 20, paired: 4, matchDays: 3 }),
  },
}));

import { api } from '../utils/api.js';

beforeEach(() => {
  vi.clearAllMocks();
  api.getReconciliation.mockResolvedValue(baseResponse);
  api.getPeriods.mockResolvedValue([{ period: '2026-01', year: '2026', month: '01', count: 20 }]);
  api.redetectTransfers.mockResolvedValue({ flagged: 17, pairs: 2, scanned: 20, paired: 4, matchDays: 3 });
});

describe('MonthEnd reconciliation page', () => {
  it('headlines the total money in the bank', async () => {
    render(<MonthEnd />);
    expect(await screen.findByText(/total money in the bank/i)).toBeInTheDocument();
    // Shown twice on purpose: the headline card and the table footer total
    expect(screen.getAllByText('€12,622.99')).toHaveLength(2);
  });

  it('separates real spending from internal movement', async () => {
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText(/moved internally/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/€200.00 actually spent/i)).toBeInTheDocument();
  });

  it('lists every account with its closing balance', async () => {
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText('Current Account')).toBeInTheDocument();
    });
    expect(screen.getByText('Savings')).toBeInTheDocument();
    expect(screen.getByText('Rent Deposit')).toBeInTheDocument();
    expect(screen.getAllByText('balanced').length).toBe(2);
    expect(screen.getByText(/no balance/i)).toBeInTheDocument();
  });

  it('warns when an account has no statement balance', async () => {
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText(/1 account without a statement balance/i)).toBeInTheDocument();
    });
  });

  it('warns when accounts do not reconcile', async () => {
    api.getReconciliation.mockResolvedValue({
      ...baseResponse,
      accounts: [
        { ...balancedAccount, closing_balance: 600, derived_closing: 1040, difference: -440, reconciled: false },
        mismatchedAccount,
        unknownAccount,
      ],
      totals: { ...baseResponse.totals, unreconciled: 1 },
    });
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText(/do not add up/i)).toBeInTheDocument();
    });
    expect(screen.getByText('mismatch')).toBeInTheDocument();
    expect(screen.getByText('-€440.00')).toBeInTheDocument();
  });

  it('flags a mixed-currency total as a raw sum', async () => {
    api.getReconciliation.mockResolvedValue({
      ...baseResponse,
      totals: { ...baseResponse.totals, mixed_currency: true, currencies: ['EUR', 'RON'] },
    });
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText(/not currency-converted/i)).toBeInTheDocument();
    });
  });

  it('re-runs transfer detection on demand', async () => {
    render(<MonthEnd />);
    await waitFor(() => {
      expect(screen.getByText(/re-detect transfers/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(/re-detect transfers/i).closest('button'));
    await waitFor(() => {
      expect(api.redetectTransfers).toHaveBeenCalled();
      expect(screen.getByText(/17 transfers flagged/i)).toBeInTheDocument();
    });
    // Reloads so the table reflects the new flags
    expect(api.getReconciliation).toHaveBeenCalledTimes(2);
  });

  it('requests the selected period', async () => {
    render(<MonthEnd />);
    await waitFor(() => {
      expect(api.getReconciliation).toHaveBeenCalledWith({ year: '2026', month: '01' });
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import Spending from '../pages/Spending';

vi.mock('../utils/api.js', () => ({
  api: {
    getPeriods: vi.fn().mockResolvedValue([{ period: '2026-01', year: '2026', month: '01', count: 20 }]),
    getSpendDetail: vi.fn().mockResolvedValue({
      period: '2026-01',
      totals: {
        total_spent: 460,
        transaction_count: 7,
        vendor_count: 3,
        uncategorized_total: 60,
        uncategorized_count: 2,
      },
      internalTransfers: { total: 4690, count: 16 },
      vendors: [
        { vendor: 'Albert Heijn', total: 300, count: 4, avg_amount: 75, first_date: '2026-01-02', last_date: '2026-01-28', category_name: 'Groceries', category_color: '#22c55e', category_icon: '🛒', share: 65.2 },
        { vendor: 'Spotify', total: 100, count: 1, avg_amount: 100, first_date: '2026-01-05', last_date: '2026-01-05', category_name: null, category_color: null, category_icon: null, share: 21.7 },
        { vendor: 'Coolblue', total: 60, count: 2, avg_amount: 30, first_date: '2026-01-11', last_date: '2026-01-19', category_name: null, category_color: null, category_icon: null, share: 13.1 },
      ],
      byCategory: [
        { id: 1, name: 'Groceries', color: '#22c55e', icon: '🛒', parent_name: null, total: 300, count: 4, share: 65.2 },
        { id: null, name: null, color: null, icon: null, parent_name: null, total: 160, count: 3, share: 34.8 },
      ],
      byAccount: [
        { id: 1, name: 'Current Account', color: '#3b82f6', total: 400, count: 6, share: 87 },
        { id: 2, name: 'Savings', color: '#22c55e', total: 60, count: 1, share: 13 },
      ],
    }),
    getRecurring: vi.fn().mockResolvedValue({
      recurring: [
        {
          vendor: 'Spotify', category_name: 'Subscriptions', category_color: '#84cc16', category_icon: '📱',
          charge_count: 6, month_count: 6, typical_amount: 11.49, min_amount: 10.99, max_amount: 11.99,
          total: 68.94, last_charge: '2026-01-05', last_amount: 11.99, variability: 0.04,
          cadence: 'monthly', active: true,
        },
        {
          vendor: 'OldGym', category_name: null, category_color: null, category_icon: null,
          charge_count: 4, month_count: 4, typical_amount: 29.5, min_amount: 29.5, max_amount: 29.5,
          total: 118, last_charge: '2025-06-01', last_amount: 29.5, variability: 0,
          cadence: 'monthly', active: false,
        },
      ],
      summary: { count: 2, active_count: 1, monthly_estimate: 11.49, annual_estimate: 137.88 },
    }),
  },
}));

import { api } from '../utils/api.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Spending page', () => {
  it('shows external spend separately from internal transfers', async () => {
    render(<Spending />);
    expect(await screen.findByText('€460.00')).toBeInTheDocument();
    expect(screen.getByText(/external spend/i)).toBeInTheDocument();
    expect(screen.getByText(/moved between accounts/i)).toBeInTheDocument();
    expect(screen.getByText('€4,690.00')).toBeInTheDocument();
    expect(screen.getByText(/not counted as spending/i)).toBeInTheDocument();
  });

  it('lists vendors with totals and payment counts', async () => {
    render(<Spending />);
    expect(await screen.findByText('Albert Heijn')).toBeInTheDocument();
    expect(screen.getByText('Coolblue')).toBeInTheDocument();
    // Appears in both the vendor table and the category breakdown
    expect(screen.getAllByText('€300.00').length).toBeGreaterThanOrEqual(1);
  });

  it('filters the vendor list by name', async () => {
    render(<Spending />);
    await screen.findByText('Albert Heijn');
    fireEvent.change(screen.getByPlaceholderText(/filter vendors/i), { target: { value: 'cool' } });
    expect(screen.getByText('Coolblue')).toBeInTheDocument();
    expect(screen.queryByText('Albert Heijn')).not.toBeInTheDocument();
  });

  it('surfaces uncategorized spending', async () => {
    render(<Spending />);
    expect(await screen.findByText(/2 payments need a category/i)).toBeInTheDocument();
  });

  it('renders detected subscriptions with a monthly estimate', async () => {
    render(<Spending />);
    expect(await screen.findByText(/subscriptions & recurring charges/i)).toBeInTheDocument();
    // Once in the header estimate, once as the row's typical amount
    expect(screen.getAllByText('€11.49').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('€137.88')).toBeInTheDocument();
  });

  it('marks an inactive recurring charge as likely cancelled', async () => {
    render(<Spending />);
    expect(await screen.findByText('OldGym')).toBeInTheDocument();
    expect(screen.getByText(/likely cancelled/i)).toBeInTheDocument();
  });

  it('requests the selected period', async () => {
    render(<Spending />);
    await waitFor(() => {
      expect(api.getSpendDetail).toHaveBeenCalledWith({ year: '2026', month: '01' });
    });
  });
});

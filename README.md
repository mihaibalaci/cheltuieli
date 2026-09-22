# Cheltuieli
### Personal Finance Tracker

A self-hosted web app to import, categorize, and analyze your bank transactions.
Multi-account aware with smart income/spending logic. Designed for Proxmox LXC deployment.

## Features

- Import ABN AMRO exports: CSV (tab-delimited), Excel (.xlsx), MT940
- Captures the statement's running balance (`startsaldo`/`endsaldo`), so "money in the bank" is the bank's own figure, not a derived sum
- Auto-categorize via keyword rules
- Multi-account support with a designated salary account
- Income is salary only — rent, interest, refunds and transfers stay out of income totals
- Spending is external outflow from every account: money paid to vendors, subscriptions and third parties
- Inter-account transfer detection, two ways: your own account number in the transaction text, and a debit matched to a credit on another account for the same amount within a few days. Both legs are excluded from income and spending
- Spending page: vendor-level breakdown with shares and averages, category and per-account rollups, and automatic subscription/recurring-charge detection with monthly and annual estimates
- Month-End page: per-account opening balance, money in/out, closing balance and total money in the bank, cross-checked against the statement so partially imported months are flagged
- Hierarchical categories (parent/child), color-coded, icon picker with 70+ emoji icons
- Transaction table with search, filters, sorting (newest/oldest first), inline editing, bulk categorize
- Searchable category dropdown with type-to-filter for quick selection
- Clickable stat cards to drill into filtered transactions
- Dashboard with spending by category, 12-month trend, top merchants, account balances
- Advanced reporting: month-over-month, year-over-year, category trends, spending intelligence
- Duplicate detection on import, counted per occurrence so genuinely repeated statement lines (three identical transfers on one day) are all kept while re-importing the same file still skips everything
- Multi-currency (EUR, RON, USD) with live ECB exchange rates
- JWT auth, multiple users, password reset via email
- Backup and restore full SQLite database
- Single-file SQLite database, zero maintenance

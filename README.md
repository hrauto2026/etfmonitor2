# Daily US & Euro (UCITS) ETF Monitor

A lightweight, zero-dependency static HTML dashboard that tracks popular US-listed ETFs alongside their European (UCITS) equivalents, updated once per weekday via GitHub Actions and hosted on GitHub Pages.

## Project Files

- `index.html` — Interactive dashboard (works on GitHub Pages and directly offline via `file:///`).
- `watchlist.json` — Configurable list of 15 US/Euro ETF pairs (including unhedged and EUR-hedged variants) and macro benchmarks (`EURUSD=X`, `^VIX`, `^TNX`).
- `scripts/update_etfs.mjs` — Zero-dependency Node.js (v18+) data fetcher and indicator calculator.
- `data/etf_data.js` and `data/etf_data.json` — Generated daily market snapshot and 1-year aligned chart series.
- `.github/workflows/update-daily.yml` — Scheduled GitHub Actions workflow that refreshes data every weekday at 22:30 UTC (after US and European market closes) and commits the updated snapshot.
- `refresh.bat` — Optional local Windows launcher to refresh data manually and open `index.html`.

## How to Deploy on GitHub Pages (Option C)

1. **Create a new GitHub repository** (e.g., `etf-monitor`). Public repositories include free GitHub Pages hosting.
2. **Upload the contents of this `etf-monitor` folder** to the repository root, preserving the folder structure:
   - `index.html`
   - `watchlist.json`
   - `README.md`
   - `data/etf_data.js`
   - `data/etf_data.json`
   - `scripts/update_etfs.mjs`
   - `.github/workflows/update-daily.yml`
   Note: If uploading through the GitHub web interface, make sure hidden `.github/workflows/update-daily.yml` is included (or create `.github/workflows/update-daily.yml` via **Add file > Create new file** in GitHub).
3. **Enable GitHub Pages**:
   - Go to **Settings > Pages**.
   - Under **Build and deployment > Source**, select **Deploy from a branch**.
   - Choose branch `main` and folder `/ (root)`, then click **Save**.
   - Your dashboard will be live at `https://<your-username>.github.io/<repo-name>/` within 1-2 minutes.
4. **Verify GitHub Actions Permissions**:
   - Go to **Settings > Actions > General > Workflow permissions**.
   - Ensure **Read and write permissions** is enabled (the workflow file also requests `contents: write`).
   - Open the **Actions** tab, select **Daily ETF Data Update**, and click **Run workflow** to test a manual refresh right away.

## Customizing Your Watchlist

Edit `watchlist.json` to add, remove, or swap ETF pairs using Yahoo Finance ticker symbols (for example `.DE` for Xetra, `.AS` for Euronext Amsterdam, `.L` for London Stock Exchange). After editing, trigger the **Daily ETF Data Update** GitHub Action or run locally:

```powershell
node --use-system-ca scripts/update_etfs.mjs --validate
```

## Included Indicators

- **Trend Regime (50-DMA & 200-DMA)**: Classifies each ETF as Strong Uptrend, Pullback, Recovery, or Bearish, along with % distance from its 200-day moving average.
- **14-Day Wilder RSI**: Momentum gauge on a 0-100 scale (`< 30` oversold, `> 70` overbought).
- **52-Week Range & Drawdown**: Shows percentage decline from the 52-week high and position within the 52-week low-to-high range.
- **FX / Hedge Attribution**: Splits unhedged Euro ETF returns into underlying USD asset return vs. EUR/USD currency effect, and compares unhedged (`VUAA.DE`) vs. EUR-hedged (`IUSE.L`) S&P 500 performance.
- **Implied European Open Gap**: Estimates the expected European next-open move based on US market action after European exchanges close at 17:30 CET.
- **30-Day Realized Volatility & 1D Z-Score**: Annualized volatility and standard-deviation flag for unusual daily moves.

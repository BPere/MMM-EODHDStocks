# MMM-EODHDStocks

A [MagicMirror²](https://magicmirror.builders/) module that shows the current price of your stocks and funds by ISIN, and the profit or loss on your position. The prices come from [EODHD](https://eodhd.com/).

```
Apple Inc. $345.67
(+$956.70 / +38.27%)
```

## Installation

In the `modules` folder of your MagicMirror:

```bash
git clone https://github.com/BPere/MMM-EODHDWizard.git MMM-EODHDStocks
```

The folder must be called `MMM-EODHDStocks`, which is not the name of the repository. There are no dependencies to install.

## Configuration

```js
{
  module: "MMM-EODHDStocks",
  position: "top_right",
  config: {
    apiKey: "YOUR_EODHD_API_KEY",
    updatesPerDay: 4,
    stocks: [
      { isin: "US0378331005", purchasePrice: 250, quantity: 10 },
      { isin: "IE00B4L5Y983", exchange: "XETRA", name: "MSCI World" }
    ]
  }
}
```

### Keep your API key out of the browser

MagicMirror sends the configuration of its modules to the browser. Anyone who can open your mirror can read an API key that is written directly in `config.js`. Recent versions of MagicMirror (checked with 2.38) can keep it on the server. Put the key in `config/config.env`:

```
SECRET_EODHD_API_KEY=your-key
```

and refer to it in `config.js`:

```js
apiKey: "${SECRET_EODHD_API_KEY}",
```

The name must start with `SECRET_`. This does not work when `cors` is set to `allowAll`.

### Options

| Option           | Description | Default |
|------------------|-------------|---------|
| `apiKey`         | **Required.** Your EODHD API key. | |
| `stocks`         | **Required.** The list of stocks, see below. | `[]` |
| `updatesPerDay`  | How many times per day each price is retrieved, at most 96. | `4` (every 6 hours) |
| `showStocks`     | Show the lines of the stocks. Set to `false` to only show the total. | `true` |
| `showName`       | Show the name of the stock. | `true` |
| `showPrice`      | Show the current price. | `true` |
| `showValue`      | Show the current value (price × `quantity`) next to the price, and the total value next to the total. | `false` |
| `showProfit`     | Show the profit or loss as an amount of money, per stock and in the total. | `true` |
| `showPercentage` | Show the profit or loss as a percentage, per stock and in the total. | `true` |
| `showTotal`      | Show the total of all positions below the stocks. | `true` |
| `totalName`      | Your own label for the total. Default: "Total" in the language of your MagicMirror. | `""` |
| `totalCurrency`  | Currency of the total. | `"EUR"` |
| `colorized`      | Show profit in green and loss in red. | `true` |

Options per stock:

| Option          | Description |
|-----------------|-------------|
| `isin`          | **Required.** The ISIN, or an EODHD symbol with its exchange, such as `MRNA.US` or `LU2485534999.EUFUND`. |
| `exchange`      | EODHD exchange code, such as `XETRA`, `AS`, `PA`, `BR` or `US`. Default: the primary listing. |
| `name`          | Your own name for the stock. Default: the name from EODHD. |
| `currency`      | Show this stock in this currency, such as `EUR`. Only changes the display. Default: the currency of the exchange. |
| `purchasePrice` | What you paid **per share**. |
| `purchaseCurrency` | Currency of `purchasePrice`. Default: the currency of the exchange. |
| `quantity`      | How many shares you have. |
| `show`          | Overrides the general `showStocks` for this stock: `false` hides its line, `true` shows it. |
| `updatesPerDay` | Overrides the general `updatesPerDay` for this stock. |

The profit or loss only shows when both `purchasePrice` and `quantity` are set.

### Exchange and currency

One ISIN is often traded on several exchanges, in different currencies. By default a stock is shown in the currency of its exchange, and `purchasePrice` is in that currency too. Set `exchange` to the one where you bought the stock. The MagicMirror log lists the available exchanges and currencies for each ISIN. London prices can be in pence (`GBX`).

- `currency` shows the price and the profit or loss in another currency. The percentage stays the same.
- `purchaseCurrency` is for when you paid in another currency. The profit or loss then includes the change of the exchange rate since your purchase.

All conversions use the current exchange rate.

### Total

The total covers all stocks with a `purchasePrice` and `quantity`. Positions in another currency are converted to `totalCurrency`. The total only shows when all prices are known.

Stocks that are hidden with `showStocks` or `show` still count in the total, and their prices are still retrieved. To hide one stock:

```js
{ isin: "US0378331005", purchasePrice: 250, quantity: 10, show: false }
```

## API calls

- Each price update costs 1 API call per stock. The first time, a stock costs 1 extra call to look up its ISIN.
- Each exchange rate that is needed, for `currency`, `purchaseCurrency` or the total, costs 1 extra call per day.
- The free EODHD plan has 20 calls per day, enough for 4 stocks at 4 updates per day with some room for exchange rates and lookups. Prices are delayed by 15 to 20 minutes.
- Only the latest price of each stock is kept, in `cache.json`. After a restart the module shows that price at once and waits until the next update is due. Restarting or reloading does not cause extra calls.
- Failed requests also wait for the next update. Only when EODHD can not be reached or the connection drops does the module retry sooner, first after 1 minute and then less and less often.
- When EODHD no longer knows a symbol, each next update looks it up again, for 1 extra call, until it is found.

European funds (`EUFUND`) have one price per day, so `updatesPerDay: 1` is enough for those.

When an update fails, the last known price stays, with a warning and its date below it. The MagicMirror log has the reason. Delete `cache.json` and restart to force an update.

## Development

```bash
npm install
npm run lint
npm test
```

Only the linter needs `npm install`. The tests run without it.

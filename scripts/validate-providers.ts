import { YahooFinanceDailyProvider } from '../backend/src/services/providers/yahoo-finance.provider.ts';
import { AMFIMarketDataProvider } from '../backend/src/services/providers/amfi.provider.ts';

async function main() {
  console.log('=== REAL PROVIDER COVERAGE VALIDATION ===\n');

  const yahoo = new YahooFinanceDailyProvider();
  const amfi = new AMFIMarketDataProvider();

  const stocksToTest = [
    { canonical: 'TCS', exchange: 'NSE' },
    { canonical: 'RELIANCE', exchange: 'NSE' },
    { canonical: 'HDFCBANK', exchange: 'NSE' },
    { canonical: 'INFY', exchange: 'NSE' },
    { canonical: 'ITC', exchange: 'NSE' },
  ];

  const etfsToTest = [
    { canonical: 'NIFTYBEES', exchange: 'NSE' },
    { canonical: 'GOLDBEES', exchange: 'NSE' },
    { canonical: 'SILVERBEES', exchange: 'NSE' },
  ];

  const mfsToTest = [
    { name: 'Parag Parikh Liquid Fund - Direct - Growth', isin: 'INF879O01068', schemeCode: '143269' },
    { name: 'HDFC Banking and PSU Debt Fund - Direct - Growth', isin: 'INF179KA1IZ7', schemeCode: '128629' },
    { name: 'Axis Small Cap Fund - Direct - Growth', isin: 'INF846K01W77', schemeCode: '125354' },
    { name: 'SBI Large Cap Fund - Direct - Growth', isin: 'INF200K01TX4', schemeCode: '119598' },
  ];

  console.log('1. STOCKS VALIDATION:');
  for (const stock of stocksToTest) {
    const providerId = yahoo.getProviderSymbol(stock.canonical, stock.exchange);
    try {
      const quote = await yahoo.getQuote({ symbol: stock.canonical, exchange: stock.exchange });
      const startDate = new Date(Date.now() - 7 * 86400 * 1000);
      const endDate = new Date();
      const history = await yahoo.getHistoricalPrices({ symbol: stock.canonical, exchange: stock.exchange }, startDate, endDate);

      if (quote) {
        console.log(`[PASS] ${stock.canonical} | Provider ID: ${providerId} | Response: 200 OK | Latest Close: ₹${quote.price} | Date: ${quote.timestamp.toISOString().split('T')[0]} | History count: ${history.length} | Status: PASS`);
      } else {
        console.log(`[FAIL] ${stock.canonical} | Provider ID: ${providerId} | Response: No quote returned | Status: FAIL`);
      }
    } catch (err: any) {
      console.log(`[FAIL] ${stock.canonical} | Provider ID: ${providerId} | Error: ${err.message} | Status: FAIL`);
    }
  }

  console.log('\n2. ETFS VALIDATION:');
  for (const etf of etfsToTest) {
    const providerId = yahoo.getProviderSymbol(etf.canonical, etf.exchange);
    try {
      const quote = await yahoo.getQuote({ symbol: etf.canonical, exchange: etf.exchange });
      const startDate = new Date(Date.now() - 7 * 86400 * 1000);
      const endDate = new Date();
      const history = await yahoo.getHistoricalPrices({ symbol: etf.canonical, exchange: etf.exchange }, startDate, endDate);

      if (quote) {
        console.log(`[PASS] ${etf.canonical} | Provider ID: ${providerId} | Response: 200 OK | Latest Close: ₹${quote.price} | Date: ${quote.timestamp.toISOString().split('T')[0]} | History count: ${history.length} | Status: PASS`);
      } else {
        console.log(`[FAIL] ${etf.canonical} | Provider ID: ${providerId} | Response: No quote returned | Status: FAIL`);
      }
    } catch (err: any) {
      console.log(`[FAIL] ${etf.canonical} | Provider ID: ${providerId} | Error: ${err.message} | Status: FAIL`);
    }
  }

  console.log('\n3. MUTUAL FUNDS VALIDATION:');
  for (const mf of mfsToTest) {
    try {
      const navQuote = await amfi.getFundNAV({ isin: mf.isin, schemeCode: mf.schemeCode });
      const startDate = new Date(Date.now() - 14 * 86400 * 1000);
      const endDate = new Date();
      const history = await amfi.getHistoricalPrices({ isin: mf.isin, symbol: mf.schemeCode }, startDate, endDate);

      if (navQuote) {
        console.log(`[PASS] ${mf.name} | ISIN: ${mf.isin} | Scheme Code: ${navQuote.schemeCode || mf.schemeCode} | Latest NAV: ₹${navQuote.nav} | Date: ${navQuote.navDate} | History count: ${history.length} (source: ${history[0]?.source || 'N/A'}) | Status: PASS`);
      } else {
        console.log(`[FAIL] ${mf.name} | ISIN: ${mf.isin} | No NAV found | Status: FAIL`);
      }
    } catch (err: any) {
      console.log(`[FAIL] ${mf.name} | ISIN: ${mf.isin} | Error: ${err.message} | Status: FAIL`);
    }
  }
}

main().catch(console.error);

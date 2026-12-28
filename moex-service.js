function issRecords(block) {
  return (block?.data || []).map(row =>
    Object.fromEntries(block.columns.map((key, i) => [key.toUpperCase(), row[i]]))
  );
}
function parseMoexQuote(json, ticker) {
  const securities = issRecords(json.securities);
  const market = issRecords(json.marketdata);
  for (const board of ['TQBR', 'TQTF']) {
    const match = r => r.BOARDID === board && r.SECID === ticker;
    const sec = securities.find(match);
    const md = market.find(match);
    if (!sec && !md) continue;
    const previous = !(md?.LAST > 0);
    const price = previous ? sec?.PREVPRICE : md.LAST;
    if (!Number.isFinite(price) || price <= 0) continue;
    return {
      ticker,
      price,
      previous,
      board,
      asOf: previous ? sec?.PREVDATE || '' : md.TRADEDATE || md.SYSTIME?.slice(0, 10) || '',
      changePct: previous ? null : (md.LASTTOPREVPRICE ?? null),
      lotSize: sec?.LOTSIZE || 1,
      shortName: sec?.SHORTNAME || ticker,
      timestamp: Date.now(),
    };
  }
  return null;
}
/**
 * moex-service.js
 * Moscow Exchange (MOEX ISS) integration service.
 * Provides security search and live market price fetching for stocks and mutual funds.
 */

class MoexService {
  constructor() {
    this.searchBaseUrl = 'https://iss.moex.com/iss/securities.json';
    this.marketDataBaseUrl = 'https://iss.moex.com/iss/engines/stock/markets/shares/securities';
  }

  /**
   * Searches MOEX securities by ticker or name.
   * Filters to stocks (stock_shares) and mutual funds/ETFs (stock_ppif).
   */
  async searchSecurities(query) {
    if (!query || typeof query !== 'string' || query.trim().length < 2) return [];

    const cleanQuery = encodeURIComponent(query.trim());
    const url = `${this.searchBaseUrl}?q=${cleanQuery}&iss.meta=off&securities.columns=secid,shortname,name,group,is_traded`;

    try {
      const resp = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!resp.ok) throw new Error(`MOEX search error: ${resp.status}`);

      const json = await resp.json();
      const rows = issRecords(json.securities);

      // Filter to stocks (stock_shares) and mutual funds (stock_ppif)
      const allowedGroups = new Set(['stock_shares', 'stock_ppif', 'stock_etf']);
      const results = [];
      const seenTickers = new Set();

      for (const row of rows) {
        const { SECID: secId, SHORTNAME: shortName, NAME: fullName, GROUP: group } = row;
        if (Number(row.IS_TRADED) === 0) continue;
        if (!secId || seenTickers.has(secId)) continue;
        if (allowedGroups.has(group)) {
          seenTickers.add(secId);
          results.push({
            ticker: secId,
            shortName: shortName || secId,
            fullName: fullName || shortName || secId,
            isFund: group !== 'stock_shares',
            group,
          });
        }
      }

      return results.slice(0, 15);
    } catch (err) {
      console.warn('MOEX searchSecurities failed:', err);
      return [];
    }
  }

  /**
   * Fetches latest market price and daily change for a single security.
   * Prioritizes main exchange trading boards (TQBR, TQTF) over OTC/special boards (SPEQ).
   */
  async fetchSecurityPrice(ticker) {
    if (!ticker) return null;

    const url = `${this.marketDataBaseUrl}/${encodeURIComponent(ticker)}.json?iss.meta=off&iss.only=marketdata,securities&marketdata.columns=SECID,BOARDID,LAST,LASTTOPREVPRICE,SYSTIME,TRADEDATE&securities.columns=SECID,BOARDID,SHORTNAME,PREVPRICE,LOTSIZE,PREVDATE`;

    try {
      const resp = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!resp.ok) throw new Error(`MOEX price error: ${resp.status}`);

      const json = await resp.json();
      return parseMoexQuote(json, ticker);
    } catch (err) {
      console.warn(`MOEX fetchSecurityPrice failed for ${ticker}:`, err);
      return null;
    }
  }

  /**
   * Batch fetches quotes for an array of asset items.
   */
  async fetchBatchPrices(tickers) {
    if (!Array.isArray(tickers) || tickers.length === 0) return {};

    const uniqueTickers = [...new Set(tickers.map(t => String(t).toUpperCase().trim()))];
    const results = {};

    const promises = uniqueTickers.map(async ticker => {
      const quote = await this.fetchSecurityPrice(ticker);
      if (quote) {
        results[ticker] = quote;
      }
    });

    await Promise.all(promises);
    return results;
  }
}

window.MoexService = new MoexService();

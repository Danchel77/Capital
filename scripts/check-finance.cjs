const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseKeyRates } = require('./update-market-rates.cjs');
const ctx = vm.createContext({
  window: {
    location: { origin: 'https://danchel77.github.io' },
    auth: { currentUser: { uid: 'demo' } },
  },
  navigator: { onLine: true },
});
for (const file of ['deposit-income.js', 'moex-service.js', 'gemini-service.js'])
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
test('Interest uses actual calendar days including leap year', () => {
  assert.equal(ctx.depositInterest(36600, 10, new Date(2024, 1, 28), new Date(2024, 2, 1)), 20);
  assert.equal(
    ctx.depositInterest(100000, 15, new Date(2024, 11, 31), new Date(2025, 11, 31)),
    15000
  );
});
test('Interest by payment year, owner and eligibility, excluding old estimates', () => {
  const records = [
    {
      ownerUid: 'a',
      rawEnd: '2026-03-01',
      rate: 15,
      expectedInterest: 100,
      interestPayments: [
        { date: '2025-12-30', amount: 20 },
        { date: '2026-01-30', amount: 30.15 },
      ],
    },
    { ownerUid: 'a', rate: 1, interestPayments: [{ date: '2026-01-31', amount: 10 }] },
    { rawEnd: '2026-03-01', isClosed: true, interestEarned: 125 },
    { ownerUid: 'b', rate: 10, interestPayments: [{ date: '2026-02-01', amount: 2 }] },
  ];
  const r = ctx.incomeReport(records, 2026, {}, new Date(2026, 1, 1));
  assert.equal(r.received, 4215);
  assert.equal(r.rows.find(row => row.uid === 'a').eligible, 3015);
  assert.equal(r.forecast, 4985);
  assert.equal(r.payments.length, 3);
  assert.equal(r.rows.find(row => row.uid === 'a').eligibleForecast, 4985);
  assert.equal(r.unverified, 12500);
  assert.equal(r.limit, null);
  assert.equal(ctx.incomeReport(records, 2025, {}).received, 2000);
});
test('First day uses last available rate across holidays, ignores mid-month peak', () => {
  const rates = parseKeyRates(
    '<td>30.12.2022</td><td>7,50</td><td>09.01.2023</td><td>9,00</td>',
    '2023-01-10'
  );
  assert.equal(rates.cbrRate, 9);
  assert.equal(
    ctx.incomeReport([], 2023, rates.firstDayRates, new Date(2023, 0, 10)).limit,
    7500000
  );
});
test('MOEX resolves named columns, board and previous price', () => {
  const data = {
    marketdata: {
      columns: ['BOARDID', 'LAST', 'SECID'],
      data: [
        ['SPEQ', 15, 'X'],
        ['TQBR', 2.1684, 'X'],
      ],
    },
    securities: {
      columns: ['BOARDID', 'SECID', 'PREVDATE', 'PREVPRICE'],
      data: [['TQBR', 'X', '2026-01-01', 2.1]],
    },
  };
  assert.equal(ctx.parseMoexQuote(data, 'X').price, 2.1684);
  data.marketdata.data[1][1] = null;
  const q = ctx.parseMoexQuote(data, 'X');
  assert.equal(q.previous, true);
  assert.equal(q.asOf, '2026-01-01');
  assert.equal(q.price, 2.1);
  assert.equal(ctx.parseMoexQuote(data, 'Y'), null);
});
test('Gemini sends only a fixed test message, including on fallback', async () => {
  const service = ctx.window.GeminiService;
  const calls = [];
  service.connection = Promise.resolve({
    ai: {},
    verify: async () => ({ token: 'test' }),
    sdk: {
      getGenerativeModel: (_, options) => ({
        generateContent: async message => {
          assert.equal(message, 'Ответь OK');
          calls.push(options.model);
          if (calls.length === 1) throw Error('404');
          return { response: { text: () => 'OK' } };
        },
      }),
    },
  });
  assert.equal(
    await service.testConnection({ rawDetails: 'НЕ ОТПРАВЛЯТЬ', amount: 1234 }),
    'gemini-3.5-flash-lite'
  );
  assert.equal(calls.length, 2);
});
test('Newest valid catalogue wins, including WB under default filters', async () => {
  const snapshot = (days, rate) => ({
    updatedAt: new Date(Date.now() - days * 86400000).toISOString(),
    offers: [
      {
        type: 'deposit',
        bankName: 'ВБ Банк',
        productName: 'Оптимальный',
        rate,
        termMonths: 12,
        tags: [],
      },
    ],
  });
  let remote = snapshot(10, 11);
  const market = vm.createContext({
    window: {},
    AbortSignal,
    document: { getElementById: () => ({ classList: { contains: () => true } }) },
    localStorage: {
      getItem: key => (key === 'capital_rates_v3' ? JSON.stringify(snapshot(5, 12)) : null),
      setItem() {},
    },
    fetch: async url => ({
      ok: true,
      json: async () => (url.startsWith('https:') ? remote : snapshot(2, 13)),
    }),
  });
  vm.runInContext(fs.readFileSync('marketRates.js', 'utf8'), market);
  market.renderMarketRatesWidget = () => {};
  await market.fetchLiveBankOffers();
  assert.equal(market.getBestDepositOffer().rate, 13);
  remote = snapshot(1, 14);
  await market.fetchLiveBankOffers();
  assert.equal(market.getBestDepositOffer().rate, 14);
  remote = snapshot(0, -1);
  await market.fetchLiveBankOffers();
  assert.equal(market.getBestDepositOffer().rate, 14);
});
test('Invalid App Check token or unsupported origin blocks the model request', async () => {
  const service = ctx.window.GeminiService;
  let sent = false;
  service.connection = Promise.resolve({
    verify: async () => ({ token: 'dummy', error: Error('invalid') }),
    sdk: {
      getGenerativeModel() {
        sent = true;
      },
    },
  });
  await assert.rejects(service.testConnection(), /App Check failed/);
  ctx.window.location.origin = 'https://localhost';
  try {
    await assert.rejects(service.testConnection(), /signed-in web app/);
  } finally {
    ctx.window.location.origin = 'https://danchel77.github.io';
  }
  assert.equal(sent, false);
});
test('Import and daily summary have no Gemini integration, even with old preferences', () => {
  for (const file of ['app.js', 'statement-parser.js', 'ui-tools.js', 'default-rules.js']) {
    const code = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      code,
      /GeminiService|generateContent|useAiForStatements|capital_ai_insights_|budget_use_ai_statements|generativelanguage.googleapis.com/i
    );
  }
  const sandbox = vm.createContext({
    window: { addEventListener() {}, Cache: { settings: { useAiForStatements: true } } },
    document: {
      getElementById() {
        return null;
      },
      addEventListener() {},
    },
    fetch: () => assert.fail('unexpected network'),
  });
  for (const file of ['default-rules.js', 'statement-parser.js'])
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox);
  const tx = {
    merchant: 'Пятерочка',
    amount: 1234.56,
    date: '2026-03-01',
    type: 'Расход',
    _id: 'test1',
    sourceFile: 'March.pdf',
  };
  assert.equal(
    sandbox.window.StatementCategorizer.categorize(tx.merchant, 'MCC 5411', tx.type),
    'Продукты'
  );
  const dup = sandbox.window.checkTransactionDuplicateWithDetails(tx, {
    seenInBatch: [{ ...tx, _id: 'test2' }],
  });
  assert.equal(dup.isDuplicate, false);
  const overlap = sandbox.window.checkTransactionDuplicateWithDetails(tx, {
    seenInBatch: [{ ...tx, _id: 'test3', sourceFile: 'Spring.pdf' }],
  });
  assert.equal(overlap.isDuplicate, true);
});

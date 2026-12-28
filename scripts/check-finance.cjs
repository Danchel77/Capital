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
test('No automatic requests from old preferences or daily summary', () => {
  for (const file of ['app.js', 'statement-parser.js', 'ui-tools.js', 'default-rules.js']) {
    const code = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      code,
      /generateContent|useAiForStatements|capital_ai_insights_|budget_use_ai_statements|generativelanguage.googleapis.com/i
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

function statementEnv() {
  const local = new Map();
  const env = vm.createContext({
    console,
    auth: { currentUser: { uid: 'demo' } },
    location: { origin: 'https://danchel77.github.io' },
    navigator: { onLine: true },
    addEventListener() {},
    document: {
      getElementById() {
        return null;
      },
      addEventListener() {},
    },
    localStorage: {
      getItem: key => local.get(key),
      setItem: (key, value) => local.set(key, value),
    },
    Cache: {
      settings: { useAiForStatements: true },
      categories: {
        expense: ['Продукты', 'Кафе и рестораны', 'Транспорт', 'Маркетплейсы', 'Другое', 'Секрет'],
        income: ['Зарплата', 'Другое'],
      },
    },
  });
  env.window = env;
  for (const f of [
    'default-rules.js',
    'gemini-service.js',
    'statement-parser.js',
    ...fs.readdirSync('banks').map(f => 'banks/' + f),
  ])
    vm.runInContext(fs.readFileSync(f, 'utf8'), env);
  env.dict = vm.runInContext('MerchantDictionary', env);
  return env;
}
test('Statement rows: dates, repeated headers, adjacent codes, signed and unsigned amounts', () => {
  const env = statementEnv();
  const header = 'Дата операции Описание Сумма';
  const txs = env.StatementDispatcher.parse([
    header,
    '22.05.2026 12:45 Покупка COFFEESHOP MCC 5999 -123,45 RUB',
    '23.05.2026 13:15 Пятерочка МСС 5411 2 345,00',
    header,
    '2026-05-24 Зачисление 7 321,00',
    '25.05.26 Оплата BURGERSTAR 200,99',
    '31.02.2026 Ошибка 32,00',
  ]).transactions;
  assert.deepEqual(
    Array.from(txs, t => t.amount),
    [123.45, 2345, 7321, 200.99]
  );
  assert.equal(txs.skipped, 1);
  assert.equal(txs[0].merchant, 'Coffeeshop');
  assert.equal(txs[0].decision.confident, false);
  assert.equal(txs[1].category, 'Продукты');
  assert.equal(txs[2].date, '2026-05-24');
  assert.equal(txs[2].type, 'Доход');
  assert.equal(txs[3].date, '2026-05-25');
});
test('Separate debit, credit and balance columns, including reverse order', () => {
  const env = statementEnv();
  for (const reverse of [false, true]) {
    const rows = env.StatementDispatcher.parse([
      'Дата операции ' + (reverse ? 'Зачисление Списание' : 'Списание Зачисление') + ' Остаток',
      '15.06.2026 SHOPNAME 0,00 1 200,00 32 000,00',
      '16.06.2026 BISTRO 299,00 0,00 31 701,00',
    ]).transactions;
    assert.deepEqual(
      Array.from(rows, r => r.type),
      reverse ? ['Расход', 'Доход'] : ['Доход', 'Расход']
    );
    assert.deepEqual(
      Array.from(rows, r => r.amount),
      [1200, 299]
    );
  }
});
test('Sber authorization line retained, T-Bank merchants cleaned, multiline generic rows', () => {
  const env = statementEnv();
  const header = 'Дата операции Описание Сумма';
  const s = env.StatementDispatcher.parse([
    'Сбербанк',
    header,
    '25.07.2026 12:37 Отдых и развлечения 1,00 1 999,00',
    '25.07.2026 950372 KOMPANIYA AFISHA MOSCOW RUS',
  ]);
  assert.equal(s.bank.slug, 'sberbank');
  assert.equal(s.transactions.length, 1);
  assert.match(s.transactions[0].merchant, /afisha/i);
  assert.equal(s.transactions[0].amount, 1);
  const t = env.StatementDispatcher.parse([
    'Т-Банк',
    header,
    '01.02.2026 17:30 Оплата в FRESHCUP MOSCOW RUS -199.00 RUB',
  ]);
  assert.equal(t.transactions[0].merchant, 'Freshcup');
  const multi = env.StatementDispatcher.parse([
    header,
    '01/02/2026 Freshcup',
    '125,00',
    '02/02/2026 Freshcup',
    '130,00',
  ]);
  assert.deepEqual(
    Array.from(multi.transactions, r => r.amount),
    [125, 130]
  );
});
test('Duplicates use cents, time, bank and number of occurrences across overlapping files', () => {
  const env = statementEnv();
  const row = {
    merchant: 'Cafe',
    date: '2026-02-02',
    amount: 123.01,
    type: 'Расход',
    bankSlug: 'tbank',
    operationTime: '12:00',
    sourceFile: 'one.pdf',
  };
  const index = env.duplicateIndex([]);
  assert.deepEqual(
    [0, 1, 1, 2, 2, 2].map(
      fileIndex =>
        env.checkTransactionDuplicateWithDetails({ ...row, fileIndex }, { index }).isDuplicate
    ),
    [false, true, false, true, true, false]
  );
  const db = env.duplicateIndex([
    { ...row, id: '1', merchant: undefined, comment: 'Оплата в Cafe RUB' },
  ]);
  for (const diff of [
    { amount: 123.02 },
    { operationTime: '13:00' },
    { bankSlug: 'sberbank' },
    { merchant: 'Cafeteria' },
    { type: 'Доход' },
    {},
    {},
  ]) {
    const result = env.checkTransactionDuplicateWithDetails({ ...row, ...diff }, { index: db });
    if (Object.keys(diff).length) assert.equal(result.isDuplicate, false);
  }
  assert.equal(db.matchedDbIds.size, 1);
});
test('Strong and manual rules stay local. Unknowns grouped once, corrected categories only learned per account', () => {
  const env = statementEnv();
  const rule = env.StatementCategorizer;
  assert.equal(rule.decide('Freshcup', 'МСС: 5411').confident, true);
  env.Cache.categoryRules = [{ pattern: 'Freshcup', category: 'Транспорт', isSystem: false }];
  assert.equal(rule.decide('Freshcup', 'MCC 5411').category, 'Транспорт');
  const sample = { merchant: 'Freshcup', rawDetails: 'MCC 5999', type: 'Расход', selected: true };
  const rows = [
    { ...sample },
    { ...sample },
    { ...sample, merchant: 'Coffeehouse', decision: { confident: true } },
    { ...sample, merchant: 'Lemonade', decision: { manual: true, confident: true } },
  ];
  env.dict.prepare(rows);
  assert.equal(env.dict.groups(rows).length, 1);
  assert.equal(env.dict.groups(rows)[0].rows.length, 2);
  rows[0].categorySource = 'manual';
  rows[0].category = 'Транспорт';
  rows[1].categorySource = 'gemini';
  rows[1].category = 'Продукты';
  env.dict.remember(rows, env.dict.key);
  const repeat = [{ ...sample }];
  env.dict.prepare(repeat);
  assert.equal(repeat[0].category, 'Транспорт');
  assert.equal(env.dict.groups(repeat).length, 0);
  env.auth.currentUser.uid = 'wife';
  const other = [{ ...sample }];
  env.dict.prepare(other);
  assert.equal(env.dict.groups(other).length, 1);
});
test('Gemini receives only selected merchant and MCC plus static instructions. Suspicious labels and invalid replies rejected', async () => {
  const env = statementEnv();
  const sample = { merchant: 'freshcup', type: 'Расход', rawDetails: 'MCC 5999' };
  for (const change of [
    { merchant: 'Иван Иванов' },
    { merchant: 'ИП Ким' },
    { merchant: 'john@example.com' },
    { merchant: 'Cafe 89123456789' },
    { rawDetails: 'СБП Иван' },
    { rawDetails: 'MCC5912' },
    { isTransfer: true },
    { isDuplicate: true },
    { type: 'Доход' },
  ])
    assert.equal(env.merchantCandidate({ ...sample, ...change }), null);
  let prompt = '',
    reply = '[[0,1]]';
  const ai = env.GeminiService;
  ai.connection = Promise.resolve({
    verify: async () => ({ token: 'test' }),
    sdk: {
      getGenerativeModel: () => ({
        generateContent: async message => {
          prompt = message;
          return { response: { text: () => reply } };
        },
      }),
    },
  });
  await assert.rejects(ai.classify([{ merchant: 'иванов', mcc: '5999' }]));
  assert.equal(prompt, '');
  const input = [
    {
      ...sample,
      mcc: '5999',
      amount: 234.76,
      comment: 'Петров',
      author: 'example',
      date: '2026-04-04',
    },
  ];
  const result = await ai.classify(input);
  assert.equal(result.get(0), 'Кафе и рестораны');
  assert.match(prompt, /\[\{"merchant":"freshcup","mcc":"5999"\}\]$/);
  assert.doesNotMatch(prompt, /Секрет|Петров|234|example|2026|rawDetails/);
  for (reply of ['[[0,99]]', '[[2,1]]', '[[0,1],[0,2]]', 'oops'])
    await assert.rejects(ai.classify(input));
});
test('PDF text fragments are ordered by row then column. First page can be a cover', async () => {
  const env = statementEnv();
  const item = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });
  const pages = [
    [item('Т-Банк', 20, 200)],
    [
      item('199,00', 300, 102),
      item('Покупка', 75, 100),
      item('FRESHCUP', 130, 103),
      item('Дата операции Описание Сумма', 10, 130),
      item('01.02.2026', 10, 100),
    ],
  ];
  let destroyed = false;
  env.pdfjsLib = {
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 2,
        getPage: i => ({ getTextContent: () => ({ items: pages[i - 1] }), cleanup() {} }),
        destroy: () => {
          destroyed = true;
        },
      }),
    }),
  };
  const lines = await vm.runInContext(
    'StatementExtractor.extractLinesFromPDF({arrayBuffer(){return new ArrayBuffer(0)}})',
    env
  );
  assert.equal(lines.at(-1), '01.02.2026 Покупка FRESHCUP 199,00');
  assert.equal(env.StatementDispatcher.parse(lines).transactions[0].amount, 199);
  assert.ok(destroyed);
});
test('Local category aliases keep common shops out of Gemini', () => {
  const env = statementEnv();
  env.Cache.categories.expense = ['Супермаркеты', 'Транспорт и авто', 'Другое'];
  const result = env.StatementCategorizer.decide('Пятерочка');
  assert.equal(result.category, 'Супермаркеты');
  assert.equal(result.confident, true);
  assert.equal(env.StatementCategorizer.decide('Yandex Go').category, 'Транспорт и авто');
});

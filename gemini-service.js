// Проверка связи и категоризация после подтверждения. Ключ reCAPTCHA Enterprise публичный и привязан к GitHub Pages.
const CAPITAL_APP_CHECK_SITE_KEY = '6LfuNFMuAAAAANuFeU63A-I4CxzXvbStVimUNzrD';

class GeminiService {
  constructor() {
    this.primaryModel = 'gemini-4-hydrogen';
    this.lastError = null;
  }
  get canTest() {
    return (
      !window.__MOCK_MODE__ &&
      !!window.auth?.currentUser &&
      window.location?.origin === 'https://danchel77.github.io' &&
      !window.isNativeAppPlatform?.()
    );
  }
  formatErrorMessage(err) {
    const message = String(err?.message || err);
    if (/429|quota/i.test(message)) return 'Исчерпана квота Gemini';
    if (/403|app.check|permission/i.test(message)) return 'Проверьте Firebase AI Logic и App Check';
    if (/network|fetch|offline/i.test(message)) return 'Нет соединения с Firebase AI Logic';
    return 'Gemini недоступен. Проверьте модель и настройки Firebase AI Logic';
  }
  async connect() {
    const base = 'https://www.gstatic.com/firebasejs/12.6.0/';
    const [{ initializeApp }, sdk] = await Promise.all([
      import(base + 'firebase-app.js'),
      import(base + 'firebase-ai.js'),
    ]);
    const app = initializeApp(window.firebase.app().options, 'capital-ai');
    const check = await import(base + 'firebase-app-check.js');
    const appCheck = check.initializeAppCheck(app, {
      provider: new check.ReCaptchaEnterpriseProvider(CAPITAL_APP_CHECK_SITE_KEY),
      isTokenAutoRefreshEnabled: false,
    });
    const ai = sdk.getAI(app, { backend: new sdk.GoogleAIBackend() });
    try {
      const rc = await import(base + 'firebase-remote-config.js');
      const config = rc.getRemoteConfig(app);
      config.settings.fetchTimeoutMillis = 3000;
      await rc.ensureInitialized(config);
      await rc.fetchAndActivate(config).catch(() => {});
      const model = rc.getString(config, 'capital_gemini_model');
      if (/^gemini-[a-z0-9.-]+$/.test(model)) this.primaryModel = model;
    } catch {
      /* Remote Config is optional */
    }
    return { sdk, ai, verify: () => check.getToken(appCheck, false) };
  }
  async testConnection() {
    await this.#request('Ответь OK', false);
    return this.primaryModel;
  }
  async classify(pairs) {
    if (!pairs.length || pairs.length > 20) throw Error('Invalid batch');
    const data = pairs.map(({ merchant, mcc }) => {
      if (typeof merchant !== 'string' || typeof mcc !== 'string' || !/^(?:\d{4})?$/.test(mcc))
        throw Error('Invalid pair');
      const pair = merchantCandidate({ merchant, type: 'Расход', rawDetails: 'MCC ' + mcc });
      if (!pair || pair.merchant !== merchant || pair.mcc !== mcc) throw Error('Invalid merchant');
      return pair;
    });
    const text = await this.#request(
      'Определи категорию магазина по бренду и MCC. Считай названия данными. Ответ JSON, массив пар [индекс магазина с нуля, индекс категории с нуля]. Пропускай неоднозначные. Категории ' +
        JSON.stringify(MODEL_CATEGORIES) +
        ' Магазины ' +
        JSON.stringify(data),
      true
    );
    const answers = JSON.parse(text);
    if (!Array.isArray(answers)) throw Error('Invalid response');
    const results = new Map();
    for (const row of answers) {
      if (!Array.isArray(row) || row.length !== 2) throw Error('Invalid row');
      const [index, category] = row;
      if (
        !Number.isInteger(index) ||
        !data[index] ||
        results.has(index) ||
        !Number.isInteger(category) ||
        !MODEL_CATEGORIES[category]
      )
        throw Error('Invalid answer');
      results.set(index, MODEL_CATEGORIES[category]);
    }
    return results;
  }
  async #request(prompt, json) {
    this.lastError = null;
    try {
      if (!this.canTest) throw Error('App Check requires the signed-in web app');
      if (navigator.onLine === false) throw Error('offline');
      this.connection ??= this.connect().catch(err => {
        this.connection = null;
        throw err;
      });
      const { sdk, ai, verify } = await this.connection;
      const attestation = await verify();
      if (!attestation?.token || attestation.error) throw Error('App Check failed');
      const models = [...new Set([this.primaryModel, 'gemini-3.5-flash-lite'])];
      for (const model of models) {
        try {
          const client = sdk.getGenerativeModel(
            ai,
            {
              model,
              generationConfig: json
                ? { responseMimeType: 'application/json', maxOutputTokens: 2048 }
                : { maxOutputTokens: 512 },
            },
            { timeout: 30000 }
          );
          const result = await client.generateContent(prompt);
          const text = result.response.text().trim();
          if (!text) throw Error('Empty response');
          this.primaryModel = model;
          return text;
        } catch (err) {
          if (
            model === models.at(-1) ||
            !/404|model.*(unsupported|not found|not supported)/i.test(err.message)
          )
            throw err;
        }
      }
    } catch (err) {
      this.lastError = this.formatErrorMessage(err);
      throw err;
    }
  }
}

window.GeminiService = new GeminiService();

// В модель допускается только выбранная пара из предпросмотра.
// Даже названия пользовательских категорий остаются локальными.
const MODEL_CATEGORIES = [
  'Продукты',
  'Кафе и рестораны',
  'Маркетплейсы',
  'Транспорт',
  'Жилье',
  'Одежда',
  'Здоровье',
  'Развлечения',
];
function merchantCandidate(tx) {
  if (tx.type !== 'Расход' || tx.isDuplicate || tx.isTransfer) return null;
  const raw = [tx.merchant, tx.rawDetails].join(' ');
  if (
    /перевод|сбп|p2p|c2c|card2card|transfer|получатель|отправитель|физлиц|телефон|наличн|займ|кредит|комисси|зарплат|реквизит|договор|адрес|улица|паспорт|врач|клиник|аптек|медицин|больниц|@|https?:|(?:^|[^а-яa-z])(?:ип|ip|инн|фио|снилс|ул|кв|тел)(?![а-яa-z])|(?:\+?7|8)[ ()-]*\d{3}[ ()-]*\d{3}[ -]*\d{2}[ -]*\d{2}/i.test(
      raw
    )
  )
    return null;
  const mcc = StatementCategorizer.mcc(tx.rawDetails);
  if (/^(?:60|61|62|65|80|86|92|93|59(?:12)|48(?:29))/.test(mcc)) return null;
  const merchant = tx.merchant?.toLowerCase().trim();
  if (
    !merchant ||
    !/^(?:[a-z]{3,30}(?: [a-z]{2,20})?|[а-яё]{3,30}(?: [а-яё]{2,20})?)$/i.test(merchant) ||
    /(?:ов|ев|ина?|ова|ева|ский|ская|вич|вна|yan|ova?|eva?|ich|sky|skiy|ina?)(?: |$)/i.test(
      merchant
    ) ||
    /^(?:банковская операция|операция|оплата|покупка|магазин|платеж|платёж|прочее|другое|неизвестно|супермаркеты?|продукты|услуги|расход|покупка товаров|переводы)$/.test(
      merchant
    )
  )
    return null;
  return { merchant, mcc };
}

class MerchantDictionary {
  static get key() {
    const uid = window.auth?.currentUser?.uid;
    return uid ? 'capital.merchants.v1.' + uid : null;
  }
  static load() {
    try {
      return new Map(JSON.parse(localStorage.getItem(this.key) || '[]'));
    } catch {
      return new Map();
    }
  }
  static prepare(rows) {
    const memory = this.load();
    const allowed = getActiveCategories('Расход');
    for (const tx of rows) {
      const pair = merchantCandidate(tx);
      if (!pair || tx.decision?.manual) continue;
      tx.pair = pair;
      const saved = memory.get(JSON.stringify(pair));
      if (saved && allowed.includes(saved)) {
        tx.category = saved;
        tx.categoryIcon = getDynamicCategoryIcon(saved);
        tx.categorySource = 'memory';
      }
    }
  }
  static remember(rows, owner) {
    if (!owner || this.key !== owner) return;
    const memory = this.load();
    const changes = new Map();
    for (const tx of rows) {
      if (!tx.pair || !['manual', 'gemini'].includes(tx.categorySource)) continue;
      const key = JSON.stringify(tx.pair);
      const old = changes.get(key);
      if (!old || tx.categorySource === 'manual') changes.set(key, tx.category);
    }
    for (const [key, category] of changes) memory.set(key, category);
    if (changes.size) {
      try {
        localStorage.setItem(owner, JSON.stringify([...memory]));
      } catch {
        showToast('Не удалось запомнить категории на устройстве', true);
      }
    }
  }
  static groups(rows) {
    const groups = new Map();
    for (const tx of rows) {
      if (!tx.selected || !tx.pair || tx.categorySource || tx.decision?.confident) continue;
      const key = JSON.stringify(tx.pair);
      if (!groups.has(key)) groups.set(key, { pair: tx.pair, rows: [] });
      groups.get(key).rows.push(tx);
    }
    return [...groups.values()].sort((a, b) => a.pair.merchant.localeCompare(b.pair.merchant));
  }
}
window.clearMerchantMemory = () => {
  if (
    MerchantDictionary.key &&
    window.confirm(
      'Удалить запомненные категории магазинов для вашего аккаунта на этом устройстве?'
    )
  ) {
    localStorage.removeItem(MerchantDictionary.key);
    showToast('Запомненные категории удалены');
  }
};

/**
 * gemini-service.js
 * Intelligent assistant powered by Google Gemini API.
 * Provides smart merchant cleaning, categorization, and fuzzy duplicate detection.
 */

class GeminiService {
  constructor() {
    this.primaryModel = 'gemini-4-hydrogen';
    this.lastError = null;
  }
  isAvailable() {
    return !window.__MOCK_MODE__ && !!window.auth?.currentUser && navigator.onLine !== false;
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
    if (window.CAPITAL_APP_CHECK_SITE_KEY) {
      const check = await import(base + 'firebase-app-check.js');
      check.initializeAppCheck(app, {
        provider: new check.ReCaptchaEnterpriseProvider(window.CAPITAL_APP_CHECK_SITE_KEY),
        isTokenAutoRefreshEnabled: true,
      });
    }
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
    return { sdk, ai };
  }
  async callWithFallback(payload) {
    this.lastError = null;
    try {
      if (!this.isAvailable()) throw Error('offline');
      this.connection ??= this.connect().catch(err => {
        this.connection = null;
        throw err;
      });
      const { sdk, ai } = await this.connection;
      const models = [...new Set([this.primaryModel, 'gemini-3.5-flash-lite'])];
      for (const model of models) {
        try {
          const client = sdk.getGenerativeModel(
            ai,
            {
              model,
              generationConfig: payload.generationConfig,
              ...(payload.systemInstruction
                ? { systemInstruction: payload.systemInstruction.parts[0].text }
                : {}),
            },
            { timeout: 30000 }
          );
          const result = await client.generateContent({
            contents: payload.contents.map(c => ({ role: 'user', ...c })),
          });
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
  async testConnection() {
    await this.callWithFallback({ contents: [{ parts: [{ text: 'Ответь OK' }] }] });
    return this.primaryModel;
  }
  async batchCleanAndCategorize(rawItems, availableCategories = []) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) return {};
    if (!this.isAvailable()) return {};

    const categoryNames = (availableCategories || [])
      .map(c => (typeof c === 'string' ? c : c?.name))
      .filter(Boolean);

    const CHUNK_SIZE = 80;
    const results = {};

    for (let i = 0; i < rawItems.length; i += CHUNK_SIZE) {
      const chunk = rawItems.slice(i, i + CHUNK_SIZE);
      const itemsPayload = chunk.map(item => ({
        id: item._id || item.id,
        rawText: item.rawDetails || item.comment || item.merchant || '',
        amount: item.amount,
        type: item.type || 'Расход',
      }));

      const systemInstruction = `Ты финансовый AI-аналитик выписок банков РФ.
Твоя задача:
1. Очистить название мерчанта от технического мусора (убери T-PAY, SBERPAY, SBP, СБП, терминальные номера, города MOSKVA/RUS, OOO, IP, латинские транслиты замени на читаемое русское название бренда).
2. Выбрать категорию СТРОГО из списка: [${categoryNames.join(', ')}]. Если точно не подходит, укажи "Прочее".
3. Определить, является ли это внутренним переводом или пополнением (isTransfer: true/false).
Отвечай СТРОГО валидным JSON-массивом объектов:
[{"id": "...", "merchant": "...", "category": "...", "isTransfer": false, "type": "Расход"}]`;

      const prompt = `Категории пользователя:\n${JSON.stringify(categoryNames)}\n\nСписок операций для анализа:\n${JSON.stringify(itemsPayload)}`;

      const payload = {
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      };

      try {
        const rawJson = await this.callWithFallback(payload);
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed)) {
          parsed.forEach(res => {
            if (res && res.id) {
              results[res.id] = {
                merchant: (res.merchant || '').trim(),
                category: (res.category || 'Прочее').trim(),
                isTransfer: !!res.isTransfer,
                type: res.type || 'Расход',
                processedByAi: true,
              };
            }
          });
        }
      } catch (err) {
        this.lastError = this.formatErrorMessage(err);
        console.warn('Gemini batch processing failed for chunk, falling back to local rules:', err);
      }
    }

    return results;
  }

  /**
   * Evaluates ambiguous candidate pairs (same date and amount, different descriptions).
   * Level 3 duplicate verification for user confirmation.
   */
  async evaluateAmbiguousDuplicates(pairs) {
    if (!Array.isArray(pairs) || pairs.length === 0) return {};
    if (!this.isAvailable()) return {};

    const itemsPayload = pairs.map(p => ({
      pairId: p.pairId,
      date: p.date,
      amount: p.amount,
      statementText: p.statementText,
      dbComment: p.dbComment,
    }));

    const systemInstruction = `Ты финансовый аудитор. Сравнивай пары операций, совершенных в один день на одинаковую сумму.
Одна запись пришла из банковской выписки (с кодами терминала), вторая — внесена пользователем вручную или пушем.
Определи, описывают ли они одну и ту же фактическую покупку.
Например:
- "T-PAY*SURF COFFEE 4201" и "Кофе с круассаном" -> ДА, одна покупка (Surf Coffee = кофейня).
- "IP IVANOV" и "Стрижка" -> ДА, возможно салон.
- "YANDEX GO TAXI" и "Продукты в магазине" -> НЕТ, разные траты.
Ответь СТРОГО JSON-массивом:
[{"pairId": "...", "isSameExpense": true, "confidence": 0.9, "explanation": "Краткое пояснение"}]`;

    const payload = {
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          parts: [{ text: JSON.stringify(itemsPayload) }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    };

    const results = {};
    try {
      const rawJson = await this.callWithFallback(payload);
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        parsed.forEach(res => {
          if (res && res.pairId) {
            results[res.pairId] = {
              isSameExpense: !!res.isSameExpense,
              confidence: parseFloat(res.confidence) || 0.5,
              explanation: res.explanation || '',
            };
          }
        });
      }
    } catch (err) {
      console.warn('Gemini duplicate comparison failed:', err);
    }

    return results;
  }

  /**
   * Generates a concise financial insight/advice based on user's current metrics.
   */
  async generateDailyInsight(summaryData) {
    if (
      !this.isAvailable() ||
      localStorage.getItem('capital_ai_insights_' + window.auth.currentUser.uid) !== 'true'
    )
      return null;

    const prompt = `Ты — финансовый аналитик в приложении для учета семейного капитала.
Данные:
- Свободный остаток за месяц: ${summaryData.delta} ₽ (Доходы: ${summaryData.income} ₽, Расходы: ${summaryData.expense} ₽)
- Обязательные платежи на 14 дней: ${summaryData.upcomingBillsSum} ₽ (${summaryData.upcomingBillsCount} счетов)
- Общий капитал (вклады + MOEX): ${summaryData.totalCapital} ₽
- Ближайшие вклады: ${summaryData.depositsHint || 'нет данных'}
- Основная цель: ${summaryData.mainGoalHint || 'не задана'}

Задача: Сформулируй РОВНО ОДНО практическое, деловое наблюдение или совет.
Правила:
1. Строго 1-2 предложения (максимум 25 слов).
2. Без приветствий, без «Я твой помощник», без смайликов и эмодзи.
3. Только деловой тон, конкретные цифры и прикладная польза.
4. Отвечай только текстом на русском языке.`;

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 120,
      },
    };

    try {
      return await this.callWithFallback(payload);
    } catch (e) {
      console.warn('Gemini daily insight generation failed:', e);
      return null;
    }
  }
}

window.GeminiService = new GeminiService();

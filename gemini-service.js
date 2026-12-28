// Только ручная проверка связи. Ключ reCAPTCHA Enterprise публичный и привязан к GitHub Pages.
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
            { model, generationConfig: { maxOutputTokens: 64 } },
            { timeout: 30000 }
          );
          const result = await client.generateContent('Ответь OK');
          const text = result.response.text().trim();
          if (!text) throw Error('Empty response');
          this.primaryModel = model;
          return model;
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

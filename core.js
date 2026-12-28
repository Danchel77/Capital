// ==========================================
// PWA Service Worker & Offline Resilience
// ==========================================
let _swRefreshing = false;
if ('serviceWorker' in navigator) {
  // При смене контроллера (активации новой версии PWA) бесшовно перезагружаем вкладку один раз для отображения свежего интерфейса
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!_swRefreshing) {
      _swRefreshing = true;
      window.location.reload();
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then(reg => {
        // Принудительно проверяем наличие новой версии sw.js на сервере при каждом открытии
        reg.update().catch(() => {});

        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                newWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          }
        });
      })
      .catch(err => {
        console.warn('SW registration failed:', err);
      });
  });

  // При возврате пользователя на вкладку браузера проверяем обновления
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      navigator.serviceWorker.getRegistration().then(reg => {
        if (reg) reg.update().catch(() => {});
      });
    }
  });
}

function initOfflineResilience() {
  const badge = document.getElementById('offline-badge');

  function updateNetworkStatus() {
    const isOnline = navigator.onLine;
    if (badge) {
      if (!isOnline) {
        badge.classList.remove('hidden');
        badge.classList.add('inline-flex');
      } else {
        badge.classList.add('hidden');
        badge.classList.remove('inline-flex');
      }
    }
  }

  window.addEventListener('online', () => {
    updateNetworkStatus();
    showToast('Связь восстановлена • Синхронизация данных...');
    if (typeof auth !== 'undefined' && auth.currentUser) {
      fetchAllData();
    }
  });

  window.addEventListener('offline', () => {
    updateNetworkStatus();
    showToast('Офлайн-режим • Изменения сохраняются локально');
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateNetworkStatus);
  } else {
    updateNetworkStatus();
  }
}

initOfflineResilience();

// ==========================================
// Firebase Configuration & Initialization
// ==========================================
const firebaseConfig = {
  apiKey: 'AIzaSyC_JkUF__UfStFrTKecRasKqKBKXlQ4D88',
  authDomain: 'familybudget-4245a.firebaseapp.com',
  projectId: 'familybudget-4245a',
  storageBucket: 'familybudget-4245a.firebasestorage.app',
  messagingSenderId: '129164761119',
  appId: '1:129164761119:web:0303fd6ccd41e071655d2a',
};

// Инициализируем приложение
let db = null;
let auth = null;

if (typeof firebase !== 'undefined') {
  if (!firebase.apps || !firebase.apps.length) {
    try {
      firebase.initializeApp(firebaseConfig);
    } catch (e) {
      console.warn('Firebase init error:', e);
    }
  }
  if (typeof firebase.firestore === 'function') {
    db = firebase.firestore();
    // Включаем поддержку офлайн-режима Firestore
    try {
      db.enablePersistence({ synchronizeTabs: true }).catch(err => {
        if (err.code === 'failed-precondition') {
          console.warn('Firestore persistence failed: Multiple tabs open');
        } else if (err.code === 'unimplemented') {
          console.warn('Firestore persistence is not supported by the browser');
        }
      });
    } catch (_e) {
      /* ignore */
    }
  }
  if (typeof firebase.auth === 'function') {
    auth = firebase.auth();
  }
}

window.db = db;
window.auth = auth;

// ==========================================
// Global Application State (Cache)
// ==========================================
window.Cache = {
  transactions: [],
  categories: { expense: [], income: [] },
  deposits: [],
  broker: null,
  goals: [],
  categoryRules: [],
  budgetPlan: {},
  calendarBills: [],
  settings: {},
  userProfile: { displayName: 'Пользователь', avatarId: '' },
  family: null,
  brokerAssets: [],
};
let Cache = window.Cache;

function resetGlobalCache() {
  stopRealtimeListeners();
  window.Cache = {
    transactions: [],
    categories: { expense: [], income: [] },
    deposits: [],
    broker: null,
    brokerAssets: [],
    goals: [],
    categoryRules: [],
    budgetPlan: {},
    calendarBills: [],
    settings: {},
    userProfile: { displayName: 'Пользователь', avatarId: '' },
    family: null,
    isInitialDataLoaded: false,
    isServerSyncComplete: false,
  };
  Cache = window.Cache;

  // Сброс базовых состояний аналитики и анимаций
  window._budgetBaselineState = null;
  window._budgetLastRenderedState = null;
  window._budgetTabDirty = true;
  window._transactionsTabDirty = true;
  window._depositsTabDirty = true;
  window._brokerTabDirty = true;
  window._initialAnimationDone = false;
  window.lastAddedTxIds = [];

  // Очистка DOM-списков от данных предыдущего аккаунта
  const txList = document.getElementById('transactions-list');
  if (txList) txList.innerHTML = '';
  const depList = document.getElementById('deposits-list');
  if (depList) depList.innerHTML = '';
  const brList = document.getElementById('broker-deposits-list');
  if (brList) brList.innerHTML = '';
  const goalsList = document.getElementById('goals-list');
  if (goalsList) goalsList.innerHTML = '';
  const calList = document.getElementById('budget-calendar-list');
  if (calList) calList.innerHTML = '';
  const catLimitsList = document.getElementById('budget-category-limits-list');
  if (catLimitsList) catLimitsList.innerHTML = '';
  const expEl = document.getElementById('month-expense');
  if (expEl) expEl.innerText = '0 ₽';
  const incEl = document.getElementById('month-income');
  if (incEl) incEl.innerText = '0 ₽';

  return Cache;
}

// Global chart references
window.monthlyChartObj = null;
window.categoryChartObj = null;
window.brokerChartObj = null;

function getCurrentUserProfile() {
  const user = typeof auth !== 'undefined' ? auth.currentUser : null;
  const defName = user
    ? user.displayName ||
      (user.email?.includes('@budget.local')
        ? user.email.replace('@budget.local', '')
        : user.email?.split('@')[0]) ||
      'Пользователь'
    : 'Пользователь';
  const rawAvatarId = Cache?.userProfile?.avatarId;
  const avatarId =
    rawAvatarId !== undefined && rawAvatarId !== null && rawAvatarId !== '' ? rawAvatarId : 'user';
  return {
    displayName: Cache?.userProfile?.displayName || defName,
    avatarId: avatarId,
  };
}

// Переменные текущего редактирования
let currentEditId = null;
let currentEditTable = null;

// ==========================================
// Database CRUD & Sync Operations
// ==========================================

// Хелпер очистки объекта от undefined перед отправкой в Firestore
function cleanFirestoreData(data) {
  if (!data || typeof data !== 'object') return data;
  if (data instanceof Date) return data;
  const clean = Array.isArray(data) ? [] : {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) {
      clean[key] = null;
    } else if (val && typeof val === 'object' && !(val instanceof Date)) {
      clean[key] = cleanFirestoreData(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

// Хелпер доступа к коллекции: если подключен семейный бюджет — возвращает подколлекцию семьи, иначе личную
function getUserCol(table) {
  const user = auth.currentUser;
  if (!user) throw new Error('Пользователь не авторизован');

  let colRef;
  if (Cache?.family?.id) {
    colRef = db.collection('families').doc(Cache.family.id).collection(table);
  } else {
    colRef = db.collection('users').doc(user.uid).collection(table);
  }

  // Защита от сбоя Firestore DocumentReference.update/set из-за undefined полей
  const origDoc = colRef.doc.bind(colRef);
  colRef.doc = function (docId) {
    const docRef = origDoc(docId);
    const origUpdate = docRef.update.bind(docRef);
    const origSet = docRef.set.bind(docRef);

    docRef.update = function (data, ...rest) {
      return origUpdate(cleanFirestoreData(data), ...rest);
    };
    docRef.set = function (data, ...rest) {
      return origSet(cleanFirestoreData(data), ...rest);
    };
    return docRef;
  };

  return colRef;
}

function hideLoadingScreen() {
  if (
    typeof window.hideLoadingScreen === 'function' &&
    window.hideLoadingScreen !== hideLoadingScreen
  ) {
    window.hideLoadingScreen();
    return;
  }
  const ls = document.getElementById('loading-screen');
  if (!ls || ls.dataset.hiding === 'true') return;
  ls.dataset.hiding = 'true';
  ls.classList.add('loading-screen--exit');

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    window._loadingScreenElement = ls;
    if (ls.parentNode) {
      ls.parentNode.removeChild(ls);
    }
  };
  ls.addEventListener('transitionend', cleanup, { once: true });
  setTimeout(cleanup, 450);
}

function showLoadingScreen() {
  if (
    typeof window.showLoadingScreen === 'function' &&
    window.showLoadingScreen !== showLoadingScreen
  ) {
    window.showLoadingScreen();
    return;
  }
  let ls = document.getElementById('loading-screen');
  if (!ls && window._loadingScreenElement) {
    ls = window._loadingScreenElement;
    document.body.prepend(ls);
  }
  if (!ls) return;
  ls.dataset.hiding = 'false';
  ls.classList.remove('loading-screen--exit', 'hidden');
  ls.style.opacity = '1';
  ls.style.transform = 'scale(1)';
  ls.style.pointerEvents = 'auto';
}

async function fetchAllData(isSilent = false) {
  const tables = [
    'Transactions',
    'Deposits',
    'Broker',
    'Goals',
    'Categories',
    'CategoryRules',
    'BudgetPlan',
    'CalendarBills',
    'BrokerAssets',
  ];

  // ЭТАП 1: Мгновенное чтение из локального кэша IndexedDB (15-40 мс)
  try {
    const cachedSnaps = await Promise.all(
      tables.map(tbl => getUserCol(tbl).get({ source: 'cache' }))
    );
    if (Array.isArray(cachedSnaps) && cachedSnaps.some(s => s && !s.empty)) {
      await applySnapshotsToUI(cachedSnaps, false);
      hideLoadingScreen();
    }
  } catch (_e) {
    /* ignore */
  }

  // ЭТАП 2: Фоновая синхронизация со свежими данными сервера
  let syncToastTimer = null;
  try {
    if (!isSilent) {
      showToast('Синхронизация...', false, true);
      syncToastTimer = setTimeout(() => {
        if (typeof dismissToast === 'function') dismissToast(0);
      }, 2500);
    }
    const serverSnaps = await Promise.all(tables.map(tbl => getUserCol(tbl).get()));
    await applySnapshotsToUI(serverSnaps, true);
    const syncTimeEl = document.getElementById('last-sync');
    if (syncTimeEl) {
      syncTimeEl.innerText = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    if (syncToastTimer) clearTimeout(syncToastTimer);
    if (!isSilent && typeof dismissToast === 'function') {
      dismissToast(0);
    }
    hideLoadingScreen();

    if (typeof checkFamilyBudgetReviewPrompt === 'function') {
      checkFamilyBudgetReviewPrompt();
    }
    initRealtimeListeners();
  } catch (_err) {
    if (syncToastTimer) clearTimeout(syncToastTimer);
    if (!isSilent && typeof dismissToast === 'function') {
      dismissToast(0);
    }
    hideLoadingScreen();
    if (Cache) {
      Cache.isServerSyncComplete = true;
      if (typeof renderBudgetTab === 'function') renderBudgetTab();
    } else if (!isSilent) {
      showToast('Нет подключения к сети', true);
    }
    initRealtimeListeners();
  }
}

// ==========================================
// Real-time Firestore Listeners (Family Sync)
// ==========================================
let _realtimeUnsubscribes = [];

function stopRealtimeListeners() {
  if (Array.isArray(_realtimeUnsubscribes) && _realtimeUnsubscribes.length > 0) {
    _realtimeUnsubscribes.forEach(unsub => {
      try {
        if (typeof unsub === 'function') unsub();
      } catch {
        /* ignore */
      }
    });
    _realtimeUnsubscribes = [];
  }
}

function initRealtimeListeners() {
  stopRealtimeListeners();

  const user = auth?.currentUser;
  if (!user || !db) return;

  // 1. Слушатель транзакций (Transactions) с оптимизацией 12 месяцев + авто-подгрузкой архива
  try {
    const unsubTx = getUserCol('Transactions').onSnapshot(
      { includeMetadataChanges: true },
      snapshot => {
        // Пропускаем незавершенные локальные записи — Optimistic UI уже обновил экран
        if (snapshot.metadata.hasPendingWrites) return;

        const changes = snapshot.docChanges();
        if (changes.length === 0) return;

        const data = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

        // Мерджим с уже дозагруженным архивом прошлых лет (если был дозагружен)
        if (
          Array.isArray(window._loadedArchiveTransactions) &&
          window._loadedArchiveTransactions.length > 0
        ) {
          const map = new Map();
          data.forEach(t => map.set(t.id, t));
          window._loadedArchiveTransactions.forEach(t => {
            if (!map.has(t.id)) map.set(t.id, t);
          });
          Cache.transactions = processTransactions(Array.from(map.values()));
        } else {
          Cache.transactions = processTransactions(data);
        }

        markTabsDirty();
        const currentTab =
          typeof window.getCurrentActiveTab === 'function'
            ? window.getCurrentActiveTab()
            : localStorage.getItem('budget_active_tab') || 'budget';

        if (currentTab === 'transactions' && typeof renderTransactions === 'function') {
          renderTransactions();
        } else if (currentTab === 'budget' && typeof renderBudgetTab === 'function') {
          renderBudgetTab();
        }

        if (typeof window.syncWidgetData === 'function') {
          window.syncWidgetData();
        }

        const syncTimeEl = document.getElementById('last-sync');
        if (syncTimeEl) {
          syncTimeEl.innerText = new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          });
        }
      },
      err => {
        console.warn('Realtime Transactions listener warning:', err);
      }
    );
    _realtimeUnsubscribes.push(unsubTx);
  } catch (err) {
    console.warn('Не удалось подключить Realtime-слушатель Transactions:', err);
  }

  // 2. Слушатель бюджетного плана (BudgetPlan)
  try {
    const unsubPlan = getUserCol('BudgetPlan').onSnapshot(
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata.hasPendingWrites) return;
        const changes = snapshot.docChanges();
        if (changes.length === 0) return;

        Cache.budgetPlan = !snapshot.empty && snapshot.docs[0] ? snapshot.docs[0].data() : {};
        if (typeof renderBudgetTab === 'function') {
          renderBudgetTab();
        }
      },
      err => console.warn('Realtime BudgetPlan listener warning:', err)
    );
    _realtimeUnsubscribes.push(unsubPlan);
  } catch (err) {
    console.warn('Не удалось подключить Realtime-слушатель BudgetPlan:', err);
  }

  // 3. Слушатель счетов и календаря (CalendarBills)
  try {
    const unsubBills = getUserCol('CalendarBills').onSnapshot(
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata.hasPendingWrites) return;
        const changes = snapshot.docChanges();
        if (changes.length === 0) return;

        Cache.calendarBills = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        if (typeof renderBudgetTab === 'function') {
          renderBudgetTab();
        }
      },
      err => console.warn('Realtime CalendarBills listener warning:', err)
    );
    _realtimeUnsubscribes.push(unsubBills);
  } catch (err) {
    console.warn('Не удалось подключить Realtime-слушатель CalendarBills:', err);
  }

  // 4. Слушатель активов брокерского портфеля (BrokerAssets)
  try {
    const unsubAssets = getUserCol('BrokerAssets').onSnapshot(
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata.hasPendingWrites) return;
        const changes = snapshot.docChanges();
        if (changes.length === 0) return;

        Cache.brokerAssets = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        if (typeof renderBroker === 'function') {
          renderBroker();
        }
      },
      err => console.warn('Realtime BrokerAssets listener warning:', err)
    );
    _realtimeUnsubscribes.push(unsubAssets);
  } catch (err) {
    console.warn('Не удалось подключить Realtime-слушатель BrokerAssets:', err);
  }

  // 5. Слушатель документа семьи (если пользователь в семье)
  if (Cache?.family?.id) {
    try {
      const unsubFam = db
        .collection('families')
        .doc(Cache.family.id)
        .onSnapshot(
          docSnap => {
            if (docSnap.exists) {
              const famData = docSnap.data() || {};
              const members = Array.isArray(famData.members) ? famData.members : [];
              Cache.family = { id: docSnap.id, ...famData, members };
              if (typeof updateHeaderProfileUI === 'function') updateHeaderProfileUI();
              if (typeof renderFamilySettingsUI === 'function') renderFamilySettingsUI();
            }
          },
          err => console.warn('Realtime Family listener warning:', err)
        );
      _realtimeUnsubscribes.push(unsubFam);
    } catch (err) {
      console.warn('Не удалось подключить Realtime-слушатель Family:', err);
    }
  }
}

window.initRealtimeListeners = initRealtimeListeners;
window.stopRealtimeListeners = stopRealtimeListeners;

// --- БД И ЛОГИКА ---
async function fetchCollection(table) {
  try {
    const querySnapshot = await getUserCol(table).get();
    const data = querySnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    switch (table) {
      case 'Transactions':
        Cache.transactions = processTransactions(data);
        if (typeof renderTransactions === 'function') renderTransactions();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        break;
      case 'Deposits':
        Cache.deposits = processDeposits(data, Cache.goals);
        if (typeof renderDeposits === 'function') renderDeposits();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        break;
      case 'Broker':
        Cache.broker = processBroker(data, Cache.goals);
        if (typeof renderBroker === 'function') renderBroker();
        break;
      case 'BrokerAssets':
        Cache.brokerAssets = data;
        if (typeof renderBroker === 'function') renderBroker();
        break;
      case 'CalendarBills':
        Cache.calendarBills = data;
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        break;
      case 'Goals':
        Cache.goals = data;
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        if (typeof renderDeposits === 'function') renderDeposits();
        if (typeof renderBroker === 'function') renderBroker();
        if (typeof updateGoalDropdowns === 'function') updateGoalDropdowns();
        break;
      case 'Categories': {
        const prevCats = Cache.categories || { expense: [], income: [] };
        const fetchedCats =
          typeof processCategories === 'function'
            ? processCategories(data)
            : { expense: [], income: [] };
        // Сохраняем локально созданные категории, если они еще не успели синхронизироваться в ответе БД
        (prevCats.expense || []).forEach(e => {
          if (e && e.name && !fetchedCats.expense.some(item => item && item.name === e.name)) {
            fetchedCats.expense.push(e);
          }
        });
        (prevCats.income || []).forEach(i => {
          if (i && i.name && !fetchedCats.income.some(item => item && item.name === i.name)) {
            fetchedCats.income.push(i);
          }
        });
        Cache.categories = fetchedCats;
        if (typeof renderTransactions === 'function') renderTransactions();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        if (window._lastParsedTransactions && typeof window.renderFilteredRows === 'function') {
          window.renderFilteredRows(window._lastParsedTransactions);
        }
        break;
      }
      case 'CategoryRules':
        Cache.categoryRules = await processOrSeedRules(querySnapshot);
        break;
      case 'BudgetPlan':
        Cache.budgetPlan = data.length ? data[0] : {};
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        break;
    }
  } catch (_e) {
    showToast('Ошибка загрузки', true);
  }
}

// Загрузка архива транзакций за указанный год по требованию (On-Demand Archive Fetcher)
async function fetchTransactionsForYear(yearNum) {
  if (!yearNum || !getUserCol) return [];
  try {
    const startStr = `${yearNum}-01-01`;
    const endStr = `${yearNum}-12-31T23:59:59`;

    // Делаем разовый запрос в Firestore
    const col = getUserCol('Transactions');
    const snapshot = await col.where('date', '>=', startStr).where('date', '<=', endStr).get();

    const yearData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    // Сохраняем в кэш архива
    window._loadedArchiveTransactions = window._loadedArchiveTransactions || [];
    const existingIds = new Set(window._loadedArchiveTransactions.map(t => t.id));
    yearData.forEach(t => {
      if (!existingIds.has(t.id)) {
        window._loadedArchiveTransactions.push(t);
        existingIds.add(t.id);
      }
    });

    // Мерджим с текущим Cache.transactions
    const allFlat =
      typeof getAllCachedTransactionsFlat === 'function' ? getAllCachedTransactionsFlat() : [];
    const map = new Map();
    allFlat.forEach(t => map.set(t.id, t));
    yearData.forEach(t => map.set(t.id, t));

    if (typeof processTransactions === 'function') {
      Cache.transactions = processTransactions(Array.from(map.values()));
    }

    if (typeof renderTransactions === 'function') {
      renderTransactions();
    }

    return yearData;
  } catch (err) {
    console.warn(`Не удалось загрузить архив за ${yearNum} год:`, err);
    return [];
  }
}
window.fetchTransactionsForYear = fetchTransactionsForYear;

// Гибридная загрузка: системный словарь из default-rules.js + пользовательские оверрайды из Firestore
async function processOrSeedRules(snapshot) {
  const userDocs = snapshot ? snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) : [];
  const norm = str =>
    typeof StatementCategorizer !== 'undefined'
      ? StatementCategorizer.normalize(str)
      : String(str || '')
          .toLowerCase()
          .trim();

  const disabledPatterns = new Set(userDocs.filter(d => d.disabled).map(d => norm(d.pattern)));

  const customRules = userDocs
    .filter(d => !d.disabled && d.pattern && d.category)
    .map(d => ({
      id: d.id,
      pattern: d.pattern.trim(),
      category: d.category,
      isSystem: false,
    }));

  const customMap = new Map();
  customRules.forEach(r => customMap.set(norm(r.pattern), r));

  const systemDefaults = window.DEFAULT_CATEGORY_RULES || [];
  const combined = [];

  systemDefaults.forEach((rule, idx) => {
    const patKey = norm(rule.pattern);
    if (disabledPatterns.has(patKey)) return;

    if (customMap.has(patKey)) {
      combined.push(customMap.get(patKey));
      customMap.delete(patKey);
    } else {
      combined.push({
        id: 'sys_' + idx,
        pattern: rule.pattern,
        category: rule.category,
        isSystem: true,
      });
    }
  });

  customMap.forEach(rule => combined.push(rule));
  return combined;
}

async function applySnapshotsToUI(
  [txS, depS, brS, goalS, catS, rulesS, planS, billsS, assetsS],
  fromServer = false
) {
  const txData = txS.docs.map(d => ({ id: d.id, ...d.data() }));
  const depData = depS.docs.map(d => ({ id: d.id, ...d.data() }));
  const brData = brS.docs.map(d => ({ id: d.id, ...d.data() }));
  const goalData = goalS ? goalS.docs.map(d => ({ id: d.id, ...d.data() })) : [];
  const planData = planS && !planS.empty ? planS.docs[0].data() : {};
  const billsData = billsS ? billsS.docs.map(d => ({ id: d.id, ...d.data() })) : [];
  const assetsData =
    assetsS && assetsS.docs ? assetsS.docs.map(d => ({ id: d.id, ...d.data() })) : [];

  const processedDeposits = processDeposits(depData, goalData);
  const processedBroker = processBroker(brData, goalData);
  const catData = catS.docs.map(d => ({ id: d.id, ...d.data() }));
  const categories = processCategories(catData);

  const existingSettings = Cache && Cache.settings ? Cache.settings : {};
  const existingUserProfile =
    Cache && Cache.userProfile ? Cache.userProfile : { displayName: 'Пользователь', avatarId: '' };
  const existingFamily = Cache && Cache.family ? Cache.family : null;
  const wasServerSyncComplete = Cache ? !!Cache.isServerSyncComplete : false;

  Cache = {
    isInitialDataLoaded: true,
    isServerSyncComplete: fromServer || wasServerSyncComplete,
    settings: existingSettings,
    userProfile: existingUserProfile,
    family: existingFamily,
    transactions: processTransactions(txData),
    deposits: processedDeposits,
    broker: processedBroker,
    brokerAssets: assetsData,
    goals: processGoals(goalData),
    categories: categories,
    categoryRules: await processOrSeedRules(rulesS),
    budgetPlan: planData,
    calendarBills: billsData,
  };
  window.Cache = Cache;

  if (typeof updateGoalDropdowns === 'function') updateGoalDropdowns();

  // Умный ленивый рендеринг: мгновенно строим DOM только для АКТИВНОЙ вкладки
  markTabsDirty();
  const currentTab =
    typeof window.getCurrentActiveTab === 'function'
      ? window.getCurrentActiveTab()
      : localStorage.getItem('budget_active_tab') || 'budget';

  if (currentTab === 'transactions') {
    if (typeof renderTransactions === 'function') renderTransactions();
    window._transactionsTabDirty = false;
    window._transactionsTabRendered = true;
  } else if (currentTab === 'deposits') {
    if (typeof renderDeposits === 'function') renderDeposits();
    window._depositsTabDirty = false;
    window._depositsTabRendered = true;
  } else if (currentTab === 'broker') {
    if (typeof renderBroker === 'function') renderBroker();
    window._brokerTabDirty = false;
    window._brokerTabRendered = true;
  } else {
    if (typeof renderBudgetTab === 'function') renderBudgetTab();
    window._budgetTabDirty = false;
    window._budgetTabRendered = true;
  }

  if (typeof updateDepositsBadge === 'function') {
    updateDepositsBadge();
  } else if (typeof checkAndCreditMaturedDeposits === 'function') {
    checkAndCreditMaturedDeposits();
  }

  // Фоновая синхронизация данных для мобильных виджетов
  if (typeof window.syncWidgetData === 'function') {
    window.syncWidgetData();
  }

  // Фоновая актуализация котировок портфеля и дневного среза
  if (typeof window.autoUpdateBrokerQuotesAndSnapshot === 'function') {
    window.autoUpdateBrokerQuotesAndSnapshot();
  }

  // Фиксируем завершение первичной анимации счетчиков после их первого появления
  setTimeout(() => {
    window._initialAnimationDone = true;
  }, 1400);
}

// Управление флагами обновления табов (кэширование DOM)
function markTabsDirty() {
  window._budgetTabDirty = true;
  window._transactionsTabDirty = true;
  window._depositsTabDirty = true;
  window._brokerTabDirty = true;
}
window.markTabsDirty = markTabsDirty;

// Флаг однократного проигрывания анимации шкал и сумм бюджета после внесения трат
function triggerBudgetExpenseAnimation() {
  window._budgetNeedsExpenseAnimation = true;
  window._budgetTabDirty = true;
  if (!window._budgetBaselineState && window._budgetLastRenderedState) {
    window._budgetBaselineState = { ...window._budgetLastRenderedState };
  }
}
window.triggerBudgetExpenseAnimation = triggerBudgetExpenseAnimation;

/* Универсальная оптимистичная функция добавления/обновления (0мс отклик) */
async function submitAction(btnId, table, data) {
  const btn = document.getElementById(btnId);
  if (btn) btn.disabled = true;

  const isEdit = !!(currentEditId && currentEditTable === table);
  const targetId = currentEditId;

  // 1. Мгновенно закрываем форму в 0мс
  if (btn) {
    const formContainer = btn.closest('form')?.parentElement;
    if (formContainer) formContainer.classList.add('hidden');
    btn.disabled = false;
    btn.innerText = isEdit ? 'Сохранить изменения' : btn.innerText;
  }

  currentEditId = null;
  currentEditTable = null;

  // 2. Оптимистично обновляем данные в памяти Cache и вызываем моментальный перерендер
  if (table === 'Transactions') {
    const userProfile =
      typeof getCurrentUserProfile === 'function'
        ? getCurrentUserProfile()
        : Cache?.userProfile || { displayName: 'Пользователь', avatarId: 'user' };
    const defaultAuthor = {
      uid: auth?.currentUser?.uid || '',
      name: userProfile.displayName,
      avatarId: userProfile.avatarId || 'user',
    };

    const now = Date.now();
    const items = Array.isArray(data) ? data : [data];
    items.forEach((item, idx) => {
      if (!item.author) item.author = defaultAuthor;
      if (!item.createdAt) item.createdAt = now + idx;
    });

    const newIds = items.map((item, idx) => (isEdit ? targetId : `opt_tx_${now}_${idx}`));
    window.lastAddedTxIds = newIds;
    window.lastAddedTxTime = now;

    const allFlat =
      typeof getAllCachedTransactionsFlat === 'function' ? getAllCachedTransactionsFlat() : [];
    items.forEach((item, idx) => {
      const id = newIds[idx];
      const parsedDate =
        (typeof parseAnyDate === 'function' ? parseAnyDate(item.date) : new Date(item.date)) ||
        new Date();
      const txObj = {
        id,
        type: item.type || 'Расход',
        amount: parseAmount(item.amount),
        date: formatDateStr(parsedDate, 'yyyy-MM-dd'),
        rawDate: formatDateStr(parsedDate, 'yyyy-MM-dd'),
        formattedDate: formatDateStr(parsedDate, 'dd.MM.yyyy'),
        category: item.category,
        comment:
          typeof getTxComment === 'function'
            ? getTxComment(item)
            : item.comment ||
              item.description ||
              item.merchant ||
              item.title ||
              item.name ||
              item.note ||
              item.notes ||
              item.payee ||
              item.details ||
              '',
        description:
          typeof getTxComment === 'function'
            ? getTxComment(item)
            : item.comment ||
              item.description ||
              item.merchant ||
              item.title ||
              item.name ||
              item.note ||
              item.notes ||
              item.payee ||
              item.details ||
              '',
        author: item.author || defaultAuthor,
        excludeFromBudget: !!item.excludeFromBudget,
        spreadMonths: parseInt(item.spreadMonths, 10) || 1,
        isBillPayment: !!item.isBillPayment,
        billId: item.billId || null,
        billName: item.billName || '',
        billType:
          item.billType ||
          (item.spreadMonths > 1 ? 'onetime' : item.isBillPayment ? 'recurring' : ''),
        createdAt: item.createdAt || now + idx,
        timestamp: item.createdAt || now + idx,
      };
      if (isEdit) {
        const foundIdx = allFlat.findIndex(t => t.id === targetId);
        if (foundIdx !== -1) allFlat[foundIdx] = { ...allFlat[foundIdx], ...txObj };
        else allFlat.unshift(txObj);
      } else {
        allFlat.unshift(txObj);
      }
    });

    if (typeof processTransactions === 'function') {
      Cache.transactions = processTransactions(allFlat);
    }
    const hasExpensesInSubmit = items.some(
      d =>
        d.type === 'Расход' ||
        d.type === 'expense' ||
        String(d.type || '')
          .trim()
          .toLowerCase() === 'расход' ||
        d.isBillPayment
    );
    if (hasExpensesInSubmit) {
      triggerBudgetExpenseAnimation();
    }
    markTabsDirty();
    if (typeof renderTransactions === 'function') renderTransactions();
    if (typeof renderBudgetTab === 'function') renderBudgetTab();
  } else if (table === 'Deposits') {
    if (!Cache.deposits) Cache.deposits = [];
    if (isEdit) {
      const idx = Cache.deposits.findIndex(d => d.id === targetId);
      if (idx !== -1) Cache.deposits[idx] = { ...Cache.deposits[idx], ...data, id: targetId };
    } else {
      const optId = `opt_dep_${Date.now()}`;
      Cache.deposits.unshift(...processDeposits([{ ...data, id: optId }]));
    }
    markTabsDirty();
    if (typeof renderDeposits === 'function') renderDeposits();
    if (typeof renderBudgetTab === 'function') renderBudgetTab();
  }

  // 3. Асинхронное фоновое сохранение в Firestore
  try {
    const saveTime = Date.now();
    if (isEdit) {
      await getUserCol(table).doc(targetId).update(data);
    } else if (Array.isArray(data)) {
      const batch = db.batch();
      const realAddedIds = [];
      data.forEach((item, idx) => {
        const docRef = getUserCol(table).doc();
        batch.set(docRef, {
          ...item,
          createdAt: item.createdAt || saveTime + idx,
        });
        realAddedIds.push(docRef.id);
      });
      await batch.commit();
      window.lastAddedTxIds = realAddedIds;
    } else {
      const payload = {
        ...data,
        createdAt: data.createdAt || saveTime,
      };
      const docRef = await getUserCol(table).add(payload);
      if (table === 'Transactions') {
        window.lastAddedTxIds = [docRef.id];
      }
    }

    // Фоновая тихая синхронизация коллекции
    fetchCollection(table).catch(() => {});
  } catch (e) {
    console.error('Ошибка сохранения:', e);
    showToast('Ошибка сохранения: ' + (e.message || ''), true);
    fetchCollection(table).catch(() => {});
  }
}

function deleteRecord(table, id) {
  showDialog('Удаление', 'Точно удалить запись? Это нельзя отменить.', true, async () => {
    try {
      // Плавная анимация схлопывания и исчезновения удаляемого элемента
      const targetEl =
        document.querySelector(`.card[data-id="${id}"]`) ||
        document.querySelector(`[data-id="${id}"]`);
      if (targetEl) {
        targetEl.classList.add('tx-row-deleting');
        setTimeout(() => targetEl.remove(), 250);
      }

      // Мгновенно удаляем из локального кэша Cache в 0мс
      if (table === 'Transactions') {
        const allTxs =
          typeof getAllCachedTransactionsFlat === 'function' ? getAllCachedTransactionsFlat() : [];
        const deletedTx = allTxs.find(t => t.id === id);
        const filtered = allTxs.filter(t => t.id !== id);
        if (typeof processTransactions === 'function') {
          Cache.transactions = processTransactions(filtered);
        }
        if (typeof triggerBudgetExpenseAnimation === 'function') {
          triggerBudgetExpenseAnimation();
        }
        markTabsDirty();
        if (typeof renderTransactions === 'function') renderTransactions();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();

        if (typeof handleTransactionsDeleted === 'function') {
          handleTransactionsDeleted([id], deletedTx ? [deletedTx] : []).catch(() => {});
        }

        // Если удаляемая операция была разовой тратой, покрытой из цели — восполняем цель
        if (deletedTx && deletedTx.fundingGoalId) {
          const refundAmt =
            parseFloat(deletedTx.fundingGoalAmount) || parseFloat(deletedTx.amount) || 0;
          if (refundAmt > 0 && typeof adjustGoalSaved === 'function') {
            adjustGoalSaved(deletedTx.fundingGoalId, refundAmt).catch(err => {
              console.error('Ошибка восполнения цели при удалении операции:', err);
            });
          }
        }
      } else if (table === 'Deposits') {
        if (Array.isArray(Cache?.deposits)) {
          Cache.deposits = Cache.deposits.filter(d => d.id !== id);
        }
        markTabsDirty();
        if (typeof renderDeposits === 'function') renderDeposits();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
      } else if (table === 'Goals') {
        if (Array.isArray(Cache?.goals)) {
          Cache.goals = Cache.goals.filter(g => g.id !== id);
        }
        markTabsDirty();
        if (typeof renderBudgetTab === 'function') renderBudgetTab();
        if (typeof updateGoalDropdowns === 'function') updateGoalDropdowns();
      }

      // Фоновое удаление из Firestore
      await getUserCol(table).doc(id).delete();

      fetchCollection(table).catch(() => {});
    } catch (e) {
      console.error(e);
      showToast('Ошибка удаления', true);
      fetchCollection(table).catch(() => {});
    }
  });
}

// Корректировка накоплений цели (списание при разовой покупке или возврат при удалении/отмене)
async function adjustGoalSaved(goalId, deltaAmount, existingBatch = null) {
  if (!goalId || !deltaAmount) return null;
  const numDelta =
    typeof deltaAmount === 'number'
      ? deltaAmount
      : parseFloat(
          String(deltaAmount || 0)
            .replace(/\s/g, '')
            .replace(/,/g, '.')
        ) || 0;
  if (numDelta === 0) return null;

  const goals = Cache?.goals || [];
  const goal = goals.find(g => g.id === goalId);
  if (!goal) return null;

  const oldSaved = parseFloat(goal.saved) || 0;
  const newSaved = Math.max(0, Math.round(oldSaved + numDelta));
  goal.saved = newSaved;

  const target = parseFloat(goal.target) || 0;
  let newStatus = goal.status || 'В процессе';
  if (target > 0) {
    if (newSaved >= target) newStatus = 'Выполнена';
    else if (goal.status === 'Выполнена' && newSaved < target) newStatus = 'В процессе';
  }
  goal.status = newStatus;

  try {
    const col = getUserCol('Goals');
    const updateData = {
      saved: newSaved,
      status: newStatus,
      updatedAt: Date.now(),
    };

    if (existingBatch) {
      existingBatch.update(col.doc(goalId), updateData);
    } else {
      await col.doc(goalId).update(updateData);
    }

    if (typeof markTabsDirty === 'function') markTabsDirty();
    if (typeof renderBudgetTab === 'function') renderBudgetTab();
    if (typeof renderBudgetGoals === 'function' && Cache?.budgetPlan) {
      renderBudgetGoals(Cache.goals, Cache.budgetPlan, Cache.calendarBills || []);
    }
  } catch (err) {
    console.error('Ошибка обновления накоплений цели:', err);
  }

  return goal;
}
window.adjustGoalSaved = adjustGoalSaved;

// Инициализация профиля ТОЛЬКО если это совершенно новый пользователь
async function initNewUserIfNeeded(user) {
  try {
    const userDocRef = db.collection('users').doc(user.uid);
    const userDoc = await userDocRef.get();

    // Пользователь уже зарегистрирован и настроен — сразу выходим
    if (userDoc.exists) return;

    // Новый аккаунт: создаем профиль и начальные категории со словарем
    await seedNewUserInitialData(user);
  } catch (e) {
    console.error('Ошибка инициализации профиля:', e);
  }
}

// Заполнение начальных категорий и правил для нового аккаунта
async function seedNewUserInitialData(user) {
  try {
    const batch = db.batch();

    const displayName = user.displayName || user.email?.split('@')[0] || 'Пользователь';
    // Документ пользователя
    batch.set(
      db.collection('users').doc(user.uid),
      {
        migrated: true,
        displayName: displayName,
        email: user.email || '',
        profile: {
          displayName: displayName,
          avatarId: '',
        },
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    await batch.commit();
  } catch (err) {
    console.error('Ошибка инициализации нового пользователя:', err);
  }
}

// ==========================================
// Formatting & Utility Functions
// ==========================================

// Режим приватности (скрытие/показ сумм для защиты от посторонних глаз)
window.isPrivacyModeEnabled = (function () {
  try {
    return localStorage.getItem('budget_privacy_mode') === '1';
  } catch (_e) {
    return false;
  }
})();

const EYE_SVG_OPEN = `<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_SVG_CLOSED = `<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

function updatePrivacyModeUI() {
  const isPrivate = !!window.isPrivacyModeEnabled;
  const iconContainer = document.getElementById('privacy-icon-container');
  const toggleBtn = document.getElementById('privacy-toggle-btn');

  if (document.body) {
    document.body.classList.toggle('privacy-mode-active', isPrivate);
  }

  if (iconContainer) {
    iconContainer.innerHTML = isPrivate ? EYE_SVG_CLOSED : EYE_SVG_OPEN;
  }

  if (toggleBtn) {
    if (isPrivate) {
      toggleBtn.classList.add('bg-white/10', 'border-white/20', 'text-white', 'shadow-sm');
      toggleBtn.classList.remove('bg-[#151821]', 'border-white/[0.08]', 'text-zinc-400');
      toggleBtn.title = 'Показать суммы';
    } else {
      toggleBtn.classList.remove('bg-white/10', 'border-white/20', 'text-white', 'shadow-sm');
      toggleBtn.classList.add('bg-[#151821]', 'border-white/[0.08]', 'text-zinc-400');
      toggleBtn.title = 'Скрыть суммы';
    }
  }
}

function togglePrivacyMode() {
  window.isPrivacyModeEnabled = !window.isPrivacyModeEnabled;
  try {
    localStorage.setItem('budget_privacy_mode', window.isPrivacyModeEnabled ? '1' : '0');
  } catch (_e) {
    /* ignore */
  }

  updatePrivacyModeUI();

  if (typeof navigator !== 'undefined' && navigator.vibrate) {
    try {
      navigator.vibrate(15);
    } catch (_e) {
      /* ignore */
    }
  }

  // Мгновенное визуальное переключение без назойливого тоста
  if (typeof markTabsDirty === 'function') markTabsDirty();

  // 1. Мгновенно обновляем все строки в форме добавления операций (бейджи крупных трат и превью распределения)
  document.querySelectorAll('#tx-items-list .tx-item').forEach(row => {
    const amountInp = row.querySelector('.tx-amount');
    if (amountInp && typeof handleInlineTxAmountChange === 'function') {
      handleInlineTxAmountChange(amountInp);
    } else if (typeof updateInlineTxSpreadPreview === 'function') {
      updateInlineTxSpreadPreview(row);
    }
  });

  // 2. Обновляем открытую модалку редактирования операции
  const editModal =
    document.getElementById('tx-edit-modal') || document.getElementById('edit-tx-modal');
  if (editModal && !editModal.classList.contains('hidden')) {
    if (typeof handleEditTxAmountChange === 'function') {
      handleEditTxAmountChange();
    }
  }

  // 5. Обновляем открытый диалог календаря платежей
  const billDialog = document.getElementById('calendar-bill-dialog');
  if (billDialog && !billDialog.classList.contains('hidden')) {
    if (typeof updateBillSpreadPreview === 'function') {
      updateBillSpreadPreview();
    }
  }

  // 6. Перерисовываем активный экран
  const currentTab = typeof getCurrentActiveTab === 'function' ? getCurrentActiveTab() : 'budget';
  if (currentTab === 'budget' && typeof renderBudgetTab === 'function') renderBudgetTab();
  else if (currentTab === 'transactions' && typeof renderTransactions === 'function')
    renderTransactions();
  else if (currentTab === 'capital') {
    if (document.getElementById('capital-deposits-view')?.classList.contains('hidden'))
      renderBroker();
    else renderDeposits();
    updateCapitalSummaryHeader();
  } else if (currentTab === 'deposits' && typeof renderDeposits === 'function') renderDeposits();
  else if (currentTab === 'broker' && typeof renderBroker === 'function') renderBroker();
}

const formatMoney = (sum, isInputOrDetails = false) => {
  if (window.isPrivacyModeEnabled && !isInputOrDetails) {
    return '••••\u00A0₽';
  }
  let num;
  if (typeof sum === 'number') {
    num = sum;
  } else if (typeof sum === 'string') {
    const clean = sum
      .replace(/\s+/g, '')
      .replace(/[^\d.,-]/g, '')
      .replace(',', '.');
    num = parseFloat(clean);
  } else {
    num = Number(sum);
  }
  if (isNaN(num)) num = 0;

  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: isInputOrDetails ? 2 : 0,
    maximumFractionDigits: isInputOrDetails ? 2 : 0,
  })
    .format(num)
    .replace(/[\u202F\s]/g, '\u00A0');
};

function formatRate(val) {
  if (val === null || val === undefined) return '0,0';
  let num;
  if (typeof val === 'number') {
    num = val;
  } else {
    const clean = String(val)
      .replace(/\s+/g, '')
      .replace(/[^\d.,-]/g, '')
      .replace(',', '.');
    num = parseFloat(clean);
  }
  if (isNaN(num)) return '0,0';
  num = Math.round(num * 100) / 100;
  if (Number.isInteger(num)) {
    return `${num},0`;
  }
  return String(num).replace('.', ',');
}

function formatPercent(val) {
  return `${formatRate(val)}%`;
}

function formatTermMonths(m) {
  if (!m) return '';
  if (m === 12) return '1 год';
  if (m === 24) return '2 года';
  if (m === 36) return '3 года';
  return `${m} мес.`;
}

function formatPlural(n, one, few, many) {
  const num = Math.abs(Math.round(n || 0));
  const mod10 = num % 10;
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 19) return `${n} ${many}`;
  if (mod10 === 1) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}

// Плавная выразительная анимация числовых счетчиков (Rolling Counter / Odometer)
function animateNumber(el, targetNum, duration = 1200, isCurrency = true) {
  if (!el) return;
  const target = Math.round(Number(targetNum) || 0);

  // В режиме приватности мгновенно отображаем маскированные точки
  if (window.isPrivacyModeEnabled && isCurrency) {
    if (el._animFrame) cancelAnimationFrame(el._animFrame);
    el.innerText = '•••• ₽';
    el.dataset.animVal = String(target);
    return;
  }

  // Если у элемента еще нет значения:
  // При ПЕРВОЙ инициализации приложения (window._initialAnimationDone еще false) стартуем с 0.
  // После того, как первичная загрузка уже прошла, анимируем только реальные дельты изменения.
  let current = target;
  const hasExistingVal = el.dataset.animVal !== undefined && !isNaN(Number(el.dataset.animVal));

  if (hasExistingVal) {
    current = Number(el.dataset.animVal);
  } else if (!window._initialAnimationDone) {
    current = 0;
  }

  // Если значение не изменилось — мгновенно форматируем и выходим (никаких дерганий при смене экранов)
  if (hasExistingVal && current === target) {
    el.innerText = isCurrency ? formatMoney(target) : target.toLocaleString('ru-RU');
    return;
  }

  if (el._animFrame) cancelAnimationFrame(el._animFrame);

  // Если разница 0 (например, не первое открытие, а значение не изменилось)
  if (current === target) {
    el.dataset.animVal = String(target);
    el.innerText = isCurrency ? formatMoney(target) : target.toLocaleString('ru-RU');
    return;
  }

  const startTime = performance.now();
  const diff = target - current;

  function step(currentTime) {
    const elapsed = currentTime - startTime;
    const progress = Math.min(1, elapsed / duration);
    // Мягкая степенная кривая замедления для благородного докатывания счетчика
    const ease = 1 - Math.pow(1 - progress, 3);
    const currentVal = Math.round(current + diff * ease);

    el.innerText = isCurrency ? formatMoney(currentVal) : currentVal.toLocaleString('ru-RU');
    el.dataset.animVal = String(currentVal);

    if (progress < 1) {
      el._animFrame = requestAnimationFrame(step);
    } else {
      el.dataset.animVal = String(target);
      el.innerText = isCurrency ? formatMoney(target) : target.toLocaleString('ru-RU');
      el._animFrame = null;
    }
  }

  el._animFrame = requestAnimationFrame(step);
}

/**
 * Плавная анимация счетчика процентов от начального значения до целевого.
 * @param {HTMLElement} el Элемент отображения процента
 * @param {number} targetPct Целевой процент
 * @param {string} [color] Цвет текста
 * @param {number} [duration=3000] Продолжительность анимации в мс
 * @param {number|null} [fromPct=null] Начальный процент (если null, берется из animPct или 0)
 */
function animatePercentage(el, targetPct, color, duration = 3000, fromPct = null) {
  if (!el) return;
  if (el._pctFrame) cancelAnimationFrame(el._pctFrame);
  const target = Math.round(Number(targetPct) || 0);
  if (color) el.style.color = color;

  let start = target;
  if (fromPct !== null && fromPct !== undefined && !isNaN(Number(fromPct))) {
    start = Math.round(Number(fromPct));
  } else if (el.dataset.animPct !== undefined && !isNaN(Number(el.dataset.animPct))) {
    start = Math.round(Number(el.dataset.animPct));
  } else if (!window._initialAnimationDone) {
    start = 0;
  }

  if (start === target) {
    el.innerText = `${target}%`;
    el.dataset.animPct = String(target);
    return;
  }

  const startTime = performance.now();
  const diff = target - start;
  el.innerText = `${start}%`;
  el.dataset.animPct = String(start);

  function step(now) {
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / duration);
    const ease = 1 - Math.pow(1 - progress, 3);
    const currentVal = Math.round(start + diff * ease);
    el.innerText = `${currentVal}%`;
    el.dataset.animPct = String(currentVal);
    if (progress < 1) {
      el._pctFrame = requestAnimationFrame(step);
    } else {
      el.innerText = `${target}%`;
      el.dataset.animPct = String(target);
      el._pctFrame = null;
    }
  }
  el._pctFrame = requestAnimationFrame(step);
}

const getUnformattedVal = el => {
  if (el === null || el === undefined) return 0;
  const raw =
    typeof el === 'string' || typeof el === 'number'
      ? el
      : el.value !== undefined
        ? el.value
        : el.innerText || el.textContent || '';
  if (typeof raw === 'number') return isNaN(raw) ? 0 : raw;
  const clean = String(raw)
    .replace(/\s+/g, '')
    .replace(/[^\d.,-]/g, '')
    .replace(',', '.');
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
};

const setFormattedVal = (id, val) => {
  const el = typeof id === 'string' ? document.getElementById(id) : id;
  if (!el) return;
  el.value = val === undefined || val === null ? '' : val;
  formatSumInput(el);
};

function formatSumInput(el) {
  const val = el.value.replace(/[^\d.,]/g, '').replace(',', '.');
  if (val) {
    const parts = val.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    el.value = parts.join(el.id?.endsWith('dep-rate') ? ',' : '.');
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function parseAnyDate(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      try {
        return val.toDate();
      } catch (_e) {
        /* ignore */
      }
    }
    if (typeof val.seconds === 'number') {
      return new Date(val.seconds * 1000);
    }
    if (typeof val._seconds === 'number') {
      return new Date(val._seconds * 1000);
    }
  }
  if (typeof val === 'number') {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  const str = String(val).trim();
  if (!str) return null;

  // 1. DD.MM.YYYY or DD/MM/YYYY or DD-MM-YYYY with optional time
  const ruMatch = str.match(
    /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (ruMatch) {
    const d = parseInt(ruMatch[1], 10);
    const m = parseInt(ruMatch[2], 10) - 1;
    let y = parseInt(ruMatch[3], 10);
    if (y < 100) y += 2000;
    const hh = ruMatch[4] ? parseInt(ruMatch[4], 10) : 12;
    const mm = ruMatch[5] ? parseInt(ruMatch[5], 10) : 0;
    const ss = ruMatch[6] ? parseInt(ruMatch[6], 10) : 0;
    return new Date(y, m, d, hh, mm, ss);
  }

  // 2. YYYY-MM-DD or YYYY/MM/DD with optional time
  const isoMatch = str.match(
    /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/
  );
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10) - 1;
    const d = parseInt(isoMatch[3], 10);
    const hh = isoMatch[4] ? parseInt(isoMatch[4], 10) : 12;
    const mm = isoMatch[5] ? parseInt(isoMatch[5], 10) : 0;
    const ss = isoMatch[6] ? parseInt(isoMatch[6], 10) : 0;
    return new Date(y, m, d, hh, mm, ss);
  }

  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function parseAmount(val) {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  const clean = String(val)
    .replace(/\s/g, '')
    .replace(/,/g, '.')
    .replace(/[^\d.-]/g, '');
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
}

function formatDateStr(dateStr, format) {
  if (!dateStr) return '';
  const d = parseAnyDate(dateStr);
  if (!d) return String(dateStr);

  const RU_MONTHS_SHORT = [
    'янв',
    'фев',
    'мар',
    'апр',
    'мая',
    'июн',
    'июл',
    'авг',
    'сен',
    'окт',
    'ноя',
    'дек',
  ];
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const dNum = d.getDate();

  if (format === 'd MMM') {
    return `${dNum} ${RU_MONTHS_SHORT[d.getMonth()]}`;
  }
  if (format === 'd MMM yyyy') {
    return `${dNum} ${RU_MONTHS_SHORT[d.getMonth()]} ${year}`;
  }
  if (format === 'dd.MM.yyyy') {
    return `${day}.${month}.${year}`;
  }
  if (format === 'dd.MM') {
    return `${day}.${month}`;
  }
  if (format === 'yyyy-MM') {
    return `${year}-${month}`;
  }
  return `${year}-${month}-${day}`;
}

function getAllCachedTransactionsFlat() {
  const list = [];
  (Cache?.transactions || []).forEach(m => {
    if (m && Array.isArray(m.items)) {
      m.items.forEach(tx => {
        const item = { ...tx };
        if (!item.date && (item.rawDate || item.formattedDate)) {
          const parsed =
            typeof parseAnyDate === 'function'
              ? parseAnyDate(item.rawDate || item.formattedDate)
              : null;
          if (parsed && !isNaN(parsed.getTime()) && typeof formatDateStr === 'function') {
            item.date = formatDateStr(parsed, 'yyyy-MM-dd');
          } else {
            item.date = item.rawDate || item.formattedDate;
          }
        }
        list.push(item);
      });
    } else if (m && (m.type || m.amount !== undefined)) {
      list.push({ ...m });
    }
  });
  return list;
}

// ==========================================
// UI Notifications & Dialogs (с поддержкой свайпа влево/вправо)
// ==========================================

let toastTimer = null;
let isToastDragging = false;
let toastStartX = 0;
let toastStartY = 0;
let toastDiffX = 0;
let toastIsHorizontalSwipe = false;

function initToastSwipe() {
  const content = document.getElementById('toast-content');
  const container = document.getElementById('toast-container');
  if (!content || !container || content._swipeInited) return;
  content._swipeInited = true;

  function onTouchStart(e) {
    if (container.classList.contains('hidden')) return;
    const touch = e.touches ? e.touches[0] : e;
    isToastDragging = true;
    toastIsHorizontalSwipe = false;
    toastStartX = touch.clientX;
    toastStartY = touch.clientY;
    toastDiffX = 0;

    // Приостанавливаем автотаймер закрытия при удержании тоста пальцем
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    content.classList.add('is-dragging');
  }

  function onTouchMove(e) {
    if (!isToastDragging) return;
    const touch = e.touches ? e.touches[0] : e;
    const dx = touch.clientX - toastStartX;
    const dy = touch.clientY - toastStartY;

    if (!toastIsHorizontalSwipe) {
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
        toastIsHorizontalSwipe = true;
      } else if (Math.abs(dy) > 10) {
        // Вертикальный скролл страницы — отменяем перехват
        isToastDragging = false;
        content.classList.remove('is-dragging');
        return;
      }
    }

    if (toastIsHorizontalSwipe) {
      if (e.cancelable) e.preventDefault();
      toastDiffX = dx;
      const opacity = Math.max(0.2, 1 - Math.abs(dx) / 220);
      content.style.transform = `translateX(${dx}px) scale(0.98)`;
      content.style.opacity = String(opacity);
    }
  }

  function onTouchEnd() {
    if (!isToastDragging) return;
    isToastDragging = false;
    content.classList.remove('is-dragging');

    if (toastIsHorizontalSwipe && Math.abs(toastDiffX) > 45) {
      // Смахивание влево или вправо завершено
      dismissToast(toastDiffX > 0 ? 1 : -1);
    } else {
      // Пружинящий возврат на центр
      content.style.transform = '';
      content.style.opacity = '';
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        dismissToast(0);
      }, 2000);
    }
  }

  content.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: false });
  window.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('touchcancel', onTouchEnd, { passive: true });

  // Поддержка свайпа мышью (десктоп)
  content.addEventListener('mousedown', onTouchStart);
  window.addEventListener('mousemove', onTouchMove);
  window.addEventListener('mouseup', onTouchEnd);
}

function dismissToast(direction = 0) {
  const container = document.getElementById('toast-container');
  const content = document.getElementById('toast-content');
  if (!container || !content) return;

  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  if (direction !== 0) {
    // Тактильный виброотклик при смахивании тоста
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(10);
      } catch (_e) {
        /* ignore */
      }
    }
    content.classList.add('is-dismissing');
    const exitX = direction > 0 ? window.innerWidth : -window.innerWidth;
    content.style.transform = `translateX(${exitX}px) scale(0.9)`;
    content.style.opacity = '0';

    setTimeout(() => {
      container.classList.add('hidden');
      content.classList.remove('is-dismissing');
      content.style.transform = '';
      content.style.opacity = '';
    }, 220);
  } else {
    container.classList.add('hidden');
    content.style.transform = '';
    content.style.opacity = '';
  }
}

function showToast(text, isError = false, keep = false, priority = 'normal') {
  // Фильтрация тривиальных уведомлений: всплывают только ошибки, процессы (keep) и важные действия
  if (priority === 'low' && !isError && !keep) return;

  const container = document.getElementById('toast-container');
  const content = document.getElementById('toast-content');
  const textEl = document.getElementById('toast-text');
  const spinner = document.getElementById('toast-spinner');
  const successIcon = document.getElementById('toast-icon-success');
  const errorIcon = document.getElementById('toast-icon-error');

  if (!container || !textEl) return;

  clearTimeout(toastTimer);
  textEl.innerText = text;

  if (content) {
    content.classList.remove('is-dragging', 'is-dismissing');
    content.style.transform = '';
    content.style.opacity = '';
  }

  if (isError) {
    if (spinner) spinner.style.display = 'none';
    if (successIcon) successIcon.classList.add('hidden');
    if (errorIcon) errorIcon.classList.remove('hidden');
    if (content) content.style.borderColor = 'rgba(255, 69, 58, 0.4)';
  } else if (keep) {
    if (spinner) spinner.style.display = 'block';
    if (successIcon) successIcon.classList.add('hidden');
    if (errorIcon) errorIcon.classList.add('hidden');
    if (content) content.style.borderColor = 'rgba(108, 93, 211, 0.4)';
  } else {
    if (spinner) spinner.style.display = 'none';
    if (successIcon) successIcon.classList.remove('hidden');
    if (errorIcon) errorIcon.classList.add('hidden');
    if (content) content.style.borderColor = 'rgba(48, 209, 88, 0.4)';
  }

  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }

  initToastSwipe();
  container.classList.remove('hidden');

  if (!keep) {
    toastTimer = setTimeout(() => {
      dismissToast(0);
    }, 2600);
  }
}

// Универсальный хелпер надежного извлечения комментария/описания/названия транзакции
function getTxComment(tx) {
  if (!tx || typeof tx !== 'object') return '';
  const val =
    tx.comment ??
    tx.description ??
    tx.merchant ??
    tx.note ??
    tx.notes ??
    tx.title ??
    tx.name ??
    tx.payee ??
    tx.details ??
    tx.rawDetails ??
    tx.memo ??
    tx.purpose ??
    tx.text ??
    tx.message ??
    tx.label ??
    tx['комментарий'] ??
    tx['описание'] ??
    tx['назначение'] ??
    tx['контрагент'] ??
    tx['получатель'] ??
    tx['плательщик'] ??
    tx['название'] ??
    tx['наименование'] ??
    '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === 'undefined' || trimmed === 'null') return '';
    return trimmed;
  }
  if (typeof val === 'number') return String(val);
  return '';
}

/* Управление блокировкой и сохранением прокрутки страницы при открытии модальных окон */
let modalScrollPos = 0;
let openModalsCount = 0;

function lockBodyScroll() {
  if (openModalsCount === 0) {
    modalScrollPos =
      window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    document.body.style.top = `-${modalScrollPos}px`;
    document.body.style.position = 'fixed';
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    document.body.style.height = '100%';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.scrollbarWidth = 'none';
    document.body.style.scrollbarWidth = 'none';
    document.body.classList.add('modal-open');
    if (document.documentElement) document.documentElement.classList.add('modal-open');
  }
  openModalsCount++;
}

function unlockBodyScroll(force = false) {
  if (force) {
    openModalsCount = 0;
  } else if (openModalsCount > 0) {
    openModalsCount--;
  }

  // Проверяем, есть ли на экране реально открытые модальные окна
  const activeDialogs = Array.from(document.querySelectorAll('.fixed.inset-0')).filter(el => {
    if (
      el.id === 'loading-screen' ||
      el.id === 'login-screen' ||
      el.id === 'goal-flow-animation-overlay'
    )
      return false;
    if (el.classList.contains('hidden')) return false;
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
  });

  if (activeDialogs.length === 0) {
    openModalsCount = 0;
  }

  if (openModalsCount <= 0 || force) {
    openModalsCount = 0;
    const scrollY = document.body.style.top;
    document.body.classList.remove('modal-open');
    if (document.documentElement) document.documentElement.classList.remove('modal-open');
    document.body.style.top = '';
    document.body.style.position = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    document.body.style.height = '';
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    document.documentElement.style.scrollbarWidth = '';
    document.body.style.scrollbarWidth = '';
    const topVal = parseInt(scrollY || '0', 10) * -1;
    const targetY = !isNaN(topVal) && topVal > 0 ? topVal : modalScrollPos;
    window.scrollTo({ top: targetY, left: 0, behavior: 'instant' });
    if (document.documentElement) document.documentElement.scrollTop = targetY;
    if (document.body) document.body.scrollTop = targetY;
  }
}

/* Кастомное диалоговое окно */
function showDialog(
  title,
  message,
  isConfirm,
  callback,
  cancelCallback,
  customOkText,
  customCancelText
) {
  const dialog = document.getElementById('custom-dialog');
  if (!dialog) return;
  lockBodyScroll();
  document.getElementById('dialog-title').innerText = title;
  document.getElementById('dialog-message').innerHTML = message;
  const btns = document.getElementById('dialog-buttons');
  btns.innerHTML = '';

  if (isConfirm) {
    const isDelete = (title || '').toLowerCase().includes('удал');
    const okBtnClass = isDelete ? 'bg-red-600 hover:bg-red-500' : 'bg-[#6C5DD3] hover:bg-[#5b4ec2]';
    const okBtnText = customOkText || (isDelete ? 'Удалить' : 'ОК');
    const cancelBtnText = customCancelText || 'Отмена';

    btns.innerHTML = `<button id="dialog-cancel" type="button" class="flex-1 bg-[#212430] hover:bg-[#2A2D3C] text-gray-300 hover:text-white py-3 rounded-xl font-semibold text-xs cursor-pointer transition-colors active:scale-95">${escapeHtml(cancelBtnText)}</button>
                      <button id="dialog-ok" type="button" class="flex-1 ${okBtnClass} text-white py-3 rounded-xl font-semibold text-xs cursor-pointer transition-colors active:scale-95 shadow-md">${escapeHtml(okBtnText)}</button>`;
    document.getElementById('dialog-cancel').onclick = e => {
      if (e) e.stopPropagation();
      dialog.classList.add('hidden');
      unlockBodyScroll();
      if (cancelCallback) cancelCallback();
    };
    document.getElementById('dialog-ok').onclick = e => {
      if (e) e.stopPropagation();
      dialog.classList.add('hidden');
      unlockBodyScroll();
      if (callback) callback();
    };
  } else {
    const okBtnText = customOkText || 'Понятно';
    btns.innerHTML = `<button id="dialog-ok" type="button" class="w-full bg-[#6C5DD3] hover:bg-[#5b4ec2] text-white py-3 rounded-xl font-semibold text-xs cursor-pointer transition-colors active:scale-95 shadow-md">${escapeHtml(okBtnText)}</button>`;
    document.getElementById('dialog-ok').onclick = e => {
      if (e) e.stopPropagation();
      dialog.classList.add('hidden');
      unlockBodyScroll();
      if (callback) callback();
    };
  }
  dialog.classList.remove('hidden');
}

// ==========================================
// Определение окружения приложения
// ==========================================
function isNativeAppPlatform() {
  if (typeof window === 'undefined') return false;
  if (window._forceNativeApp === true) return true;
  if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function') {
    try {
      return window.Capacitor.isNativePlatform() === true;
    } catch (_) {
      return false;
    }
  }
  if (
    typeof location !== 'undefined' &&
    (location.protocol === 'capacitor:' || location.protocol === 'ionic:')
  ) {
    return true;
  }
  return false;
}

function isPwaStandalone() {
  if (typeof window === 'undefined') return false;
  try {
    return !!(
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
      window.navigator.standalone === true ||
      (document.referrer && document.referrer.includes('android-app://'))
    );
  } catch (_) {
    return false;
  }
}

// ==========================================
// Global Scope Export
// ==========================================
window.db = db;
window.auth = auth;
window.getUserCol = getUserCol;
window.cleanFirestoreData = cleanFirestoreData;
window.fetchAllData = fetchAllData;
window.fetchCollection = fetchCollection;
window.applySnapshotsToUI = applySnapshotsToUI;
window.submitAction = submitAction;
window.deleteRecord = deleteRecord;
window.adjustGoalSaved = adjustGoalSaved;
window.formatMoney = formatMoney;
window.formatRate = formatRate;
window.formatPercent = formatPercent;
window.formatTermMonths = formatTermMonths;
window.formatPlural = formatPlural;
window.animateNumber = animateNumber;
window.animatePercentage = animatePercentage;
window.triggerBudgetExpenseAnimation = triggerBudgetExpenseAnimation;
window.formatSumInput = formatSumInput;
window.getUnformattedVal = getUnformattedVal;
window.setFormattedVal = setFormattedVal;
window.formatDateStr = formatDateStr;
window.parseAnyDate = parseAnyDate;
window.parseAmount = parseAmount;
window.escapeHtml = escapeHtml;
window.showToast = showToast;
window.showDialog = showDialog;
window.getTxComment = getTxComment;
window.lockBodyScroll = lockBodyScroll;
window.unlockBodyScroll = unlockBodyScroll;
window.resetGlobalCache = resetGlobalCache;
window.initNewUserIfNeeded = initNewUserIfNeeded;
window.processOrSeedRules = processOrSeedRules;
window.togglePrivacyMode = togglePrivacyMode;
window.updatePrivacyModeUI = updatePrivacyModeUI;
window.initOfflineResilience = initOfflineResilience;
window.hideLoadingScreen = hideLoadingScreen;
window.showLoadingScreen = showLoadingScreen;
window.getCurrentUserProfile = getCurrentUserProfile;
window.getAllCachedTransactionsFlat = getAllCachedTransactionsFlat;
window.isNativeAppPlatform = isNativeAppPlatform;
window.isPwaStandalone = isPwaStandalone;
